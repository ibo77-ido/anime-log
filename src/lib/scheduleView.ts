import { displayLabel } from '@/lib/series'
import type { BgmCalendarDay } from '@/lib/bgmDiscover'
import { possibleYoukuOwners, type DomesticEvent, type DomesticSnapshot, type ScheduleNotice, type ScheduleSource } from '@/lib/domesticSchedule'
import { beijingDate, dateInWeek, daySchedule, personalDaySchedule, resumeEntries, scheduleOwners, weekdayOf, type BiliTimeline } from '@/lib/updateCalendar'
import { hasReleaseToday } from '@/lib/weeklyCalendar'
import type { SeasonRow } from '@/types'

export function scheduleRowName({ work, season, multi }: SeasonRow) {
  const label = displayLabel(season)
  return (multi || season.kind === 'extra' || season.order > 1) && label !== work.title ? `${work.title} · ${label}` : work.title
}

export function domesticCoverage(data: DomesticSnapshot, date: string, today: string) {
  if (data.dates?.includes(date) || data.notices?.some(notice => notice.nextDate === date)) return 'dated'
  if (dateInWeek(date, 1) === dateInWeek(today, 1) && data.weekdays?.includes(weekdayOf(date))) return 'reference'
  return 'unannounced'
}

export function createScheduleView({ rows, now, timeline, days, owners = scheduleOwners(rows), domesticEvents,
  announcements }: {
  rows: SeasonRow[]
  now: number
  timeline: BiliTimeline | null
  days: BgmCalendarDay[]
  owners?: ReturnType<typeof scheduleOwners>
  domesticEvents: DomesticEvent[]
  announcements: ScheduleNotice[]
}) {
  const today = beijingDate(now)
  const thisWeek = dateInWeek(today, 1)
  const calendarDate = new Date(`${today}T12:00:00Z`)
  const confirmed = new Set(rows.filter(({ season }) => hasReleaseToday(season, calendarDate, now)).map(({ season }) => season.id))
  for (const item of timeline?.items ?? []) {
    const row = owners.get(`bili:${item.seasonId}`)
    if (row && item.date === today && item.published && !item.delayed) confirmed.add(row.season.id)
  }
  for (const item of domesticEvents) {
    const row = owners.get(`${item.source}:${item.id}`)
    if (row && item.date === today && item.published) confirmed.add(row.season.id)
  }
  const notices = new Map(announcements.flatMap(item => {
    const row = owners.get(`${item.source}:${item.id}`)
    return row && (!item.nextDate || item.nextDate >= today) ? [[row.season.id, item] as const] : []
  }))
  const pausedOn = (id: string, date: string) => {
    const notice = notices.get(id)
    return !!notice && date >= today && (!notice.nextDate || date < notice.nextDate)
  }
  const possibleYouku = possibleYoukuOwners(rows, domesticEvents)
  const datedEvents = domesticEvents.filter(event => event.date)

  function entriesFor(date: string, filter: ScheduleSource, personal: boolean) {
    const weekday = weekdayOf(date)
    const useReferences = dateInWeek(date, 1) === thisWeek
    const platform = daySchedule(date, weekday, timeline, useReferences ? days : [], owners, filter,
      useReferences ? domesticEvents : datedEvents, personal ? possibleYouku : undefined)
    const entries = platform.filter(entry => {
      if (date < today) return true
      const item = entry.domestic
      if (item?.date && !item.published && announcements.some(notice => notice.source === item.source && notice.id === item.id && (!notice.nextDate || date < notice.nextDate))) return false
      return !entry.row || !pausedOn(entry.row.season.id, date) || !!(entry.bili || item?.date)
    })
    entries.push(...resumeEntries(date, announcements, entries, owners, filter))
    if (!personal) return entries
    const manualRows = useReferences ? rows.filter(row => !pausedOn(row.season.id, date)) : []
    return personalDaySchedule(entries, manualRows, weekday, date === today ? confirmed : new Set(), scheduleRowName)
  }

  return { confirmed, notices, entriesFor }
}
