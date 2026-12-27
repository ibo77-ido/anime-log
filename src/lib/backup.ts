import { db } from '@/db'
import { primarySourceKey } from '@/lib/source'
import { clearCompletedResume, validResumePoint } from '@/lib/resume'
import { isWeekday } from '@/lib/weeklyCalendar'
import { checkedShelf, mergeShelfRecord, shelfTime, type ShelfRecord } from '@/lib/mediaShelf'
import { STATUS_LABEL, TYPE_LABEL, type Grave, type ProgressLog, type Season, type Work } from '@/types'
import type { Journal } from '@/lib/r7'
import { applyJournal, readJournal, snapshotTables } from './r7Journal'
import { hasJournal, validJournalVersion, mergeJournal } from '../../shared/journal.mjs'

/**
 * 备份 / 同步共用的快照。
 * 结构极简：三张表原样搬。不压缩、不做增量——200 部也就几百 KB，
 * 换来「出了问题用文本编辑器也能看明白」。
 *
 * v1 兼容历史备份；有个人扩展记录时使用 v2，防止旧端丢弃扩展后写回。
 */
export interface Snapshot {
  app: 'anime-log'
  version: 1 | 2
  exportedAt: number
  works: Work[]
  seasons: Season[]
  logs: ProgressLog[]
  graves?: Grave[]
  /** 跨媒介书架记录；私人链接不进入快照。 */
  mediaShelf?: ShelfRecord[]
  /** R7 个人事件、状态、计划和已确认关系；缓存与查询正文不进入快照。 */
  journal?: Journal
}

interface IdentityConflict {
  key: string
  title: string
  seasonIds: string[]
}

export interface MergeResult {
  addedWorks: number
  updatedWorks: number
  addedSeasons: number
  updatedSeasons: number
  addedLogs: number
  journalChanges?: number
  addedMediaShelf?: number
  updatedMediaShelf?: number
  /**
   * 「一边删了、另一边之后又更新过」的条数。
   *
   * 这种不算谁赢：删除是对方的意图，更新是这边的劳动成果，自动选一边都会丢东西。
   * 现在保留本地的更新、不复活已删的，只把这个数字交给调用方提示一句，
   * 让用户知道有东西被两边各留了一份。
   */
  conflicts?: number
  /** 合并后仍在库的重复来源。按来源键分组，不计入删除冲突或写入次数。 */
  identityConflicts?: IdentityConflict[]
}

// 只记录本季最后一次明确换主；from 仅在已核实为同一整季时填写。
declare module '@/types' {
  interface Season {
    sourceSwitch?: { key: string; from?: string; at: number }
  }
}

export const SNAPSHOT_VERSION = 2

/** 增量只筛发生过修改的记录；单改产地不会改作品的最近观看顺序。 */
function recordAt(x: { updatedAt?: number | null; at?: number | null; originAt?: number; resumeAt?: number; progressAt?: number | null; airingWeekdayAt?: number }): number {
  return Math.max(x.updatedAt ?? x.at ?? 0, x.originAt ?? 0, x.resumeAt ?? 0, x.progressAt ?? 0, x.airingWeekdayAt ?? 0)
}

function mergeWork(incoming: Work, local: Work): Work {
  const base = incoming.updatedAt > local.updatedAt ? incoming : local
  const originAt = (w: Work) => w.originAt ?? (w.originManual ? w.updatedAt : 0)
  const incomingManual = !!incoming.originManual, localManual = !!local.originManual
  const inAt = originAt(incoming), localAt = originAt(local)
  const origin = incomingManual !== localManual ? (incomingManual ? incoming : local)
    : inAt === localAt ? base : inAt > localAt ? incoming : local
  const merged = origin === base || (origin.origin === base.origin && origin.originManual === base.originManual && origin.originAt === base.originAt)
    ? base
    : { ...base, origin: origin.origin, originManual: origin.originManual, originAt: origin.originAt ?? (originAt(origin) || undefined) }
  const restoredAt = Math.max(incoming.restoredAt ?? 0, local.restoredAt ?? 0)
  return restoredAt > (merged.restoredAt ?? 0) ? { ...merged, restoredAt } : merged
}

/**
 * 打包快照。
 *
 * `since > 0` 时只打「那之后动过的记录」，用于增量同步：
 * 十万条日志的整份快照接近 10 MB，每次改动都推一遍纯属浪费。
 * 默认 0 = 全量，导出、备份、第一次同步都走这条路。
 */
export async function buildSnapshot(since = 0): Promise<Snapshot> {
  const [works, seasons, logs, graves, mediaShelf, journal] = await db.transaction('r', snapshotTables(), () =>
    Promise.all([db.works.toArray(), db.seasons.toArray(), db.logs.toArray(), db.graves.toArray(), db.mediaShelf.toArray(), readJournal()])
  )
  return sliceSnapshot({ app: 'anime-log', exportedAt: Date.now(), works, seasons, logs, graves,
    mediaShelf: checkedShelf(mediaShelf), ...hasJournal(journal) ? { version: 2, journal } : { version: 1 } }, since)
}

