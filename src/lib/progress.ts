import { db, uid } from '@/db'
import { progressUndoConflict, receiptInUndoWindow } from '@/lib/assistantReceipt'
import { epCeiling, finishTarget, seasonProgressType } from '@/lib/runstate'
import { manualContinuation } from '@/lib/seasonContinuation'
import { clearCompletedResume, validResumePoint } from '@/lib/resume'
import { searchScope, specialRequest, withoutSearchScope } from '@/lib/searchScope'
import { isStandaloneItem } from '@/lib/standalone'
import type { DatePrecision, LogSource, MediaType, ProgressLog, ResumePoint, Season, Status, Work } from '@/types'

export interface ApplyResult {
  seasonId: string
  logId: string
  from: number
  to: number
  /** 进度已在最后一集，但状态还不是「看完」——交给 UI 延时转状态 */
  atEnd: boolean
  /** 延时结算只能使用记末集时已经核对过的相邻季。 */
  continuation?: { manual: boolean; identity: string }
}

/** 离开「看完」时该恢复成什么。老数据没有 prevStatus 时退回「在追」。 */
function statusBeforeDone(season: Season): Status {
  const p = season.prevStatus
  return p && p !== 'done' ? p : 'watching'
}

/** 续看只记位置，不写观看日志、不移动「最近观看」的排序。 */
export async function setResumePoint(seasonId: string, point: ResumePoint | null): Promise<boolean> {
  return db.transaction('rw', db.seasons, db.works, async () => {
    const season = await db.seasons.get(seasonId)
    if (!season) return false
    if (point) {
      const work = await db.works.get(season.workId)
      const ceiling = finishTarget(season, work?.type ?? 'tv')
      if (season.status === 'done' || season.status === 'dropped' || !validResumePoint(point) ||
          point.episode <= season.watchedEps || (ceiling != null && point.episode > ceiling)) return false
    }
    await db.seasons.update(seasonId, { resume: point, resumeAt: Math.max(Date.now(), (season.resumeAt ?? 0) + 1) })
    return true
  })
}

/**
 * 记录进度。所有进度改动的唯一入口。
 * 同时写日志、更新季、刷新作品的 updatedAt（用于排序）。
 */
