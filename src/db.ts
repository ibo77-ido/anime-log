import type { ShelfRecord } from '@/lib/mediaShelf'
import Dexie, { type Table } from 'dexie'
import type { EpisodeMeta, Grave, ProgressLog, Region, Season, SeasonTrash, Work } from '@/types'
import { primarySourceKey } from '@/lib/source'
import type { MonthPlanEntry } from '@/lib/monthPlan'
import type { AssistantReceipt } from '@/lib/assistantReceipt'
import type { AssistantConversation } from '@/lib/assistantHistory'
import type { ImportDraftEntry } from '@/lib/importDraft'
import type { RecordEvent, RecordState, PersonalPlan, Edge } from '@/lib/r7'

export class AnimeDB extends Dexie {
  mediaShelf!: Table<ShelfRecord, string>
  works!: Table<Work, string>
  seasons!: Table<Season, string>
  logs!: Table<ProgressLog, string>
  /** 彻底删除后留下的记号，给同步合并认账用 */
  graves!: Table<Grave, string>
  /** 删掉的单季快照，回收站里等恢复或过期清掉 */
  seasonTrash!: Table<SeasonTrash, string>
  importDraft!: Table<ImportDraftEntry, 'draft' | number>

  assistantReceipts!: Table<AssistantReceipt, string>
  assistantConversations!: Table<AssistantConversation, string>
  monthPlans!: Table<MonthPlanEntry, [string, string]>
  localMigrations!: Table<{ id: string; completedAt: number }, string>
  recordEvents!: Table<RecordEvent, string>
  recordStates!: Table<RecordState, string>
  personalPlans!: Table<PersonalPlan, string>
  relations!: Table<Edge, string>

  constructor(name = 'anime-log') {
    super(name)
    this.version(1).stores({
      works: 'id, title, pinned, deletedAt, createdAt, updatedAt',
      seasons: 'id, workId, status, lastWatchedAt, order',
      logs: 'id, seasonId, at',
    })
    // v2 只加一张表，老数据 Dexie 自己搬，不用写 upgrade
    this.version(2).stores({
      graves: 'id, at',
    })
    // v3 同样是加表：单季删除也进回收站
    this.version(3).stores({
      seasonTrash: 'id, workId, deletedAt',
    })
    this.version(4).stores({ importDraft: 'key' })
    this.version(5).stores({ assistantReceipts: 'id, savedAt, pendingAt' })
    this.version(6).stores({ monthPlans: '[month+seasonId], month', localMigrations: 'id' })
    this.version(7).stores({ assistantConversations: 'id, updatedAt' })
    this.version(8).stores({ mediaShelf: 'id, kind, sourceRef' })
    this.version(9).stores({ recordEvents: 'id, recordId, occurredAt, updatedAt, deletedAt', recordStates: 'id, intent, release, updatedAt', personalPlans: 'id, target, day, updatedAt, deletedAt', relations: 'id, from, to, kind, status, updatedAt, deletedAt' })
  }
}

export const db = new AnimeDB()

/** 只统计当前仍在库里的外部条目。调用方在写库事务内查，防止两个窗口同时收录。 */
export async function activeSourceSeasons(): Promise<Map<string, Season>> {
  const [works, seasons] = await Promise.all([db.works.toArray(), db.seasons.toArray()])
  const active = new Set(works.filter((w) => !w.deletedAt).map((w) => w.id))
  const entries = new Map<string, Season>()
  for (const season of seasons) {
    if (!active.has(season.workId)) continue
    const key = primarySourceKey(season)
    if (key) entries.set(key, season)
    for (const link of season.sourceLinks ?? []) entries.set(link.key, season)
  }
  return entries
}

export function uid(prefix = ''): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