function sliceSnapshot(snapshot: Snapshot, since: number): Snapshot {
  if (!since) return snapshot
  // 对端可能已经按墓碑清掉了整棵记录。手动恢复时，原季和日志的时间可能早于水位。
  const restoredWorks = new Set(snapshot.works.filter(w => (w.restoredAt ?? 0) > since).map(w => w.id))
  const restoredSeasons = new Set(snapshot.seasons
    .filter(s => (s.restoredAt ?? 0) > since || restoredWorks.has(s.workId)).map(s => s.id))
  return {
    ...snapshot,
    works: snapshot.works.filter((w) => recordAt(w) > since),
    seasons: snapshot.seasons.filter((s) => recordAt(s) > since || restoredSeasons.has(s.id) ||
      Object.values(s.sourceLinkAt ?? {}).some(at => at > since) || (sourceSwitchOf(s)?.at ?? 0) > since),
    logs: snapshot.logs.filter((l) => recordAt(l) > since || restoredSeasons.has(l.seasonId)),
    graves: snapshot.graves?.filter((g) => recordAt(g) > since),
    mediaShelf: snapshot.mediaShelf?.filter((r) => shelfTime(r) > since),
    journal: snapshot.journal && {
      recordEvents: snapshot.journal.recordEvents.filter(r => Math.max(r.updatedAt, r.deletedAt ?? 0) > since),
      recordStates: snapshot.journal.recordStates.filter(r => r.updatedAt > since),
      personalPlans: snapshot.journal.personalPlans.filter(r => Math.max(r.updatedAt, r.deletedAt ?? 0) > since),
      relations: snapshot.journal.relations.filter(r => Math.max(r.updatedAt, r.deletedAt ?? 0) > since),
    },
  }
}

function validSourceKey(key: string): boolean {
  if (typeof key !== 'string') return false
  const numeric = /^(?:bili|bgm|iqiyi):([1-9][0-9]*)$/.exec(key)
  return numeric ? Number.isSafeInteger(Number(numeric[1])) : /^tencent:[A-Za-z0-9]{5,40}$/.test(key)
}

function validSourceData(s: Season): boolean {
  if (s.source != null && !['bili', 'bgm', 'iqiyi'].includes(s.source)) return false
  if ([s.sourceId, s.biliSeasonId].some(id => id != null && (!Number.isSafeInteger(id) || id <= 0))) return false
  if (s.sourceTitle !== undefined && typeof s.sourceTitle !== 'string') return false
  if (s.sourceSeriesTitle !== undefined && typeof s.sourceSeriesTitle !== 'string') return false
  if (s.sourceYear != null && typeof s.sourceYear !== 'string') return false
  if (s.sourceAliases !== undefined && (!Array.isArray(s.sourceAliases) || s.sourceAliases.some(a => typeof a !== 'string'))) return false
  if (s.mediaType !== undefined && (typeof s.mediaType !== 'string' || !Object.hasOwn(TYPE_LABEL, s.mediaType))) return false
  if (s.sourceLinkAt !== undefined && (!s.sourceLinkAt || typeof s.sourceLinkAt !== 'object' || Array.isArray(s.sourceLinkAt) ||
      Object.entries(s.sourceLinkAt).some(([key, at]) => !validSourceKey(key) || !Number.isSafeInteger(at) || at <= 0))) return false
  if (s.sourceSwitch !== undefined) {
    const change = s.sourceSwitch
    if (!change || !validSourceKey(change.key) || !Number.isSafeInteger(change.at) || change.at <= 0 ||
        (change.from !== undefined && (!validSourceKey(change.from) || change.from === change.key))) return false
  }
  if (s.sourceLinks === undefined) return true
  if (!Array.isArray(s.sourceLinks)) return false
  const seen = new Set([primarySourceKey(s)])
  for (const link of s.sourceLinks) {
    if (!link || typeof link.key !== 'string' || typeof link.title !== 'string' || !link.title.trim()) return false
    const { key, start, end } = link
    if (!validSourceKey(key)) return false
    if (seen.has(key)) return false
    seen.add(key)
    if (start === undefined && end === undefined) continue
    if (start === undefined || end === undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 1 || end < start || (s.totalEps != null && end > s.totalEps)) return false
  }
  return true
}

