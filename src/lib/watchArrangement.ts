import { assistantTitle } from '@/lib/assistant'
import { queryAssistantSchedule, scheduleLabel } from '@/lib/assistantSchedule'
import { beijingDate, dateInWeek, shiftDate } from '@/lib/updateCalendar'
import { calendarProgress, isWeekday } from '@/lib/weeklyCalendar'
import { SCHEDULE_NAMES } from '@/lib/domesticSchedule'
import { seasonProgressType } from '@/lib/runstate'
import type { SeasonRow } from '@/types'
import type { WatchArrangementArgs } from '../../shared/assistant-contracts.mjs'

export type ScheduleResult = Awaited<ReturnType<typeof queryAssistantSchedule>>

export function arrangementDate(args: WatchArrangementArgs, now: number) {
  const today = beijingDate(now)
  if (isWeekday(args.weekday)) {
    const date = dateInWeek(today, args.weekday)
    return date < today ? shiftDate(date, 7) : date
  }
  return args.when === 'tomorrow' ? shiftDate(today, 1) : today
}

export async function queryWatchSchedule(rows: SeasonRow[], signal: AbortSignal, now = Date.now(), date = beijingDate(now)) {
  return queryAssistantSchedule({ title: null, season: null, weekday: null, when: 'today', scope: 'mine' }, rows, signal, now, [date])
}

export function viewingCandidates(rows: SeasonRow[], schedule: ScheduleResult, planned: ReadonlySet<string>, prioritizePlan: boolean) {
  const day = schedule.entries[0]
  return rows.flatMap(row => {
    const { season, work } = row
    const inPlan = planned.has(season.id)
    if (season.status !== 'watching' && !(inPlan && season.status === 'wish')) return []
    const pending = calendarProgress(row).pending
    if (!pending) return []
    const release = day?.entries.find(entry => entry.row?.season.id === season.id && !entry.provisional &&
      (entry.local === 'confirmed' || (!entry.bili?.delayed && (entry.bili?.published || entry.domestic?.published))))
    return [{ id: season.id, row, title: assistantTitle(row), pending, inPlan,
      movie: seasonProgressType(work.type, season) === 'movie', released: !!release }]
  }).sort((a, b) => (prioritizePlan ? Number(b.inPlan) - Number(a.inPlan) : 0) || Number(b.released) - Number(a.released) ||
    (b.row.season.lastWatchedAt ?? 0) - (a.row.season.lastWatchedAt ?? 0) || a.title.localeCompare(b.title, 'zh-CN'))
}

export type ViewingCandidate = ReturnType<typeof viewingCandidates>[number]

export function allocateViewingTime(candidates: ViewingCandidate[], budget: number, minutesPerEpisode: number) {
  let remaining = Math.floor(budget / minutesPerEpisode)
  return candidates.flatMap(candidate => {
    if (candidate.movie || remaining === 0) return []
    const episodes = Math.min(candidate.pending, remaining)
    remaining -= episodes
    return [{ candidate, episodes, minutes: episodes * minutesPerEpisode }]
  })
}

export function followUpBrief(rows: SeasonRow[], schedule: ScheduleResult) {
  const day = schedule.entries[0]
  const updates = new Map<string, { title: string; evidence: string }>()
  for (const row of rows) {
    const notice = schedule.notices.get(row.season.id)
    if (row.season.status !== 'watching' || !notice) continue
    updates.set(row.season.id, { title: assistantTitle(row), evidence: [SCHEDULE_NAMES[notice.source],
      notice.note || '停更公告', notice.nextDate ? `${notice.nextDate} 计划复播` : '复播日期待公布'].join(' · ') })
  }
  for (const entry of day?.entries ?? []) {
    const row = entry.row
    if (!row || row.season.status !== 'watching' || entry.provisional || (!entry.notice && !entry.bili?.delayed) || updates.has(row.season.id)) continue
    updates.set(row.season.id, { title: assistantTitle(row), evidence: `${day.date} · ${scheduleLabel(entry, day.date, schedule.now)}` })
  }
  return [
    ...[...updates].map(([id, value]) => ({ key: `schedule:${id}`, ...value })),
    ...rows.flatMap(row => {
      const pending = calendarProgress(row).pending
      return row.season.status === 'watching' && pending != null && pending >= 3
        ? [{ key: `pending:${row.season.id}`, title: assistantTitle(row), pending, evidence: `番库已播与观看进度相差 ${pending} 集` }] : []
    }).sort((a, b) => b.pending - a.pending).slice(0, 4),
  ].slice(0, 6)
}
