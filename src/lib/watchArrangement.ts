import { assistantTitle } from '@/lib/assistant'
import { queryAssistantSchedule } from '@/lib/assistantSchedule'
import { beijingDate, dateInWeek, shiftDate } from '@/lib/updateCalendar'
import { calendarProgress, isWeekday } from '@/lib/weeklyCalendar'
import { broadcastEvents, eventEvidence } from '@/lib/assistantBriefingEvents'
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
  const watching = new Map(rows.filter(row => row.season.status === 'watching').map(row => [row.season.id, row]))
  return broadcastEvents(rows, schedule).flatMap(event => {
    const row = watching.get(event.target)
    if (!row || (event.kind !== 'change' && event.kind !== 'pause')) return []
    return [{ key: `schedule:${event.target}:${event.kind}:${event.version}`, title: assistantTitle(row),
      evidence: eventEvidence(event), date: event.date }]
  }).slice(0, 6)
}