/** 解析外部文件/接口返回的内容，格式不对就抛人话错误 */
export function parseSnapshot(input: unknown): Snapshot {
  const s = (typeof input === 'string' ? JSON.parse(input) : input) as Partial<Snapshot> | null
  if (!s || typeof s !== 'object') throw new Error('这不是一个备份文件')
  if (s.app !== 'anime-log') throw new Error('这不是「番账」的备份文件')
  if (!Array.isArray(s.works) || !Array.isArray(s.seasons) || !Array.isArray(s.logs)) {
    throw new Error('备份文件缺少 works / seasons / logs')
  }
  if (Number(s.version) > SNAPSHOT_VERSION) {
    throw new Error('备份来自更新的版本，先升级再恢复')
  }
  if (!validJournalVersion(s)) throw new Error('备份版本或个人记录无效，无法安全合并')
  const id = (v: unknown) => typeof v === 'string' && v.length > 0
  if (s.works.some((w) => !id(w?.id) || typeof w.title !== 'string' || typeof w.coverSeed !== 'string' ||
      !Object.hasOwn(TYPE_LABEL, w.type) || (w.aliases != null && (!Array.isArray(w.aliases) || w.aliases.some((a) => typeof a !== 'string'))))) {
    throw new Error('备份包含无效的作品记录')
  }
  if (s.seasons.some((r) => !id(r?.id) || !id(r.workId) || typeof r.label !== 'string' ||
      !Number.isInteger(r.order) || !Number.isInteger(r.watchedEps) || r.watchedEps < 0 || !Object.hasOwn(STATUS_LABEL, r.status))) {
    throw new Error('备份包含无效的季度记录')
  }
  if (s.seasons.some((r) => !validSourceData(r))) throw new Error('备份包含无效的季度来源或关联范围')
  if (s.seasons.some((r) => (r.resume != null && !validResumePoint(r.resume)) ||
      (r.resumeAt != null && (!Number.isSafeInteger(r.resumeAt) || r.resumeAt < 0)))) {
    throw new Error('备份包含无效的续看位置')
  }
  if (s.seasons.some((r) => (r.airingWeekday !== undefined || r.airingWeekdayAt !== undefined) &&
      ((r.airingWeekday !== null && !isWeekday(r.airingWeekday)) ||
       r.airingWeekdayAt === undefined || !Number.isSafeInteger(r.airingWeekdayAt) || r.airingWeekdayAt <= 0))) {
    throw new Error('备份包含无效的季度更新日')
  }
  if (s.logs.some((l) => !id(l?.id) || !id(l.seasonId) || !Number.isFinite(l.at) ||
      !Number.isInteger(l.fromEp) || !Number.isInteger(l.toEp))) {
    throw new Error('备份包含无效的观看记录')
  }
  const mediaShelf = checkedShelf(s.mediaShelf)
  return {
    app: 'anime-log',
    version: s.version ?? 1,
    ...(s.journal && { journal: s.journal }),
    exportedAt: Number(s.exportedAt) || Date.now(),
    works: s.works as Work[],
    seasons: s.seasons as Season[],
    logs: s.logs as ProgressLog[],
    // 老备份没有这块：当成「没有删除记录」即可，读得下去比严格更重要
    graves: Array.isArray(s.graves) ? (s.graves as Grave[]) : [],
    mediaShelf,
  }
}

/** 一季里属于「进度」的字段，同步时和元数据分开比 */
const PROGRESS_FIELDS = [
  'watchedEps',
  'status',
  'prevStatus',
  'startedAt',
  'finishedAt',
  'lastWatchedAt',
  'progressAt',
] as const satisfies readonly (keyof Season)[]

/** 判断两条季记录是不是真的不一样（用来决定要不要写库，避免每次同步都白写一遍） */
const SEASON_FIELDS: (keyof Season)[] = [
  'workId',
  'label',
  'entryTitle',
  'order',
  'totalEps',
  'totalEpsManual',
  'sourceTotalEps',
  'airedEps',
  'watchedEps',
  'status',
  'prevStatus',
  'startedAt',
  'finishedAt',
  'lastWatchedAt',
  'updatedAt',
  'restoredAt',
  'progressAt',
  'resume',
  'resumeAt',
  'airingWeekday',
  'airingWeekdayAt',
  'biliSeasonId',
  'sourceId',
  'sourceTitle',
  'sourceSeriesTitle',
  'sourceAliases',
  'sourceYear',
  'mediaType',
  'sourceLinks',
  'sourceLinkAt',
  'sourceSwitch',
  'pageUrl',
  'sourceTypeLabel',
  'coverUrl',
  'source',
  'episodes',
  'epNoNative',
  'kind',
  'syncedAt',
]

function sameSeason(a: Season, b: Season): boolean {
  return SEASON_FIELDS.every(
    (k) => JSON.stringify(a[k]) === JSON.stringify(b[k])
  )
}

function sourceSwitchOf(s: Season) {
  // 其他现有写入可能更换主键，但不携带换主凭证。
  return s.sourceSwitch?.key === primarySourceKey(s) ? s.sourceSwitch : undefined
}