/** 新建一部作品 + 它的第一季 */
export async function createWork(input: {
  skipAutoLookup?: boolean
  title: string
  titleOriginal?: string | null
  aliases?: string[]
  type?: Work['type']
  totalEps?: number | null
  airedEps?: number | null
  coverUrl?: string | null
  biliSeasonId?: number | null
  /** 数据源自己的条目 id；不传时退回 biliSeasonId */
  sourceId?: number | null
  yearSeason?: string | null
  episodes?: EpisodeMeta[] | null
  source?: 'bili' | 'bgm' | 'iqiyi'
  pageUrl?: string | null
  sourceTypeLabel?: string | null
  syncedAt?: number
  status?: Season['status']
  /** 第一季是正片还是番外/OVA；不传按正片 */
  kind?: 'main' | 'extra'
  /** 产地；数据源没给就不传，别默认成「国产」 */
  origin?: Region | null
}): Promise<{ work: Work; season: Season }> {
  const now = Date.now()
  const work: Work = {
    id: uid('w_'),
    title: input.title.trim(),
    titleOriginal: input.titleOriginal ?? null,
    aliases: input.aliases ?? [],
    type: input.type ?? 'tv',
    coverUrl: input.coverUrl ?? null,
    coverSeed: input.title.trim(),
    ...(input.skipAutoLookup && { skipAutoLookup: true }),
    biliSeasonId: input.biliSeasonId ?? null,
    bgmId: null,
    pinned: false,
    deletedAt: null,
    yearSeason: input.yearSeason ?? null,
    origin: input.origin ?? null,
    createdAt: now,
    updatedAt: now,
  }
  const season: Season = {
    id: uid('s_'),
    workId: work.id,
    label: work.type === 'movie' ? '剧场版' : '第 1 季',
    order: 1,
    totalEps: input.totalEps ?? null,
    airedEps: input.airedEps ?? null,
    watchedEps: 0,
    status: input.status ?? 'wish',
    kind: input.kind ?? 'main',
    prevStatus: null,
    startedAt: null,
    finishedAt: null,
    lastWatchedAt: null,
    updatedAt: now,
    biliSeasonId: input.biliSeasonId ?? null,
    sourceId: input.sourceId ?? input.biliSeasonId ?? null,
    totalEpsManual: input.sourceId != null || input.biliSeasonId != null ? false : undefined,
    pageUrl: input.pageUrl,
    sourceTypeLabel: input.sourceTypeLabel,
    syncedAt: input.syncedAt,
    source: input.source ?? 'bili',
    episodes: input.episodes ?? null,
  }
  await db.transaction('rw', db.works, db.seasons, async () => {
    await db.works.add(work)
    await db.seasons.add(season)
  })
  return { work, season }
}

export interface WorkInfoPatch {
  title?: string
  titleOriginal?: string | null
  aliases?: string[]
  type?: Work['type']
  origin?: Region | null
}

/**
 * 改作品资料。只动传进来的字段。
 * 改了名字之后 seriesKey 会变，系列归组要重新点一次「合并同系列」——
 * 这里不自动合并，因为改名是用户明确的动作，别偷偷动他的数据。
 */
export async function updateWorkInfo(workId: string, patch: WorkInfoPatch): Promise<void> {
  const next: Partial<Work> = { updatedAt: Date.now() }
  if (patch.title !== undefined) {
    const t = patch.title.trim()
    if (!t) throw new Error('名字不能为空')
    next.title = t
    next.coverSeed = t
  }
  if (patch.titleOriginal !== undefined) {
    const o = patch.titleOriginal?.trim()
    next.titleOriginal = o ? o : null
  }
  if (patch.aliases !== undefined) {
    next.aliases = patch.aliases.map((a) => a.trim()).filter(Boolean)
  }
  if (patch.type !== undefined) next.type = patch.type
  if (patch.origin !== undefined) {
    const origin = patch.origin
    await db.transaction('rw', db.works, async () => {
      const work = await db.works.get(workId)
      if (!work) return
      await db.works.update(workId, {
        ...next, origin, originManual: true,
        originAt: Math.max(Date.now(), (work.originAt ?? 0) + 1),
      })
    })
  } else await db.works.update(workId, next)
}