export async function applyProgress(params: {
  seasonId: string
  source: LogSource
  commandId?: string
  expectedVersion?: number
  /** 补记时传观看日期；不传就是今天 */
  watchedAt?: number | null
  datePrecision?: DatePrecision
  /**
   * 只是「拨正写错的值」，不是一次观看。
   * 体检修正走这里：不刷新 lastWatchedAt、不覆盖 finishedAt，
   * 否则一部去年看完的番会被算进「今年看完」，还会跳到「最近」列表最前。
   */
  keepTime?: boolean
} & ({ toEp: number; delta?: never } | { delta: number; toEp?: never })): Promise<ApplyResult | null> {
  const { seasonId, source } = params
  const watchedNow = Date.now()
  const wd = params.watchedAt != null
    ? { ts: params.watchedAt, precision: params.datePrecision ?? 'day' }
    : { ts: watchedNow, precision: 'day' as DatePrecision }

  const logId = params.commandId ? 'l_cmd_' + params.commandId : uid('l_')
  if (params.commandId && !/^[\w.:-]{1,160}$/.test(params.commandId)) throw new Error('无效的记录命令')
  return db.transaction('rw', [db.seasons, db.works, db.logs, ...(params.commandId ? [db.graves] : [])], async () => {
    if (params.commandId && (await db.logs.get(logId) || await db.graves.get(logId))) return null
    const season = await db.seasons.get(seasonId)
    if (!season || (params.expectedVersion != null && params.expectedVersion !== progressVersion(season))) return null
    const work = await db.works.get(season.workId)
    if (work?.deletedAt) return null

    const now = nextProgressVersion(season)
    const from = season.watchedEps
    const isMovie = seasonProgressType(work?.type ?? 'tv', season) === 'movie'
    const total = isMovie ? 1 : season.totalEps
    const aired = isMovie ? null : season.airedEps
    /*
     * 上限取「已播」而不是「总集数」：
     * 连载番 total 是 24 但只播到 10，记到 24 等于记了根本不存在的集数。
     * aired 未知（手动添加、老数据）时才退回 total。
     * 这条规则和列表行的连加上限、详情页的拖动上限共用一个函数。
     */
    const ceiling = epCeiling({ totalEps: total, airedEps: aired })
    const requested = params.toEp ?? from + params.delta!
    if (!Number.isFinite(requested)) return null
    const raw = Math.max(0, Math.floor(requested))
    let target = ceiling != null ? Math.min(raw, ceiling) : raw
    // 旧数据可能已经被记到超过已播，别因为一次 +1 反而把进度打回去
    if (ceiling != null && from > ceiling && raw >= from) target = from
    if (target === from) {
      if (isMovie && target === 0 && season.status === 'done') {
        await db.seasons.update(seasonId, { status: statusBeforeDone(season), prevStatus: null,
          finishedAt: null, updatedAt: now, progressAt: now })
        await db.works.update(season.workId, { updatedAt: now })
      }
      return null
    }

    const log: ProgressLog = {
      id: logId,
      seasonId,
      fromEp: from,
      toEp: target,
      at: now,
      watchedAt: wd.ts,
      datePrecision: wd.precision,
      updatedAt: now,
      source,
    }
    await db.logs.add(log)

    // 这些时间都记「观看那天」：补记旧集数不该伪装成今天刚看
    const patch: Partial<Season> = {
      watchedEps: target,
      updatedAt: now,
      // 进度单独一条时间轴：双端同步时不会因为对方改了季名就把这次进度盖掉
      progressAt: now,
    }
    if (!params.keepTime) {
      // 补记的是旧日期，不能把「最近一次看」倒退回去
      patch.lastWatchedAt = Math.max(wd.ts, season.lastWatchedAt ?? 0)
    }
    if (!params.keepTime && target > 0 && season.startedAt == null) patch.startedAt = wd.ts

    const reachedEnd = total != null && target >= total
    if (!params.keepTime) patch.finishedAt = reachedEnd ? wd.ts : null

    if (reachedEnd) {
      // 到达最后一集：状态不在这里改，交给 UI 等 3 秒后完成，
      // 这样用户有机会在窗口内撤销。
    } else if (season.status === 'done' && !(params.keepTime && target === ceiling)) {
      // 从「看完」退了回来；体检补到已播上限仍保留「看完」。
      patch.status = statusBeforeDone(season)
      patch.prevStatus = null
    } else if (target > 0 && season.status === 'wish') {
      // 开始看了，就别再挂在「想看」里
      patch.status = 'watching'
    }

    Object.assign(patch, clearCompletedResume(season, target, patch.status ?? season.status, now))
    await db.seasons.update(seasonId, patch)
    await db.works.update(season.workId, { updatedAt: now })

    const atEnd = reachedEnd && season.status !== 'done'
    const continuation = atEnd && work ? await continuationTarget(work, season) : undefined
    return {
      seasonId,
      logId,
      from,
      to: target,
      atEnd,
      ...(continuation && { continuation: { manual: manualContinuation(), identity: continuation.identity } }),
    }
  })
}

export interface ProgressCompletion {
  logId: string
  version: number
  workId: string
  label: string
  next?: { id: string; label: string; startedVersion: number | null; manual?: string }
  continuationChanged?: boolean
}

const progressVersion = (season: Season) => season.progressAt ?? season.updatedAt
const nextProgressVersion = (season: Season) => Math.max(Date.now(), progressVersion(season) + 1)