const PRIMARY_FIELDS = [
  'source', 'sourceId', 'biliSeasonId', 'pageUrl', 'sourceTitle', 'sourceSeriesTitle', 'sourceAliases',
  'sourceYear', 'sourceTypeLabel', 'mediaType', 'coverUrl', 'episodes', 'epNoNative', 'airedEps', 'sourceTotalEps', 'syncedAt',
] as const satisfies readonly (keyof Season)[]

function hasWholeLink(s: Season, key: string): boolean {
  return !!s.sourceLinks?.some(link => link.key === key && link.start === undefined && link.end === undefined)
}

function equivalentPrimary(a: Season, b: Season, ak: string, bk: string): boolean {
  const x = sourceSwitchOf(a), y = sourceSwitchOf(b)
  // 未确认内容的换绑不接受较旧的凭证来跨过它。
  if ((x && !x.from && (!y?.from || y.at <= x.at)) || (y && !y.from && (!x?.from || x.at <= y.at))) return false
  return (hasWholeLink(a, bk) && hasWholeLink(b, ak)) || x?.from === bk || y?.from === ak || (!!x?.from && x.from === y?.from)
}

/** 只有同一主来源才互补来源资料；有整季互证的换主只融合关联。 */
function mergeSources(base: Season, other: Season): Season {
  let primary = primarySourceKey(base)
  const otherKey = primarySourceKey(other)
  const crossed = primary !== otherKey
  const aSwitch = sourceSwitchOf(base), bSwitch = sourceSwitchOf(other)
  const merged = { ...base }
  let primarySeason = base
  if (crossed) {
    if (!primary || !otherKey || !equivalentPrimary(base, other, primary, otherKey)) {
      return merged
    }
    const a = aSwitch?.at ?? 0, b = bSwitch?.at ?? 0
    if (b > a || (a === b && a > 0 && otherKey < primary)) {
      for (const k of PRIMARY_FIELDS) Object.assign(merged, { [k]: other[k] })
      primary = otherKey
      primarySeason = other
    }
    merged.sourceSwitch = sourceSwitchOf(primarySeason)
  } else {
    for (const k of ['sourceTitle', 'sourceSeriesTitle', 'sourceAliases', 'sourceYear', 'mediaType'] as const) {
      if (other[k] === undefined) continue
      if (base[k] === undefined || (base.updatedAt === other.updatedAt && JSON.stringify(other[k]) > JSON.stringify(base[k]))) {
        Object.assign(merged, { [k]: other[k] })
      }
    }
    if (bSwitch && (!aSwitch || bSwitch.at > aSwitch.at ||
        (aSwitch.at === bSwitch.at && (bSwitch.from ?? '') < (aSwitch.from ?? '')))) merged.sourceSwitch = bSwitch
    if (JSON.stringify(base.sourceLinks) === JSON.stringify(other.sourceLinks) &&
        JSON.stringify(base.sourceLinkAt) === JSON.stringify(other.sourceLinkAt)) return merged
  }
  const left = new Map(base.sourceLinks?.map(link => [link.key, link]))
  const right = new Map(other.sourceLinks?.map(link => [link.key, link]))
  // 两份都没有逐键记录时才保留旧版的整表子集规则。
  if (!crossed && !base.sourceLinkAt && !other.sourceLinkAt && base.sourceLinks && other.sourceLinks &&
      base.updatedAt > other.updatedAt && base.sourceLinks.every(link => right.has(link.key))) return merged

  const losing = crossed ? (primarySeason === base ? other : base) : undefined
  const losingKey = losing && primarySourceKey(losing)
  const losingSwitch = losing && sourceSwitchOf(losing)
  const losingAt = losingSwitch?.from ? losingSwitch.at : 0
  // 落败的主来源不是被该端解除；只有经过核实的换主才可转成有时间的备用确认。
  if (losing && losingKey && losingAt) {
    const title = losing.sourceTitle || losing.entryTitle || losing.label
    if (title.trim()) (losing === base ? left : right).set(losingKey, { key: losingKey, title })
  }
  const keys = new Set([...left.keys(), ...right.keys(), ...Object.keys(base.sourceLinkAt ?? {}), ...Object.keys(other.sourceLinkAt ?? {})])
  const links: NonNullable<Season['sourceLinks']> = []
  const times: NonNullable<Season['sourceLinkAt']> = {}
  for (const key of [...keys].sort()) {
    const a = left.get(key), b = right.get(key)
    if (key === primary) {
      const at = primarySeason.sourceLinkAt?.[key]
      if (at) times[key] = at
      continue
    }
    const at = (key === losingKey && losing === base ? (a ? losingAt : 0) : base.sourceLinkAt?.[key]) ?? 0
    const bt = (key === losingKey && losing === other ? (b ? losingAt : 0) : other.sourceLinkAt?.[key]) ?? 0
    if (at || bt) times[key] = Math.max(at, bt)
    // 无时间的缺项不是删除；有记录时才允许解除压过同毫秒的确认。
    if (at !== bt) {
      const winner = at > bt ? a : b
      if (winner) links.push(winner)
    } else if (a && b) {
      if (!at && base.updatedAt > other.updatedAt) links.push(a)
      else {
        if (a.start !== b.start || a.end !== b.end) {
          throw new Error(`来源 ${key} 的关联范围不一致，请先人工核对两端的分集范围`)
        }
        links.push(a.title >= b.title ? a : b)
      }
    } else if (!at) {
      const legacy = a ?? b
      if (legacy) links.push(legacy)
    }
  }
  if (base.sourceLinks || other.sourceLinks) {
    const preferred = primarySeason.sourceLinks
    const byKey = new Map(links.map(link => [link.key, link]))
    merged.sourceLinks = crossed && preferred?.length === links.length &&
      preferred.every(link => JSON.stringify(link) === JSON.stringify(byKey.get(link.key))) ? preferred : links
  }
  if (Object.keys(times).length || base.sourceLinkAt || other.sourceLinkAt) merged.sourceLinkAt = times
  if (!validSourceData(merged)) throw new Error('合并后来源关联与主条目或总集数冲突，请先核对')
  return merged
}

