import type { ProgressLog, SeasonRow, SeasonTrash } from '@/types'
import { hasProgress } from './mediaResume'
import { mediaLabels, positionLabel, removed, type Position, type ShelfRecord } from './mediaShelf'
import { categoryOf, type Category, type LocalKey, type RecordEvent } from './r7'
import { reviewRange, reviewSource, reviewWindow, shiftDay, shiftMonth, type ReviewRange } from './review'
import { SOURCE_LABEL } from './timeline'
import { dateKeyOf, parseWatchDate, watchDateOf, type WatchDate } from './watchdate'
import { activeEvents } from './workConnections'

export const ranges = { all: '全部时间', week: '近 7 天', month: '本月', previous: '上个月', year: '今年', custom: '自定义' }
export type TrailRange = keyof typeof ranges
export interface TrailFilter extends ReviewRange { range: TrailRange; category: Category; mode: 'log' | 'review' }
export const allTime = { from: '0000-01-01', to: '9999-12-31' }

export function trailRange(filter: TrailFilter, today: string): ReviewRange | null {
  const { range, from, to } = filter
  switch (range) {
    case 'all': return allTime
    case 'week': return { from: shiftDay(today, -6), to: today }
    case 'previous': return reviewRange('month', shiftMonth(today, -1))
    case 'year': case 'month': return reviewRange(range, today)
    case 'custom': return parseWatchDate(from)?.precision === 'day' && parseWatchDate(to)?.precision === 'day' && from <= to ? { from, to } : null
  }
}

export function trailSpan(date: WatchDate): ReviewRange {
  const day = dateKeyOf({ ...date, precision: 'day' })
  return date.precision === 'day' ? { from: day, to: day } : reviewRange(date.precision, day)
}

export function covers(range: ReviewRange, span: ReviewRange) {
  return range.from <= span.from && span.to <= range.to
}

export type TrailTarget = { kind: 'anime'; row: SeasonRow } | { kind: 'shelf'; row: ShelfRecord }
export type TrailRef = { kind: 'anime'; row: SeasonRow; log: ProgressLog } | { kind: 'shelf'; row: ShelfRecord; event: RecordEvent }
export type TrailUnit = Position['unit'] | '日期' | '页' | '播放位置'
export interface TrailEntry {
  id: string; target: LocalKey; category: Exclude<Category, 'all'>; title: string; edition: string
  date: WatchDate; recordedAt: number; span: ReviewRange; change: string; source: string
  ref?: TrailRef; canUndo: boolean; log?: ProgressLog; units?: TrailUnit[]; archived?: boolean
}
export interface TrailData { logs: ProgressLog[]; trash: SeasonTrash[]; deleted: SeasonRow[]; events: RecordEvent[] }

export function seasonLabel({ season }: SeasonRow) {
  return [season.label || season.entryTitle || `第 ${season.order} 季`, season.sourceYear].filter(Boolean).join(' · ')
}
export function editionLabel(row: ShelfRecord) {
  return [mediaLabels[row.kind], row.edition || '默认版', row.author, row.year].filter(Boolean).join(' · ')
}
export function recordedTime(event: RecordEvent) {
  return event.recordedAt ?? event.updatedAt
}
export function samePosition(a: Position, b: Position) {
  return a.unit === b.unit && a.number === b.number && a.part === b.part && a.done === b.done && (
    'volume' in a ? 'volume' in b && a.volume === b.volume && a.chapter === b.chapter && a.page === b.page
      : 'seconds' in b && a.date === b.date && a.seconds === b.seconds)
}
export function canUndoProgress(ref: TrailRef) {
  if (ref.kind === 'anime') {
    const { row: { season, work }, log } = ref
    // 列表、详情和日程的点按也带幂等号；它们没有助手等复合操作的附加回执。
    const standalone = !log.id.startsWith('l_cmd_') || log.id.startsWith('l_cmd_tap_')
    return !work.deletedAt && standalone && log.source !== 'import' && log.toEp > log.fromEp &&
      season.watchedEps === log.toEp && (season.progressAt ?? season.updatedAt) === log.at
  }
  const { row, event } = ref
  return !removed(row) && !event.deletedAt && !event.undoOf && recordedTime(event) === row.progressAt && samePosition(row.position, event.after)
}

const hasLocation = (p: Position) => p.done || hasProgress(p)
const categoryFor = (unit: Position['unit']) => unit === '章' ? 'novel' : unit === '话' ? 'manga' : 'screen'

function undatedImport(log: ProgressLog) {
  // 导入中的默认日精度取录入时钟。明确的月/年或后续人工修正才提供日期依据。
  return log.source === 'import' && (log.watchedAt == null ||
    ((log.datePrecision ?? 'day') === 'day' && (log.updatedAt ?? log.at) <= log.at))
}

function positionUnits(before: Position, after: Position): TrailUnit[] {
  const units: TrailUnit[] = []
  const numbered = before.number !== after.number || before.part !== after.part
  if ('page' in before && 'page' in after) {
    const chapter = numbered || before.volume !== after.volume || before.chapter !== after.chapter
    if (chapter) units.push(after.unit)
    if (after.page && (chapter || before.page !== after.page)) units.push('页')
  } else if ('seconds' in before && 'seconds' in after) {
    const dated = before.date !== after.date
    if (numbered || (after.unit === '部' && before.done !== after.done)) units.push(after.unit)
    if (after.date && dated) units.push('日期')
    if (after.seconds && (numbered || dated || before.seconds !== after.seconds)) units.push('播放位置')
  }
  return units
}