/** order 只表示展示顺序。接续要求本季和后一季都有唯一、明确的正季编号。 */
export function adjacentMainSeason(currentId: string, siblings: Season[], workType: MediaType) {
  const byNumber = new Map<number, Season | null>()
  const workId = siblings.find(season => season.id === currentId)?.workId
  if (!workId) return
  let currentNo: number | undefined
  for (const season of siblings) {
    if (season.workId !== workId || season.kind === 'extra') continue
    const type = seasonProgressType(season.mediaType ?? workType, season)
    const titles = [season.label, season.sourceTitle, season.entryTitle]
      .filter((t): t is string => !!t).map(t => t.normalize('NFKC').trim())
    if (titles.some(title => specialRequest(title) ||
        isStandaloneItem({ title, type, sourceTypeLabel: season.sourceTypeLabel }))) continue

    const numbers = new Set<number>()
    let ambiguous = false
    for (const title of titles) {
      const scope = searchScope(title)
      // 搜索可兼容期、部和编号篇章；这些字样本身不足以授权自动修改另一季。
      if (scope.part || /[上下中]篇|第\s*[一二三四五六七八九十\d]+\s*(?:期|部|篇章)/u.test(title)) ambiguous = true
      if (scope.season == null) continue
      numbers.add(scope.season)
      // 搜索只取首个季号，不能把「S2 / S3」这样的合集当作 S2。
      const other = scope.base ? searchScope(withoutSearchScope(title)).season : null
      if (other != null) numbers.add(other)
    }
    for (const no of numbers) {
      if (!Number.isSafeInteger(no) || no < 1) continue
      if (season.id === currentId) currentNo = no
      // 同号、分篇或标题互相矛盾时保留歧义，不能靠先后顺序或「想看」状态挑一条。
      byNumber.set(no, numbers.size === 1 && !ambiguous && !byNumber.has(no) ? season : null)
    }
  }
  if (!currentNo || !byNumber.get(currentNo)) return
  return byNumber.get(currentNo + 1) ?? undefined
}

async function continuationTarget(work: Work, season: Season) {
  const siblings = await db.seasons.where('workId').equals(work.id).toArray()
  return continuationFor(work, season, siblings)
}

export function continuationFor(work: Work, season: Season, siblings: Season[]) {
  const next = adjacentMainSeason(season.id, siblings, work.type)
  // 两次核对之间本季会正常推进自身版本。只固定其身份，下一季还必须保持原有状态与版本。
  const identity = (item: Season) => [item.id, item.label, item.kind, item.source, item.sourceId,
    item.sourceTitle, item.entryTitle, item.sourceLinkAt, item.restoredAt, item.mediaType]
  return { next, identity: JSON.stringify([work.id, work.createdAt, work.restoredAt, work.title, work.type,
    identity(season), next && identity(next), next?.updatedAt, next?.progressAt, next?.resumeAt, next?.status, next?.watchedEps]) }
}

export function continuationLabel(season: Season) {
  if (season.label.trim()) return season.label
  const number = searchScope(season.sourceTitle || '').season ?? searchScope(season.entryTitle || '').season
  return number ? `第 ${number} 季` : '下一季'
}

/** 只完成仍由指定日志代表的末集变更。下一季状态在同一事务里处理。 */
export async function completeProgress(logId: string, commandId?: string, pending?: ApplyResult['continuation']): Promise<ProgressCompletion | null> {
  const tables = [db.seasons, db.works, db.logs, ...(commandId ? [db.assistantReceipts] : [])]
  return db.transaction('rw', tables, async () => {
    if (commandId) {
      const receipt = await db.assistantReceipts.get(commandId)
      if (!receipt || receipt.result.progress?.logId !== logId || receipt.undoneAt) return null
      if (receipt.pendingAt == null) return receipt.completion ?? null
      if (receipt.pendingAt > Date.now()) return null
      pending = receipt.result.progress.continuation
      await db.assistantReceipts.update(commandId, { pendingAt: null })
    }
    const log = await db.logs.get(logId)
    const season = log && await db.seasons.get(log.seasonId)
    const work = season && await db.works.get(season.workId)
    if (!log || !season || !work || work.deletedAt || season.status === 'done' ||
        season.watchedEps !== log.toEp || progressVersion(season) !== log.at) return null
    const total = seasonProgressType(work.type, season) === 'movie' ? 1 : season.totalEps
    if (total == null || log.toEp !== total) return null
    const version = nextProgressVersion(season)
    await db.seasons.update(season.id, {
      status: 'done', prevStatus: season.status, finishedAt: season.finishedAt ?? version,
      ...clearCompletedResume(season, season.watchedEps, 'done', version), updatedAt: version, progressAt: version,
    })
    await db.works.update(work.id, { updatedAt: version })
    const candidate = await continuationTarget(work, season)
    const manual = manualContinuation()
    const changed = pending && (pending.manual !== manual || pending.identity !== candidate.identity)
    const next = changed ? undefined : candidate.next
    const startedVersion = next?.status === 'wish' && !manual ? nextProgressVersion(next) : null
    if (next && startedVersion !== null) {
      await db.seasons.update(next.id, { status: 'watching', finishedAt: null, prevStatus: null,
        updatedAt: startedVersion, progressAt: startedVersion })
    }
    const completion = { logId, version, workId: work.id, label: season.label,
      ...(changed && { continuationChanged: true }),
      next: next && { id: next.id, label: continuationLabel(next), startedVersion,
        ...(manual && next.status === 'wish' && { manual: candidate.identity }) } }
    if (commandId) await db.assistantReceipts.update(commandId, { completion })
    return completion
  })
}