/**
 * 一季的合并：元数据看 updatedAt，进度看 progressAt，两条轴分开比。
 *
 * 只按 updatedAt 整条覆盖时：手机记到第 10 集，电脑只是改了个季名，
 * 电脑的时间更晚 → 整条以电脑为准 → 进度退回改名前那一版（日志还在，
 * 但界面和统计都少了）。反过来，电脑改季名那一下也会被手机的进度顶掉。
 * 两条轴分开之后，改名的拿名字、记进度的拿进度，互不覆盖。
 *
 * 老数据没有 progressAt：两边都没有时退回 updatedAt，行为和以前一致。
 */
function mergeSeason(incoming: Season, local: Season): Season {
  const incomingNewer = (incoming.updatedAt ?? 0) > (local.updatedAt ?? 0)
  const pi = incoming.progressAt ?? 0
  const pl = local.progressAt ?? 0
  const incomingProgressNewer =
    pi || pl ? pi > pl : (incoming.updatedAt ?? 0) > (local.updatedAt ?? 0)

  const incomingKey = primarySourceKey(incoming) ?? '', localKey = primarySourceKey(local) ?? ''
  // 不同主键的元数据同时间时固定按完整来源键选底稿，进度仍沿用自己的时间轴。
  const useIncoming = incomingNewer || (incoming.updatedAt === local.updatedAt && incomingKey < localKey)
  const base = useIncoming ? incoming : local
  const progressSrc = incomingProgressNewer ? incoming : local
  const merged = mergeSources(base, useIncoming ? local : incoming)
  const restoredAt = Math.max(incoming.restoredAt ?? 0, local.restoredAt ?? 0)
  if (restoredAt > (merged.restoredAt ?? 0)) merged.restoredAt = restoredAt
  if (base !== progressSrc) {
    const target = merged as unknown as Record<string, unknown>
    const source = progressSrc as unknown as Record<string, unknown>
    for (const k of PROGRESS_FIELDS) target[k] = source[k]
    merged.progressAt = Math.max(pi, pl) || null
  }
  const ri = incoming.resumeAt ?? 0
  const rl = local.resumeAt ?? 0
  if (ri || rl) {
    // 同毫秒冲突时也不能让已清除的位置复活。
    const resumeSrc = ri > rl || (ri === rl && incoming.resume === null) ? incoming : local
    merged.resume = resumeSrc.resume
    merged.resumeAt = resumeSrc.resumeAt
  }
  const wi = incoming.airingWeekdayAt ?? 0
  const wl = local.airingWeekdayAt ?? 0
  if (wi || wl) {
    // 同毫秒时优先清除手动设置，再按星期固定取值，保证双方得到相同结果。
    const schedule = wi > wl || (wi === wl && (incoming.airingWeekday ?? 0) < (local.airingWeekday ?? 0)) ? incoming : local
    merged.airingWeekday = schedule.airingWeekday
    merged.airingWeekdayAt = schedule.airingWeekdayAt
  }
  return Object.assign(merged, clearCompletedResume(merged, merged.watchedEps, merged.status, merged.progressAt ?? merged.updatedAt))
}

/**
 * 独立收录的 ID 仍会收到各自的日志、墓碑和恢复增量，不能改挂或只跳过一端。
 * 看事务内最终的在库记录，增量即使只有作品或日志也能得到相同的待确认清单。
 */
