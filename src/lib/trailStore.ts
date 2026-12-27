import { db, uid } from '@/db'
import type { ProgressLog, SeasonRow } from '@/types'
import { checkedJournal } from '../../shared/journal.mjs'
import { hasProgress } from './mediaResume'
import { checkedPosition, removed, type Position, type ShelfRecord } from './mediaShelf'
import { changeRecord } from './mediaStore'
import { applyProgress, setLogWatchDate, undoLog } from './progress'
import type { RecordEvent } from './r7'
import { canUndoProgress, recordedTime, samePosition, type TrailData, type TrailRef, type TrailTarget } from './trail'
import { dateKeyOf, parseWatchDate, todayText, watchDateOf, type WatchDate } from './watchdate'

export function readTrailData(mediaLab: boolean): Promise<TrailData> {
  return db.transaction('r', [db.logs, db.seasonTrash, db.works, db.seasons, ...(mediaLab ? [db.recordEvents] : [])], async () => {
    const [logs, trash, works, events] = await Promise.all([db.logs.toArray(), db.seasonTrash.toArray(),
      db.works.where('deletedAt').above(0).toArray(), mediaLab ? db.recordEvents.toArray() : []])
    const byId = new Map(works.map(work => [work.id, work]))
    const seasons = works.length ? await db.seasons.where('workId').anyOf([...byId.keys()]).toArray() : []
    const deleted = seasons.map(season => ({ work: byId.get(season.workId)!, season, multi: true }))
    return { logs, trash, deleted, events }
  })
}

function conflict(): never { throw new Error('原记录或进度已变化，请返回足迹重新核对。未覆盖后续进度。') }
const version = ({ season }: SeasonRow) => season.progressAt ?? season.updatedAt
async function checkSeason(base: SeasonRow): Promise<SeasonRow> {
  const season = await db.seasons.get(base.season.id)
  const work = season && await db.works.get(season.workId)
  if (!work || work.deletedAt || !season || season.workId !== base.work.id || season.label !== base.season.label ||
      season.watchedEps !== base.season.watchedEps || (season.progressAt ?? season.updatedAt) !== version(base)) conflict()
  return { ...base, season, work }
}
async function checkLog(base: ProgressLog) {
  const log = await db.logs.get(base.id)
  if (!log || log.seasonId !== base.seasonId || log.at !== base.at || log.updatedAt !== base.updatedAt || log.source !== base.source ||
    log.fromEp !== base.fromEp || log.toEp !== base.toEp || log.watchedAt !== base.watchedAt || log.datePrecision !== base.datePrecision ||
    ['fix', 'reset', 'undo'].includes(log.source)) conflict()
  return log
}
async function checkEvent(base: ShelfRecord, expected: RecordEvent) {
  const row = await db.mediaShelf.get(base.id)
  if (!row || removed(row) || row.restoredAt !== base.restoredAt || row.kind !== base.kind || row.edition !== base.edition ||
    row.sourceRef !== base.sourceRef || row.progressAt !== base.progressAt || !samePosition(row.position, base.position)) conflict()
  const events = await db.recordEvents.where('recordId').equals(row.id).toArray()
  const event = events.find(e => e.id === expected.id)
  if (!event || event.deletedAt || event.undoOf || expected.recordId !== row.id || event.updatedAt !== expected.updatedAt ||
    event.occurredAt !== expected.occurredAt || recordedTime(event) !== recordedTime(expected) || !samePosition(event.before, expected.before) ||
    !samePosition(event.after, expected.after) || events.some(e => e.undoOf === event.id && !e.deletedAt)) conflict()
  return { event, row }
}

export function trailDate(value: string, anime: boolean, now = Date.now()): WatchDate {
  const date = parseWatchDate(value)
  if (!date || (!anime && date.precision !== 'day')) throw new Error('请选择有效的发生日期。')
  if (dateKeyOf(date) > todayText(new Date(now))) throw new Error('发生日期不能晚于今天。')
  if (!anime) {
    if (date.ts <= 0) throw new Error('书架只支持 1970 年以后的日期。')
    // 日期输入以本地中午为锚；今天上午不能产生未来的书架事件。
    return { ...date, ts: Math.min(now, date.ts) }
  }
  return date
}

export type TrailChange = { ref: TrailRef; date: WatchDate; previous?: WatchDate }