/** 用户另行确认的接续独立于前季记录，不记第一集，也不随撤销前季一起回退。 */
export function startNextSeason(completion: ProgressCompletion): Promise<boolean> {
  return db.transaction('rw', db.works, db.logs, db.seasons, async () => {
    const { next, logId, workId, version } = completion
    if (!next?.manual || next.startedVersion !== null) return false
    const log = await db.logs.get(logId)
    const season = log && await db.seasons.get(log.seasonId)
    const work = await db.works.get(workId)
    if (!log || !season || !work || work.deletedAt || season.workId !== work.id ||
        season.status !== 'done' || season.watchedEps !== log.toEp || progressVersion(season) !== version) return false
    const candidate = await continuationTarget(work, season)
    const target = candidate.next
    if (!manualContinuation() || candidate.identity !== next.manual || target?.id !== next.id || target.status !== 'wish') return false
    const started = nextProgressVersion(target)
    await db.seasons.update(target.id, { status: 'watching', updatedAt: started, progressAt: started })
    return true
  })
}

/** 仅撤销仍有效的进度，保留同步或另一个入口已经做的后续修改。 */
export async function undoLog(logId: string, completion?: ProgressCompletion, commandId?: string): Promise<boolean> {
  const tables = [db.seasons, db.works, db.logs, db.graves, ...(commandId != null ? [db.assistantReceipts] : [])]
  return db.transaction('rw', tables, async () => {
    const receipt = commandId != null ? await db.assistantReceipts.get(commandId) : undefined
    if (commandId != null && (!receipt || receipt.result.progress?.logId !== logId ||
        !receiptInUndoWindow(receipt) || await progressUndoConflict(receipt))) return false
    const effect = receipt ? receipt.completion : completion
    const log = await db.logs.get(logId)
    const season = log && await db.seasons.get(log.seasonId)
    const work = season && await db.works.get(season.workId)
    const completed = effect?.logId === logId && effect.workId === work?.id ? effect : undefined
    if (!log || !season || !work || work.deletedAt || season.watchedEps !== log.toEp ||
        progressVersion(season) !== (completed?.version ?? log.at)) return false
    const now = nextProgressVersion(season)
    const next = completed?.next
    if (next && next.startedVersion !== null) {
      const current = await db.seasons.get(next.id)
      if (current?.workId === work.id && current.status === 'watching' && progressVersion(current) === next.startedVersion) {
        const version = nextProgressVersion(current)
        await db.seasons.update(next.id, { status: 'wish', updatedAt: version, progressAt: version })
      }
    }

    /*
     * 「最近一次看」按剩下那些日志重算，别写成 now。
     * 写 now 等于撤销一次补记（比如补的是上个月的日期）之后，
     * 这部番却跳到「最近」列表的最前面——它其实一个月没动了。
     * 和 setLogWatchDate 里改日期后的重算保持同一口径。
     */
    const rest = await db.logs.where('seasonId').equals(log.seasonId).toArray()
    const dates = rest
      .filter((l) => l.id !== logId && l.source !== 'reset' && l.source !== 'fix')
      .map((l) => l.watchedAt ?? l.at)

    const patch: Partial<Season> = {
      watchedEps: log.fromEp,
      lastWatchedAt: dates.length ? Math.max(...dates) : null,
      updatedAt: now,
      progressAt: now,
      finishedAt: null,
    }
    if (season.status === 'done') {
      patch.status = statusBeforeDone(season)
      patch.prevStatus = null
    }

    Object.assign(patch, clearCompletedResume(season, log.fromEp, patch.status ?? season.status, now))
    await db.seasons.update(season.id, patch)
    await db.works.update(season.workId, { updatedAt: now })
    await db.logs.delete(logId)
    /*
     * 删掉的日志也留一块墓碑。
     * 少了它，另一台设备一次全量推送就能把这条日志送回来——
     * 于是历史里多一条「0 → 1」，而进度已经退回 0，两边对不上。
     */
    await db.graves.put({ id: logId, at: now, kind: 'log' })
    if (receipt) await db.assistantReceipts.update(receipt.id, { pendingAt: null, undoneAt: now })
    return true
  })
}