export function findIdentityConflicts(works: Work[], seasons: Season[]): IdentityConflict[] {
  const active = new Map(works.filter(w => !w.deletedAt).map(w => [w.id, w.title]))
  const groups = new Map<string, IdentityConflict>()
  // 调用方按主键传入，组内的季 ID 以及首条作品名与收发方向无关。
  for (const s of seasons) {
    const title = active.get(s.workId)
    if (title === undefined) continue
    for (const key of [primarySourceKey(s), ...(s.sourceLinks ?? []).map(link => link.key)]) {
      if (!key) continue
      const group = groups.get(key)
      if (group) group.seasonIds.push(s.id)
      else groups.set(key, { key, title, seasonIds: [s.id] })
    }
  }
  return [...groups.values()].filter(group => group.seasonIds.length > 1).sort((a, b) => a.key < b.key ? -1 : 1)
}

/**
 * 合并：同一条记录谁更新时间新听谁的。
 *
 * 之所以按条比而不是整体覆盖，是因为两台设备各记各的时，
 * 手机改了第二季、电脑改了第一季，覆盖式同步会丢掉其中一半。
 * 日志现在也能改观看日期，所以同样按 updatedAt 比新旧；旧备份没有这个字段时按 0 处理。
 *
 * 删除是唯一「新不一定赢」的地方：一份旧副本里作品还活着、更新时间还很新，
 * 但它没见过那次删除。所以墓碑优先于时间戳——否则删掉的番会被旧设备送回来。
 */
export async function mergeSnapshot(raw: unknown): Promise<MergeResult> {
  const snap = parseSnapshot(raw)
  return db.transaction('rw', snapshotTables(), async () => {
    const result = await applySnapshot(snap, {
      works: db.works, seasons: db.seasons, logs: db.logs, graves: db.graves, mediaShelf: db.mediaShelf,
      deleteSeasonLogs: (ids) => db.logs.where('seasonId').anyOf(ids).delete(),
    })
    if (snap.journal) result.journalChanges = await applyJournal(snap.journal)
    return result
  })
}

interface MergeTable<T> {
  toArray(): PromiseLike<T[]>
  bulkGet(ids: string[]): PromiseLike<(T | undefined)[]>
  bulkPut(rows: T[]): PromiseLike<unknown>
  bulkDelete(ids: string[]): PromiseLike<unknown>
}

interface MergeTables {
  works: MergeTable<Work>
  seasons: MergeTable<Season>
  logs: MergeTable<ProgressLog>
  graves: MergeTable<Grave>
  mediaShelf: MergeTable<ShelfRecord>
  deleteSeasonLogs(ids: string[]): PromiseLike<unknown>
}