/** 先全局对消撤销，再筛发生日期。日志、事件和回收站快照都按原 ID 归属，不按标题猜。 */
export function buildTrail(rows: SeasonRow[], shelf: ShelfRecord[], data: TrailData, mediaLab: boolean) {
  const entries: TrailEntry[] = []
  let undated = 0
  const seasons = new Map([...rows, ...data.deleted].map(row => [row.season.id, row]))
  const trash = new Map(data.trash.filter(t => !seasons.has(t.id)).map(t => [t.id, t]))
  const byId = new Map(data.logs.map(l => [l.id, l]))
  for (const t of trash.values()) for (const l of t.logs) {
    if (l.seasonId === t.id && !byId.has(l.id)) byId.set(l.id, l)
  }
  for (const { log, from, to } of reviewSource([...byId.values()], [], []).records) {
    if (undatedImport(log)) { undated++; continue }
    const row = seasons.get(log.seasonId), snapshot = trash.get(log.seasonId)
    const ref: TrailRef | undefined = row && !row.work.deletedAt ? { kind: 'anime', row, log } : undefined
    entries.push({ id: `log:${log.id}`, target: `season:${log.seasonId}`, category: 'anime', log, ref,
      title: row?.work.title ?? snapshot?.title ?? '原动画已移除', edition: row ? seasonLabel(row) : '',
      date: watchDateOf(log), recordedAt: log.at, span: { from, to }, source: SOURCE_LABEL[log.source],
      change: `${log.fromEp} → ${log.toEp} 集`, canUndo: !!ref && canUndoProgress(ref), archived: !!snapshot })
  }

  const gaps: ShelfRecord[] = []
  if (mediaLab) {
    const records = new Map(shelf.map(r => [r.id, r]))
    const first = new Map<string, RecordEvent>()
    const byEvent = new Map(data.events.map(e => [e.id, e]))
    // 不能让错误的跨版本撤销引用隐藏另一版本的足迹。
    const events = data.events.filter(e => !e.undoOf || byEvent.get(e.undoOf)?.recordId === e.recordId)
    for (const event of activeEvents(events)) {
      if (samePosition(event.before, event.after) || !Number.isFinite(new Date(event.occurredAt).getTime())) continue
      const { recordId, before, after } = event
      const row = records.get(recordId), previous = first.get(recordId)
      if (!previous || recordedTime(event) < recordedTime(previous)) first.set(recordId, event)
      const date = { ts: event.occurredAt, precision: 'day' } as const
      const ref: TrailRef | undefined = row && !removed(row) && row.position.unit === after.unit ? { kind: 'shelf', row, event } : undefined
      const recordedAt = recordedTime(event)
      entries.push({ id: `event:${event.id}`, target: `record:${recordId}`, category: row ? categoryOf(row.kind) : categoryFor(after.unit),
        title: row?.title ?? '原版本已移除', edition: row ? editionLabel(row) : '', ref, date, recordedAt, span: trailSpan(date),
        source: event.id.startsWith('trail_') ? '补记' : '位置记录', change: `${positionLabel(before)} → ${positionLabel(after)}`,
        units: positionUnits(before, after), canUndo: !!ref && canUndoProgress(ref) })
    }
    for (const row of shelf) {
      const earliest = first.get(row.id)
      if (!removed(row) && hasLocation(earliest?.before ?? row.position)) gaps.push(row)
    }
  }
  // 区间起点相同时，精确到日的记录排在月、年之前，不把粗日期混进月初。
  entries.sort((a, b) => b.span.from.localeCompare(a.span.from) || a.span.to.localeCompare(b.span.to) ||
    b.date.ts - a.date.ts || b.recordedAt - a.recordedAt || b.id.localeCompare(a.id))
  return { entries, gaps, undated }
}

export function filterTrail(trail: ReturnType<typeof buildTrail>, range: ReviewRange, category: Category) {
  const matches = (key: Category) => category === 'all' || category === key
  let partial = 0
  const entries = trail.entries.filter(e => {
    if (!matches(e.category) || e.span.to < range.from || e.span.from > range.to) return false
    if (covers(range, e.span)) return true
    partial++
    return false
  })
  return { entries, partial, undated: matches('anime') ? trail.undated : 0, gaps: trail.gaps.filter(r => matches(categoryOf(r.kind))) }
}

/** 动画复用净推进口径；书架按记录的各类位置分别计次。 */
export function reviewTrail(entries: TrailEntry[]) {
  const logs: ProgressLog[] = []
  const units = new Map<TrailUnit, number>()
  const targets = new Map<LocalKey, { latest: TrailEntry; count: number }>()
  let archived = 0, coarse = 0
  for (const entry of entries) {
    if (entry.archived) { archived++; continue }
    if (entry.log) logs.push(entry.log)
    for (const unit of entry.units ?? []) units.set(unit, (units.get(unit) ?? 0) + 1)
    if (entry.date.precision !== 'day') coarse++
    const group = targets.get(entry.target)
    if (group) group.count++
    else targets.set(entry.target, { latest: entry, count: 1 })
  }
  const anime = reviewWindow(reviewSource(logs, [], []), allTime)
  return { anime, units, targets: [...targets.values()], archived, coarse, count: entries.length - archived }
}