/** 改季名，比如把「第 2 季」写成「柱训练篇」 */
export async function renameSeason(seasonId: string, label: string): Promise<void> {
  const t = label.trim()
  if (!t) throw new Error('季名不能为空')
  await db.seasons.update(seasonId, { label: t, updatedAt: Date.now() })
}

/**
 * 季上移/下移：和相邻的一季交换位置，然后把 order 重排成 1..n。
 * 不做「只改两个 order」是因为历史数据里 order 可能重复或断号。
 */
export async function moveSeason(seasonId: string, dir: -1 | 1): Promise<boolean> {
  const season = await db.seasons.get(seasonId)
  if (!season) return false
  const all = await db.seasons.where('workId').equals(season.workId).toArray()
  const sorted = [...all].sort((a, b) => a.order - b.order)
  const i = sorted.findIndex((s) => s.id === seasonId)
  const j = i + dir
  if (i < 0 || j < 0 || j >= sorted.length) return false

  const swapped = [...sorted]
  ;[swapped[i], swapped[j]] = [swapped[j], swapped[i]]

  const now = Date.now()
  await db.transaction('rw', db.seasons, db.works, async () => {
    for (let k = 0; k < swapped.length; k += 1) {
      await db.seasons.update(swapped[k].id, { order: k + 1, updatedAt: now })
    }
    await db.works.update(season.workId, { updatedAt: now })
  })
  return true
}

/**
 * 把一季挪到指定位置，给拖动排序用。
 *
 * 和 moveSeason 一样，落库时把所有季重排成 1..n —— 历史数据里 order
 * 可能重复或断号，只改两个数字修不好。拖动只关心「落在第几位」，
 * 中间那些季的位移由这里统一算，界面上不用自己维护。
 */
export async function moveSeasonTo(seasonId: string, toIndex: number): Promise<boolean> {
  const season = await db.seasons.get(seasonId)
  if (!season) return false
  const all = await db.seasons.where('workId').equals(season.workId).toArray()
  const sorted = [...all].sort((a, b) => a.order - b.order)
  const from = sorted.findIndex((s) => s.id === seasonId)
  if (from < 0) return false
  const to = Math.max(0, Math.min(sorted.length - 1, toIndex))
  if (from === to) return false

  const next = [...sorted]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)

  const now = Date.now()
  await db.transaction('rw', db.seasons, db.works, async () => {
    for (let i = 0; i < next.length; i += 1) {
      if (next[i].order !== i + 1) await db.seasons.update(next[i].id, { order: i + 1, updatedAt: now })
    }
    await db.works.update(season.workId, { updatedAt: now })
  })
  return true
}

/**
 * 把一季从当前作品移出，单独成为一部作品。
 *
 * 场景：收番时把两部不同的番收进了同一个作品，或者番外/剧场版被并进正片，
 * 想把它拆出来单独记。季本身、它的进度日志、来源绑定都原样保留，
 * 只是换个 workId，一条记录都不删——这跟「删掉再重收」是两回事。
 *
 * 只剩一季的作品不让移：它本来就是独立的，拆出去只会多出一部同名作品。
 */