/** 单笔补记与原生批量补记走同一进度入口。遇到上限截断，事务整体回滚而非悄悄少记。 */
export async function backfillTrail(target: TrailTarget, value: string, progress: Position | number): Promise<TrailChange> {
  const date = trailDate(value, target.kind === 'anime')
  if (target.kind === 'anime') {
    if (typeof progress !== 'number' || !Number.isSafeInteger(progress) || progress <= target.row.season.watchedEps) {
      throw new Error('请填写大于当前进度的整数集数。')
    }
    return db.transaction('rw', db.seasons, db.works, db.logs, async () => {
      const current = await checkSeason(target.row)
      const result = await applyProgress({ seasonId: current.season.id, source: 'backfill', expectedVersion: version(current),
        watchedAt: date.ts, datePrecision: date.precision, toEp: progress })
      if (!result || result.to !== progress) throw new Error('超出已播或总集数，请核对。')
      const log = await db.logs.get(result.logId), season = await db.seasons.get(current.season.id)
      if (!log || !season) conflict()
      return { ref: { kind: 'anime', row: { ...current, season }, log }, date }
    })
  }
  if (typeof progress === 'number') throw new Error('请填写这一版本的位置。')
  const position = checkedPosition(target.row.kind, progress)
  if (!position.done && !hasProgress(position)) throw new Error('请填写实际看到或读到的位置。')
  if (samePosition(position, target.row.position)) throw new Error('位置没有变化。已有记录可直接改日期。')
  return db.transaction('rw', db.mediaShelf, db.recordEvents, async () => {
    const commandId = uid('trail_')
    const row = await changeRecord(target.row, { action: 'progress', position, occurredAt: date.ts, commandId })
    const event = await db.recordEvents.get(commandId)
    if (!event || event.recordId !== row.id) conflict()
    return { ref: { kind: 'shelf', row, event }, date }
  })
}

/** 修改日期不追加进度；回执保存原精度和时间。撤销日期时同样检查目标、进度和事件版本。 */
async function setDate(ref: TrailRef, date: WatchDate): Promise<TrailChange> {
  if (ref.kind === 'anime') {
    return db.transaction('rw', db.logs, db.seasons, db.works, async () => {
      const current = await checkSeason(ref.row), log = await checkLog(ref.log)
      if (current.season.id !== log.seasonId) conflict()
      const previous = watchDateOf(log)
      await setLogWatchDate(log.id, date.ts, date.precision)
      const next = await db.logs.get(log.id), season = await db.seasons.get(log.seasonId)
      if (!next || !season) conflict()
      // 原入口用墙钟写入；同毫秒连续修正或设备时钟落后时仍保持同步版本单调。
      const at = Math.max(next.updatedAt ?? 0, (log.updatedAt ?? log.at) + 1, version(current) + 1)
      if (at !== next.updatedAt) {
        await db.logs.update(next.id, { updatedAt: at })
        await db.seasons.update(season.id, { progressAt: at })
        next.updatedAt = at
        season.progressAt = at
      }
      return { ref: { kind: 'anime', row: { ...current, season }, log: next }, previous, date }
    })
  }
  return db.transaction('rw', db.recordEvents, db.mediaShelf, async () => {
    const { event, row } = await checkEvent(ref.row, ref.event)
    // 修订只推进同步版本。旧事件首次修订时保留原录入时间，进度撤销仍能核对到原事件。
    const next: RecordEvent = { ...event, occurredAt: date.ts, recordedAt: recordedTime(event), updatedAt: Math.max(Date.now(), event.updatedAt + 1) }
    checkedJournal({ relations: [], recordStates: [], personalPlans: [], recordEvents: [next] })
    await db.recordEvents.put(next)
    return { ref: { kind: 'shelf', row, event: next }, previous: { ts: event.occurredAt, precision: 'day' }, date }
  })
}

export async function correctTrailDate(ref: TrailRef, value: string) {
  const date = trailDate(value, ref.kind === 'anime')
  const previous: WatchDate = ref.kind === 'anime' ? watchDateOf(ref.log) : { ts: ref.event.occurredAt, precision: 'day' }
  if (dateKeyOf(previous) === dateKeyOf(date)) throw new Error('发生日期没有变化。')
  return setDate(ref, date)
}

export async function undoTrailProgress(ref: TrailRef) {
  if (!canUndoProgress(ref)) conflict()
  if (ref.kind === 'anime') {
    await db.transaction('rw', db.seasons, db.works, db.logs, db.graves, async () => {
      const current = await checkSeason(ref.row), log = await checkLog(ref.log)
      if (current.season.id !== log.seasonId || !await undoLog(log.id)) conflict()
    })
  } else {
    await db.transaction('rw', db.mediaShelf, db.recordEvents, async () => {
      const { row, event } = await checkEvent(ref.row, ref.event)
      await changeRecord(row, { action: 'progress', position: event.before, undo: true })
    })
  }
}

export async function undoTrailChange(change: TrailChange) {
  if (change.previous) await setDate(change.ref, change.previous)
  else await undoTrailProgress(change.ref)
}
