import type { BgmCalendarDay } from '@/lib/bgmDiscover'
import { domesticKeys, type DomesticEvent, type ScheduleNotice, type ScheduleSource } from '@/lib/domesticSchedule'
import type { SeasonRow, Weekday } from '@/types'

export interface BiliEvent {
  key: string
  seasonId: number
  episodeId: number | null
  title: string
  date: string
  time: string | null
  at: number | null
  episode: string
  delayed: boolean
  published: boolean
  delayReason: string
  cover: string | null
}

export interface BiliTimeline {
  fetchedAt: number
  dates: string[]
  items: BiliEvent[]
  stale?: boolean
}

export interface ScheduleEntry {
  key: string
  title: string
  row?: SeasonRow
  bili?: BiliEvent
  bgmId?: number
  domestic?: DomesticEvent
  notice?: ScheduleNotice
  provisional?: boolean
  undated?: boolean
  cover?: string | null
  local?: 'confirmed' | 'manual'
}

export const BILI_TIMELINE_CACHE = 'anime-log-bili-timeline'

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
export function beijingDate(at: Date | number): string {
  return dayFormat.format(at)
}

export function shiftDate(date: string, days: number): string {
  const midnight = new Date(`${date}T00:00:00Z`)
  midnight.setUTCDate(midnight.getUTCDate() + days)
  return midnight.toISOString().slice(0, 10)
}

export function weekdayOf(date: string): Weekday {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() || 7) as Weekday
}

export function dateInWeek(date: string, weekday: Weekday): string {
  return shiftDate(date, weekday - weekdayOf(date))
}

export function scheduleStatus(entry: ScheduleEntry, date: string, now: number) {
  if (entry.notice) return '计划复播'
  if (entry.bili?.delayed) return '停更或改期'
  if (entry.provisional) return '同名候选'
  const timed = entry.bili ?? entry.domestic
  if (entry.local === 'confirmed' || (timed?.published && (timed.date ?? date) <= beijingDate(now))) return '已更新'
  if (timed?.date) {
    const at = entry.bili?.at ?? (timed.time ? Date.parse(`${timed.date}T${timed.time}:00+08:00`) : null)
    const passed = at !== null && at <= now
    return passed ? '待平台确认' : '计划更新'
  }
  return entry.local === 'manual' ? '手动排期' : '周期参考'
}

export function resumeEntries(date: string, notices: readonly ScheduleNotice[], entries: ScheduleEntry[], owners: ReadonlyMap<string, SeasonRow | null>, source: ScheduleSource): ScheduleEntry[] {
  return notices.flatMap((notice) => {
    if (date !== notice.nextDate || (source !== 'all' && notice.source !== source)) return []
    const existing = entries.find((entry) => entry.domestic?.source === notice.source && entry.domestic.id === notice.id && entry.domestic.date === date)
    if (existing) return []
    return [{ key: `${notice.source}:${notice.id}:resume:${date}`, title: notice.title,
      row: owners.get(`${notice.source}:${notice.id}`) ?? undefined, notice }]
  })
}

function validTimeline(value: unknown): value is BiliTimeline {
  if (!value || typeof value !== 'object') return false
  const timeline = value as BiliTimeline
  return Number.isFinite(timeline.fetchedAt) && Array.isArray(timeline.dates) && timeline.dates.length > 0 &&
    Array.isArray(timeline.items) && timeline.items.every((item) => typeof item?.key === 'string' && typeof item.date === 'string')
}

export function readBiliTimeline(): BiliTimeline | null {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(BILI_TIMELINE_CACHE) ?? 'null')
    return validTimeline(data) ? data : null
  } catch { return null }
}

export class BiliTimelineUnavailable extends Error {}

export async function fetchBiliTimeline(signal: AbortSignal): Promise<BiliTimeline> {
  const response = await fetch('/api/bili/timeline', { signal })
  if (response.status === 404) throw new BiliTimelineUnavailable('当前番账服务还没有 B 站排期接口')
  if (response.status === 403) throw new BiliTimelineUnavailable('当前访问入口无法读取 B 站排期')
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.ok || !validTimeline(data)) throw new Error('暂时读不到 B 站国创排期')
  return data
}

export function scheduleOwners(rows: SeasonRow[]) {
  const owners = new Map<string, SeasonRow | null>()
  for (const row of rows) {
    for (const key of domesticKeys(row)) owners.set(key, owners.has(key) ? null : row)
  }
  return owners
}

export function daySchedule(date: string, weekday: Weekday, timeline: BiliTimeline | null, days: BgmCalendarDay[], owners: ReadonlyMap<string, SeasonRow | null>, source: ScheduleSource, domestic: readonly DomesticEvent[] = [], possibleYouku: ReadonlyMap<string, SeasonRow> = new Map()): ScheduleEntry[] {
  const bili = source === 'all' || source === 'bili' ? (timeline?.items ?? []).filter((item) => item.date === date) : []
  const timed: ScheduleEntry[] = bili.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.key.localeCompare(b.key)).map((item) => ({
    key: `bili:${item.key}`, title: item.title, row: owners.get(`bili:${item.seasonId}`) ?? undefined, bili: item, cover: item.cover,
  }))
  for (const item of domestic) {
    if ((source !== 'all' && source !== item.source) || (item.date ? item.date !== date : item.weekday !== weekday)) continue
    const owner = owners.get(`${item.source}:${item.id}`)
    const possible = owner === undefined && item.source === 'youku' ? possibleYouku.get(item.id) : undefined
    timed.push({ key: item.key, title: item.title, row: owner ?? possible, provisional: Boolean(possible), domestic: item, cover: item.cover })
  }
  if (source !== 'all' && source !== 'bgm') return timed
  const seen = new Set<number>()
  const extra: ScheduleEntry[] = []
  for (const item of days.filter((group) => group.id === weekday).flatMap((group) => group.items)) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const row = owners.get(`bgm:${item.id}`) ?? undefined
    const linked = row && timed.filter((entry) => entry.row?.season.id === row.season.id && !entry.provisional)
    if (linked?.length) {
      for (const entry of linked) {
        entry.bgmId ??= item.id
        entry.cover ??= item.cover
      }
    } else extra.push({ key: `bgm:${item.id}`, title: item.title, row, bgmId: item.id, cover: item.cover })
  }
  return [...timed, ...extra]
}

export function personalDaySchedule(
  platform: ScheduleEntry[], rows: SeasonRow[], weekday: Weekday, confirmed: ReadonlySet<string>, name: (row: SeasonRow) => string,
): ScheduleEntry[] {
  const entries = platform.filter(({ row, bili, domestic, notice }) => row &&
    (bili || domestic?.date || notice || row.season.airingWeekday == null || row.season.airingWeekday === weekday || confirmed.has(row.season.id)))
  const present = new Set(entries.map(entry => entry.row?.season.id))
  const listed = entries.map(entry => confirmed.has(entry.row!.season.id) && !entry.bili && !entry.domestic && !entry.notice
    ? { ...entry, local: 'confirmed' as const } : entry)
  for (const row of rows) {
    if (present.has(row.season.id)) continue
    const local = confirmed.has(row.season.id) ? 'confirmed' : row.season.airingWeekday === weekday ? 'manual' : null
    if (local) listed.push({ key: `local:${row.season.id}`, title: name(row), row, local })
  }
  return listed
}