export async function detachSeason(seasonId: string): Promise<{
  ok: boolean
  workId?: string
  title?: string
  reason?: string
}> {
  const season = await db.seasons.get(seasonId)
  if (!season) return { ok: false, reason: '这一季已经不在了' }
  const siblings = await db.seasons.where('workId').equals(season.workId).toArray()
  if (siblings.length <= 1) return { ok: false, reason: '这部作品只有这一季，它本来就是独立的' }
  const work = await db.works.get(season.workId)
  if (!work) return { ok: false, reason: '原作品已经不在了' }

  const now = Date.now()
  const label = season.label?.trim() || `第 ${season.order} 季`
  // 「某番 第 2 季」比孤零零一个「第 2 季」可读；原名已含季名时不重复拼
  const title = work.title.includes(label) ? work.title : `${work.title} ${label}`

  const detached: Work = {
    id: uid('w_'),
    title,
    titleOriginal: work.titleOriginal,
    aliases: [],
    type: work.type,
    // 季自己的封面优先：外站条目常常每季一张，用整部作品的封面会张冠李戴
    coverUrl: season.coverUrl ?? work.coverUrl ?? null,
    coverSeed: title,
    biliSeasonId: season.biliSeasonId ?? null,
    bgmId: null,
    pinned: false,
    deletedAt: null,
    yearSeason: work.yearSeason,
    origin: work.origin ?? null,
    originManual: work.originManual,
    ...(work.skipAutoLookup && { skipAutoLookup: true }),
    originAt: work.originAt,
    createdAt: now,
    updatedAt: now,
  }

  await db.transaction('rw', db.works, db.seasons, async () => {
    await db.works.add(detached)
    await db.seasons.update(seasonId, { workId: detached.id, order: 1, updatedAt: now })
    // 原作品剩下的季紧一紧，别留断号
    const rest = siblings.filter((s) => s.id !== seasonId).sort((a, b) => a.order - b.order)
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i].order !== i + 1) await db.seasons.update(rest[i].id, { order: i + 1, updatedAt: now })
    }
    await db.works.update(work.id, { updatedAt: now })
  })
  return { ok: true, workId: detached.id, title }
}

/**
 * 删掉单独一季。和删作品一样先进回收站：
 * 整条季 + 它的进度日志存一份快照（db.seasonTrash），7 天内可原样恢复。
 *
 * 允许删到一季不剩：作品本身留着，只是暂时没有季。
 * 以前拦最后一份，结果是「管理季度」删不干净，想清空只能去详情里删整部作品，
 * 连作品记录一起丢掉。空作品会在全库页单独列出来，可以再从那里删掉。
 *
 * 删完留一块 `kind: 'season'` 的墓碑：另一台设备还留着一份，
 * 不给同步留记号的话它下次推送就把这季送回来了。
 */
export async function deleteSeason(seasonId: string): Promise<{ ok: boolean; reason?: string }> {
  const season = await db.seasons.get(seasonId)
  if (!season) return { ok: false, reason: '这一季已经不在了' }

  const now = Date.now()
  const work = await db.works.get(season.workId)
  await db.transaction('rw', db.seasons, db.logs, db.works, db.graves, db.seasonTrash, async () => {
    const logs = await db.logs.where('seasonId').equals(seasonId).toArray()
    const label = season.label || `第 ${season.order} 季`
    await db.seasonTrash.put({
      id: seasonId,
      workId: season.workId,
      title: `${work?.title ?? '（作品已删）'} · ${label}`,
      season,
      logs,
      deletedAt: now,
    })
    await db.logs.where('seasonId').equals(seasonId).delete()
    await db.seasons.delete(seasonId)
    await db.graves.put({ id: seasonId, at: now, kind: 'season' })
    await db.works.update(season.workId, { updatedAt: now })
  })
  return { ok: true }
}

/**
 * 从回收站恢复一季：季和它的日志都按原来的 id 写回，进度一条不少。
 *
 * 季号只在不冲突时保持原样：如果那部作品里已经有同一季号（比如删掉后又手动加了一季），
 * 就排到最后，避免两季抢同一个位置。**季名不重写**——按以前踩过的坑，
 * 自动按位置改季名会造出「第 4 季」这种数据源里根本没有的季。
 */