// 设备同步直接用 Dexie，搬家预览用内存表。两条路径共用合并规则。
async function applySnapshot(
  snap: Snapshot, tables: MergeTables, onConflict?: (kind: NonNullable<Grave['kind']>, id: string) => void,
): Promise<MergeResult> {
  const res: MergeResult = {
    addedWorks: 0,
    updatedWorks: 0,
    addedSeasons: 0,
    updatedSeasons: 0,
    addedLogs: 0,
    addedMediaShelf: 0,
    updatedMediaShelf: 0,
    conflicts: 0,
  }
  const conflict = (kind: NonNullable<Grave['kind']>, id: string) => {
    res.conflicts = (res.conflicts ?? 0) + 1
    onConflict?.(kind, id)
  }

  /*
   * 先立墓碑，再比记录：墓碑决定一份旧副本还算不算数。
   * 两边都有同一个 id 时取更晚的那块——删除时间越晚，说明越多的设备已经知情。
   * 作品和单独一季共用一张表，靠 kind 分开（老数据没有 kind，按作品算）。
   */
  const workGraves = new Map<string, number>()
  const seasonGraves = new Map<string, number>()
  const logGraves = new Map<string, number>()
  const gravesOf = (kind: Grave['kind']) =>
    kind === 'season' ? seasonGraves : kind === 'log' ? logGraves : workGraves
  const localGraves = await tables.graves.toArray()
  for (const g of localGraves) {
    gravesOf(g.kind).set(g.id, g.at)
  }
  const newGraves: Grave[] = []
  for (const g of snap.graves ?? []) {
    if (!g?.id || !g.at) continue
    const m = gravesOf(g.kind)
    if (g.at > (m.get(g.id) ?? 0)) {
      m.set(g.id, g.at)
      newGraves.push(g)
    }
  }

  // 普通编辑只保留在仍有那条记录的一端；只有手动恢复才撤销更旧的删除。
  const localOnes = (await tables.works.bulkGet([...workGraves.keys()])).filter((w) => w != null)
  const localSeasons = (await tables.seasons.bulkGet([...seasonGraves.keys()])).filter((s) => s != null)
  const restored = new Set<string>()
  const acceptRestores = (records: (Work | Season)[], graves: Map<string, number>) => {
    for (const record of records) {
      const at = graves.get(record.id)
      const restoredAt = record.restoredAt
      if (at == null || restoredAt == null || !Number.isSafeInteger(restoredAt) ||
          restoredAt <= at || restoredAt > record.updatedAt || ('deletedAt' in record && record.deletedAt)) continue
      graves.delete(record.id)
      restored.add(record.id)
    }
  }
  acceptRestores([...localOnes, ...snap.works], workGraves)
  acceptRestores([...localSeasons, ...snap.seasons], seasonGraves)
  // 重放旧墓碑时无需先写再删，也避免触发多余的自动同步。
  const pending = newGraves.filter(g => !restored.has(g.id))
  if (pending.length) await tables.graves.bulkPut(pending)
  const obsolete = localGraves.filter(g => restored.has(g.id)).map(g => g.id)
  if (obsolete.length) await tables.graves.bulkDelete(obsolete)

  /*
   * 对方删掉的季：本地这份跟着删（季没有回收站，就按对方的决定执行）。
   * 但删除之后又动过的（updatedAt 更新）不碰：那是真冲突，留给人处理。
   */
  const deadSeasons = new Set<string>()
  for (const s of localSeasons) {
    const at = seasonGraves.get(s.id)
    if (at == null) continue
    // 对方删了、这边之后又动过：各留一份，记进冲突数
    if (recordAt(s) > at) { conflict('season', s.id); continue }
    deadSeasons.add(s.id)
  }
  if (deadSeasons.size) {
    const ids = [...deadSeasons]
    await tables.deleteSeasonLogs(ids)
    await tables.seasons.bulkDelete(ids)
    res.updatedSeasons += ids.length
  }

  /*
   * 本地还留着一份、但另一台设备已经彻底删掉的作品：软删进回收站，不硬删。
   * 同步不该替人做不可逆的决定——它还留 7 天，随时能捞回来。
   */
  const buries: Work[] = []
  const deadWorks = new Set(workGraves.keys())
  for (const w of localOnes) {
    const at = workGraves.get(w.id)
    if (at == null || w.deletedAt) continue
    if (recordAt(w) > at) {
      deadWorks.delete(w.id)
      conflict('work', w.id)
      continue
    }
    buries.push({ ...w, deletedAt: at, updatedAt: at })
    res.updatedWorks += 1
  }
  if (buries.length) await tables.works.bulkPut(buries)

  const workIds = snap.works.map((w) => w.id)
  const oldWorks = new Map((await tables.works.bulkGet(workIds)).map((w) => [w?.id, w]))
  const putWorks: Work[] = []
  for (const w of snap.works) {
    if (!w?.id) continue
    const old = oldWorks.get(w.id)
    const graveAt = workGraves.get(w.id)
    if (graveAt != null && (deadWorks.has(w.id) || recordAt(w) <= graveAt)) {
      if (deadWorks.has(w.id) && !w.deletedAt && recordAt(w) > graveAt) conflict('work', w.id)
      continue
    }
    if (!old) {
      putWorks.push(w)
      res.addedWorks += 1
    } else {
      const merged = mergeWork(w, old)
      if (merged !== old) {
        putWorks.push(merged)
        res.updatedWorks += 1
      }
    }
  }
  if (putWorks.length) await tables.works.bulkPut(putWorks)

  const seasonIds = snap.seasons.map((s) => s.id)
  const oldSeasons = new Map((await tables.seasons.bulkGet(seasonIds)).map((s) => [s?.id, s]))
  const putSeasons: Season[] = []
  for (const s of snap.seasons) {
    if (!s?.id) continue
    if (deadWorks.has(s.workId)) {
      deadSeasons.add(s.id)
      continue
    }
    const old = oldSeasons.get(s.id)
    const graveAt = seasonGraves.get(s.id)
    if (graveAt != null && (!old || recordAt(s) <= graveAt)) {
      if (!old && recordAt(s) > graveAt) conflict('season', s.id)
      continue
    }
    if (!old) {
      putSeasons.push(s)
      res.addedSeasons += 1
    } else {
      // 元数据与进度分两条轴合并，避免「改季名把进度改回去」
      const merged = mergeSeason(s, old)
      if (!sameSeason(merged, old)) {
        putSeasons.push(merged)
        res.updatedSeasons += 1
      }
    }
  }
  if (putSeasons.length) await tables.seasons.bulkPut(putSeasons)

  if (deadWorks.size || seasonGraves.size) {
    const parents = [...new Set(snap.logs.map((l) => l.seasonId))]
    const found = await tables.seasons.bulkGet(parents)
    for (let i = 0; i < parents.length; i += 1) {
      const s = found[i]
      if (!s || deadWorks.has(s.workId)) deadSeasons.add(parents[i])
    }
  }

  const logIds = snap.logs.map((l) => l.id)
  const oldLogs = new Map((await tables.logs.bulkGet(logIds)).map((l) => [l?.id, l]))
  // 撤销掉的日志：本地这份跟着删，否则历史里会多出一条幽灵记录
  const deadLogs = new Set<string>()
  const localLogs = (await tables.logs.bulkGet([...logGraves.keys()])).filter(
    (l): l is ProgressLog => !!l
  )
  for (const l of localLogs) {
    const at = logGraves.get(l.id)
    if (at == null) continue
    if ((l.updatedAt ?? l.at ?? 0) > at) { conflict('log', l.id); continue }
    deadLogs.add(l.id)
  }
  if (deadLogs.size) await tables.logs.bulkDelete([...deadLogs])

  const putLogs: ProgressLog[] = []
  for (const l of snap.logs) {
    if (!l?.id) continue
    // 季都不收了，挂在它上面的进度日志更不该收
    if (deadSeasons.has(l.seasonId)) continue
    const graveAt = logGraves.get(l.id)
    const old = oldLogs.get(l.id)
    if (graveAt != null && (!old || deadLogs.has(l.id) || recordAt(l) <= graveAt)) {
      if ((!old || deadLogs.has(l.id)) && recordAt(l) > graveAt) conflict('log', l.id)
      continue
    }
    if (!old) {
      putLogs.push(l)
      res.addedLogs += 1
    } else if ((l.updatedAt ?? 0) > (old.updatedAt ?? 0)) {
      // 同一条日志在两台设备上都改过日期：新的那次赢
      putLogs.push(l)
    }
  }
  if (putLogs.length) await tables.logs.bulkPut(putLogs)

  if (snap.mediaShelf?.length) {
    const incomingShelf = checkedShelf(snap.mediaShelf)
    const oldShelf = new Map((await tables.mediaShelf.bulkGet(incomingShelf.map(r => r.id))).map(r => [r?.id, r]))
    const putShelf: ShelfRecord[] = []
    for (const row of incomingShelf) {
      const old = oldShelf.get(row.id)
      if (!old) { putShelf.push(row); res.addedMediaShelf = (res.addedMediaShelf ?? 0) + 1 }
      else {
        const merged = mergeShelfRecord(old, row)
        if (JSON.stringify(merged) !== JSON.stringify(old)) { putShelf.push(merged); res.updatedMediaShelf = (res.updatedMediaShelf ?? 0) + 1 }
      }
    }
    if (putShelf.length) await tables.mediaShelf.bulkPut(putShelf)
  }

  const [works, seasons] = await Promise.all([tables.works.toArray(), tables.seasons.toArray()])
  const duplicates = findIdentityConflicts(works, seasons)
  if (duplicates.length) res.identityConflicts = duplicates
  return res
}