/** 改一条历史记录的观看日期。只动日志本身，不碰进度。 */
export async function setLogWatchDate(
  logId: string,
  watchedAt: number,
  precision: DatePrecision
): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', db.logs, db.seasons, async () => {
    const log = await db.logs.get(logId)
    if (!log) return
    await db.logs.update(logId, { watchedAt, datePrecision: precision, updatedAt: now })

    // 「最近一次看」跟着最晚的观看日期走，改完日期 stale 标记才不会骗人
    const rest = await db.logs.where('seasonId').equals(log.seasonId).toArray()
    const dates = rest
      .filter((l) => l.source !== 'reset' && l.source !== 'fix')
      .map((l) => l.watchedAt ?? l.at)
    if (dates.length) {
      await db.seasons.update(log.seasonId, {
        lastWatchedAt: Math.max(...dates),
        // 只改了观看日期，进度轴也要动一下，否则同步时这条修正会被当成旧数据
        progressAt: now,
      })
    }
  })
}

/** 改状态。弃番时清空进度并写一条 reset 日志。 */
export async function setSeasonStatus(seasonId: string, status: Status, source: LogSource = 'input'): Promise<void> {
  await db.transaction('rw', db.seasons, db.works, db.logs, async () => {
    const season = await db.seasons.get(seasonId)
    if (!season) return

    const now = nextProgressVersion(season)
    const patch: Partial<Season> = { status, updatedAt: now, progressAt: now }

    if (status === 'done') {
      // 记住「看完」之前是什么，方便进度退回去时复原
      if (season.status !== 'done') patch.prevStatus = season.status
      patch.finishedAt = season.status === 'done' ? season.finishedAt ?? now : now

      // 显式标看完只补到已播上限；电影是一整部，不依赖来源是否提供集数。
      const end = finishTarget(season, (await db.works.get(season.workId))?.type ?? 'tv')
      if (end != null && season.watchedEps < end) {
        await db.logs.add({
          id: uid('l_'),
          seasonId,
          fromEp: season.watchedEps,
          toEp: end,
          at: now,
          watchedAt: now,
          datePrecision: 'day',
          updatedAt: now,
          source,
        })
        patch.watchedEps = end
        patch.startedAt = season.startedAt ?? now
        patch.lastWatchedAt = Math.max(now, season.lastWatchedAt ?? 0)
      }
    } else {
      patch.prevStatus = null
      patch.finishedAt = null
    }

    if (status === 'dropped' && season.watchedEps > 0) {
      await db.logs.add({
        id: uid('l_'),
        seasonId,
        fromEp: season.watchedEps,
        toEp: 0,
        at: now,
        watchedAt: now,
        datePrecision: 'day',
        updatedAt: now,
        source: 'reset',
      })
      patch.watchedEps = 0
    }

    Object.assign(patch, clearCompletedResume(season, patch.watchedEps ?? season.watchedEps, status, now))
    await db.seasons.update(seasonId, patch)
    await db.works.update(season.workId, { updatedAt: now })
  })
}