export async function restoreSeason(seasonId: string): Promise<{ ok: boolean; reason?: string }> {
  const row = await db.seasonTrash.get(seasonId)
  if (!row) return { ok: false, reason: '回收站里没有这一季' }

  const work = await db.works.get(row.workId)
  if (!work) return { ok: false, reason: '它属于的作品已经彻底删除了，恢复不了' }
  if (work.deletedAt) return { ok: false, reason: `《${work.title}》还在回收站里，先恢复作品` }

  const now = Math.max(Date.now(), row.deletedAt + 1)
  await db.transaction('rw', db.seasons, db.logs, db.works, db.graves, db.seasonTrash, async () => {
    const siblings = await db.seasons.where('workId').equals(row.workId).toArray()
    const taken = new Set(siblings.map((s) => s.order))
    const maxOrder = siblings.reduce((n, s) => Math.max(n, s.order), 0)
    const order = taken.has(row.season.order) ? maxOrder + 1 : row.season.order

    await db.seasons.put({ ...row.season, workId: row.workId, order, updatedAt: now, restoredAt: now })
    if (row.logs.length) await db.logs.bulkPut(row.logs)
    await db.graves.delete(row.id)
    await db.seasonTrash.delete(row.id)
    await db.works.update(row.workId, { updatedAt: now })
  })
  return { ok: true }
}

// 软删除仅隐藏；彻底清理时保留同 ID 的解除时间，防止旧设备推回关联与计划。
async function retireTargets(workIds: string[], seasonIds: string[]) {
  const keys = new Set([...workIds.map(id => 'work:' + id), ...seasonIds.map(id => 'season:' + id)])
  if (!keys.size) return
  const now = Date.now()
  const retire = (row: Edge | PersonalPlan) => {
    row.updatedAt = row.deletedAt = Math.max(now, row.updatedAt + 1)
    if ('evidence' in row) { row.evidence = ''; delete row.scope }
  }
  await db.relations.filter(e => !e.deletedAt && (keys.has(e.from) || keys.has(e.to))).modify(retire)
  await db.personalPlans.where('target').anyOf([...keys]).filter(p => !p.deletedAt).modify(retire)
}

/** 从回收站彻底删掉一季：快照没了，墓碑补上，别的设备不会把它推回来 */
export async function purgeSeason(seasonId: string): Promise<void> {
  await db.transaction('rw', [db.seasonTrash, db.graves, db.relations, db.personalPlans], async () => {
    const row = await db.seasonTrash.get(seasonId)
    if (row) await retireTargets([], [seasonId])
    await db.seasonTrash.delete(seasonId)
    await db.graves.put({ id: seasonId, at: row?.deletedAt ?? Date.now(), kind: 'season' })
  })
}

/** 列表与助手共用同一个置顶限额，事务内重新检查。 */
export async function setWorkPinned(workId: string, pinned: boolean): Promise<boolean> {
  return db.transaction('rw', db.works, async () => {
    const work = await db.works.get(workId)
    if (!work || work.deletedAt) throw new Error('作品已不在番库中')
    if (work.pinned === pinned) return false
    if (pinned && await db.works.filter(w => w.pinned && !w.deletedAt).count() >= 5) throw new Error('置顶最多 5 部，先取消一个')
    await db.works.update(workId, { pinned, updatedAt: Date.now() })
    return true
  })
}

/** 软删除：进回收站 */
export async function softDeleteWork(workId: string): Promise<void> {
  await db.works.update(workId, { deletedAt: Date.now(), updatedAt: Date.now() })
}

/**
 * 彻底删除：作品 + 它的季度 + 进度日志。回收站里手动清空时用。
 * 删完留一块墓碑——只在自己库里消失、不给同步留记号的话，
 * 另一台设备一次全量推送就能把它送回来。
 */
export async function purgeWork(workId: string): Promise<void> {
  await db.transaction('rw', [db.works, db.seasons, db.logs, db.graves, db.seasonTrash, db.relations, db.personalPlans], async () => {
    const work = await db.works.get(workId)
    const at = work?.deletedAt ?? Date.now()
    const seasons = await db.seasons.where('workId').equals(workId).toArray()
    const ids = seasons.map((s) => s.id)
    await retireTargets([workId], ids.concat(await db.seasonTrash.where('workId').equals(workId).primaryKeys()))
    if (ids.length) await db.logs.where('seasonId').anyOf(ids).delete()
    await db.seasons.where('workId').equals(workId).delete()
    // 作品都没了，它那几季的回收站快照也没有恢复的去处
    await db.seasonTrash.where('workId').equals(workId).delete()
    await db.works.delete(workId)
    await db.graves.put({ id: workId, at })
  })
}

