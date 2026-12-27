import { db } from '@/db'
import type { SeasonRow } from '@/types'
import { removed, type ShelfRecord } from './mediaShelf'
import { categoryOf, type Category, type LocalKey, type PersonalPlan } from './r7'
import { shiftDate, type ScheduleEntry } from './updateCalendar'

// 日期字符串是北京日历日，不经过设备所在时区的午夜。
export function validPlanDay(day: string) {
  return /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && shiftDate(day, 0) === day
}

export type WeekTarget = { row: SeasonRow; record?: never } | { row?: never; record: ShelfRecord }

/** 只从父层已授权的季、版本建立投影。试用关闭或进入回收站的目标不会泄露标题、日期或计数。 */
export function weekTargets(rows: SeasonRow[], shelf: ShelfRecord[] = [], category: Category = 'all', picked?: string[]) {
  const targets = new Map<LocalKey, WeekTarget>()
  const selected = picked && new Set(picked)
  if (category === 'all' || category === 'anime') {
    for (const row of rows) {
      if (row.work.deletedAt || row.season.workId !== row.work.id || (selected && !selected.has(row.season.id))) continue
      targets.set(`season:${row.season.id}`, { row })
    }
  }
  if (!selected) {
    for (const record of shelf) {
      if (removed(record) || (category !== 'all' && categoryOf(record.kind) !== category)) continue
      targets.set(`record:${record.id}`, { record })
    }
  }
  return targets
}

/** 用 day 索引只读取可见周和相邻有计划的日期；不要把计划投影成播出事实。 */
export async function readWeekPlans(start: string, targets: ReadonlyMap<LocalKey, WeekTarget>) {
  if (!targets.size) return { start, plans: [], before: undefined, after: undefined }
  const end = shiftDate(start, 6)
  const visible = (plan: PersonalPlan) => !plan.deletedAt && targets.has(plan.target) && validPlanDay(plan.day)
  const days = () => db.personalPlans.where('day')
  const [plans, before, after] = await Promise.all([
    days().between(start, end, true, true).filter(visible).toArray(),
    days().below(start).reverse().filter(visible).first(),
    days().above(end).filter(visible).first(),
  ])
  return { start, plans, before: before?.day, after: after?.day }
}

export interface AgendaItem {
  key: string
  target?: LocalKey
  row?: SeasonRow
  record?: ShelfRecord
  entries: ScheduleEntry[]
  planned: boolean
}

// 未归属的公开排期只按同平台明确身份分组；同名候选不等于本人收藏。
function publicKey(entry: ScheduleEntry) {
  if (entry.bili) return `bili:${entry.bili.seasonId}`
  const source = entry.domestic ?? entry.notice
  if (source) return `${source.source}:${source.id}`
  if (entry.bgmId) return `bgm:${entry.bgmId}`
  return `entry:${entry.key}`
}

export function dayAgenda(day: string, entries: ScheduleEntry[], plans: PersonalPlan[],
  targets: ReadonlyMap<LocalKey, WeekTarget>, view: 'mine' | 'plans' | 'platform') {
  const items = new Map<string, AgendaItem>()
  const seen = new Set<string>()
  for (const entry of entries) {
    const eventDay = entry.bili?.date ?? entry.domestic?.date ?? entry.notice?.nextDate
    if (eventDay && eventDay !== day) continue
    const owner = entry.row && `season:${entry.row.season.id}` as const
    if (view !== 'platform' && (!owner || !targets.has(owner))) continue
    const target = entry.provisional ? undefined : owner
    const key = target ?? publicKey(entry)
    // 同一分集可能由不同批次、不同 key 返回；播出时间或状态变化仍需保留证据。
    const { bili } = entry
    const fact = bili?.episodeId
      ? JSON.stringify([key, 'bili', bili.seasonId, bili.episodeId, bili.episode, bili.time, bili.at, bili.published, bili.delayed, bili.delayReason])
      : JSON.stringify([key, publicKey(entry), entry.key])
    if (seen.has(fact)) continue
    seen.add(fact)
    const item = items.get(key) ?? { key, target, row: entry.row, planned: false, entries: [] as ScheduleEntry[] }
    item.entries.push(entry)
    items.set(key, item)
  }
  if (view !== 'platform') {
    for (const { target, day: plannedDay, deletedAt } of plans) {
      const subject = targets.get(target)
      if (deletedAt || plannedDay !== day || !subject) continue
      const item = items.get(target) ?? { ...subject, key: target, target, entries: [], planned: true }
      item.planned = true
      items.set(target, item)
    }
  }
  return [...items.values()].filter(item => view !== 'plans' || item.planned)
}

export function calendarScope(items: AgendaItem[]) {
  const ids = new Set<string>()
  const candidates = new Map<number, string>()
  let count = 0
  for (const item of items) {
    const id = item.target && item.row?.season.id
    const previousSize = candidates.size
    if (id) ids.add(id)
    for (const entry of item.entries) {
      if (entry.bgmId && !entry.provisional) candidates.set(entry.bgmId, entry.title)
    }
    if (id || candidates.size > previousSize) count++
  }
  return { count, ids: [...ids], candidates: Array.from(candidates, ([id, title]) => ({ id, title })) }
}