/**
 * 改总集数。进度会被钳到新上限，状态随之同步：
 * 改小到已看完 → 自动转「看完」；改大到没看完 → 退回原来的状态。
 *
 * `meta` 是给「重新检索」用的：那一趟同时拿回了总集数、已播集数和封面，
 * 三样必须落在同一个事务里——分成两次写，中间崩掉或被别的写入插进来，
 * 就会留下「总集数 24、已播还是上一版」这种自相矛盾的季。
 *
 * 注意 meta 只放元数据，别放进度/状态字段：钳制结果和状态迁移一律以
 * 这里算出来的为准（见测试「meta 里的进度字段不能盖掉钳制结果」）。
 */
export async function setTotalEps(
  seasonId: string,
  total: number | null,
  meta?: Partial<Season>
): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', db.seasons, db.works, async () => {
    const season = await db.seasons.get(seasonId)
    if (!season) return

    const t = total != null ? Math.max(1, Math.floor(total)) : null
    if (t != null && (meta?.sourceLinks ?? season.sourceLinks)?.some(link => (link.end ?? 0) > t)) {
      throw new Error('总集数小于已关联的分篇范围，请先核对或解除关联')
    }
    const patch: Partial<Season> = { ...meta, totalEps: t, updatedAt: now }
    if (!meta) patch.totalEpsManual = true

    let watched = season.watchedEps
    if (t != null && watched > t) watched = t

    // 四个推算字段先按当前值归位，下面再按规则改写；
    // 这样 meta 里就算误传了 watchedEps / status，也盖不掉推算结果
    patch.watchedEps = watched
    patch.status = season.status
    patch.prevStatus = season.prevStatus
    patch.finishedAt = season.finishedAt

    const isMovie = seasonProgressType((await db.works.get(season.workId))?.type ?? 'tv', season) === 'movie'
    const atEnd = isMovie ? watched >= 1 || season.status === 'done' : t != null && watched >= t
    if (atEnd && season.status !== 'done') {
      patch.status = 'done'
      patch.prevStatus = season.status
      patch.finishedAt = now
    } else if (!atEnd && season.status === 'done') {
      patch.status = statusBeforeDone(season)
      patch.prevStatus = null
      patch.finishedAt = null
    } else if (!atEnd) {
      patch.finishedAt = null
    }

    Object.assign(patch, clearCompletedResume(season, watched, patch.status, now))
    // 只有真的动了进度/状态才推进度轴；单纯改总集数属于元数据
    if (watched !== season.watchedEps || patch.status !== season.status) {
      patch.progressAt = nextProgressVersion(season)
    }

    await db.seasons.update(seasonId, patch)
    await db.works.update(season.workId, { updatedAt: now })
  })
}

/** 批量修改和导入立即完成单季，沿用原入口的状态语义。 */
export async function markDone(seasonId: string): Promise<void> {
  await db.transaction('rw', db.seasons, db.works, async () => {
    const season = await db.seasons.get(seasonId)
    if (!season) return
    const now = nextProgressVersion(season)
    await db.seasons.update(seasonId, {
      ...(season.status === 'done' ? {} : { status: 'done', prevStatus: season.status }),
      ...clearCompletedResume(season, season.watchedEps, 'done', now),
      finishedAt: now, updatedAt: now, progressAt: now,
    })
    await db.works.update(season.workId, { updatedAt: now })
  })
}

/** 主屏显示哪一季：最近动过的；都没动过取 order 最小的 */
export function pickDisplaySeason(seasons: Season[]): Season | null {
  if (!seasons.length) return null
  const sorted = [...seasons].sort((a, b) => {
    const la = a.lastWatchedAt ?? 0
    const lb = b.lastWatchedAt ?? 0
    if (la !== lb) return lb - la
    return a.order - b.order
  })
  return sorted[0]
}