export async function restoreWork(workId: string): Promise<void> {
  await db.transaction('rw', db.works, db.graves, async () => {
    const at = (await db.graves.get(workId))?.at ?? 0
    const now = Math.max(Date.now(), at + 1)
    await db.works.update(workId, { deletedAt: null, updatedAt: now, restoredAt: now })
    // 从回收站捞回来了，墓碑就得一起撤掉，否则别的设备还会照它删一遍
    await db.graves.delete(workId)
  })
}

export async function purgeExpiredTrash(days = 7): Promise<number> {
  const cutoff = Date.now() - days * 86400_000
  // 在同一写事务内判断过期，避免与另一窗口的恢复交错。
  return db.transaction('rw', [db.works, db.seasons, db.logs, db.graves, db.seasonTrash, db.relations, db.personalPlans], async () => {
    const expired = await db.works.filter(w => !!w.deletedAt && w.deletedAt < cutoff).toArray()
    const ids = expired.map(w => w.id)
    const trash = await db.seasonTrash.filter(s => s.deletedAt < cutoff || ids.includes(s.workId)).toArray()
    if (!ids.length && !trash.length) return 0
    const seasonIds = ids.length ? await db.seasons.where('workId').anyOf(ids).primaryKeys() : []
    await retireTargets(ids, seasonIds.concat(trash.map(s => s.id)))
    if (seasonIds.length) await db.logs.where('seasonId').anyOf(seasonIds).delete()
    await db.seasons.bulkDelete(seasonIds)
    await db.seasonTrash.bulkDelete(trash.map(s => s.id))
    await db.works.bulkDelete(ids)
    await db.graves.bulkPut(expired.map(w => ({ id: w.id, at: w.deletedAt ?? cutoff })))
    return ids.length + trash.filter(s => s.deletedAt < cutoff).length
  })
}

/**
 * 一次性修复：外站聚合的「更新至 N 集」曾被当成已播数写进库。
 *
 * 那个数字严重滞后（《沧元图》聚合接口写 60，优酷实际已 105+），
 * 而 `epCeiling` 在总数未知时会拿它封顶——进度记到 60 就再也加不上去，
 * 界面还显示「已追平·等更新」。
 *
 * 只清「外站 + 总数未知」这一档：`52集全` 那种是确定结论，不动。
 * 幂等，跑多少次结果一样。
 */
export async function repairIqiyiAired(): Promise<number> {
  let fixed = 0
  await db.seasons.toCollection().modify((s) => {
    if (s.source !== 'iqiyi') return
    if (s.pageUrl) return
    if (s.totalEps != null) return
    if (s.airedEps == null) return
    s.airedEps = null
    fixed += 1
  })
  return fixed
}

/**
 * 一次性修复：早期版本算季名时没处理书名号，会残留成「【】第二季」。
 * 启动时扫一遍，把纯括号残渣清掉。
 *
 * 这里**不再**处理「同一作品里季名重复」的情况——原来那一步是把重名的季
 * 按它在列表里的位置改写成「第 N 季」。这条很危险：
 * - 它每次启动都会跑，等于反复改写你库里的季名；
 * - 它认得的是「位置」不是「身份」，两季番外篇重名就会被改成「第 3 季」「第 4 季」，
 *   用户看到的「不存在的季」有一部分就是这么来的；
 * - 重名的真正解法是判重（同一个条目只该有一季），交给 `dedupeSeasons`
 *   和体检里的「同一季被收了两次」，而不是编一个序号糊过去。
 */
export async function repairSeasonLabels(): Promise<number> {
  let fixed = 0

  await db.seasons.toCollection().modify((s) => {
    if (!s.label) return
    if (!/[【】《》「」『』]/.test(s.label)) return
    const cleaned = s.label.replace(/[【】《》「」『』]/g, '').trim()
    if (cleaned && cleaned !== s.label) {
      s.label = cleaned
      fixed += 1
    }
  })

  return fixed
}