function memoryTable<T extends { id: string }>(rows: T[]): MergeTable<T> {
  const byId = new Map(rows.map(row => [row.id, row]))
  return {
    toArray: async () => [...byId.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    bulkGet: async (ids) => ids.map(id => byId.get(id)),
    bulkPut: async (records) => { for (const row of records) byId.set(row.id, row) },
    bulkDelete: async (ids) => { for (const id of ids) byId.delete(id) },
  }
}

export async function projectSnapshot(incoming: Snapshot, local: Snapshot) {
  const works = memoryTable(local.works)
  const seasons = memoryTable(local.seasons)
  const logs = memoryTable(local.logs)
  const graves = memoryTable(local.graves ?? [])
  const mediaShelf = memoryTable(local.mediaShelf ?? [])
  const conflicts = new Map<string, { kind: NonNullable<Grave['kind']>; id: string }>()
  const result = await applySnapshot(incoming, {
    works, seasons, logs, graves, mediaShelf,
    deleteSeasonLogs: async (ids) => {
      const removed = new Set(ids)
      await logs.bulkDelete((await logs.toArray()).filter(log => removed.has(log.seasonId)).map(log => log.id))
    },
  }, (kind, id) => conflicts.set(`${kind}:${id}`, { kind, id }))
  const [mergedWorks, mergedSeasons, mergedLogs, mergedGraves, mergedMediaShelf] = await Promise.all([
    works.toArray(), seasons.toArray(), logs.toArray(), graves.toArray(), mediaShelf.toArray(),
  ])
  const expected: Snapshot = {
    ...local, works: mergedWorks, seasons: mergedSeasons, logs: mergedLogs, graves: mergedGraves, mediaShelf: mergedMediaShelf,
    ...(incoming.journal && { version: 2, journal: mergeJournal(local.journal, incoming.journal) }),
  }
  return { expected, conflicts: [...conflicts.values()], identities: result.identityConflicts ?? [] }
}

export function mergedEmpty(r: MergeResult): boolean {
  return (
    !r.addedWorks && !r.updatedWorks && !r.addedSeasons && !r.updatedSeasons && !r.addedLogs &&
    !r.journalChanges && !(r.addedMediaShelf ?? 0) && !(r.updatedMediaShelf ?? 0)
  )
}

/** 把一段文本存成文件。备份和 CSV 都走这里 */
export function saveTextFile(name: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
