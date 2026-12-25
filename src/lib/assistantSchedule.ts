import type { ScheduleArgs } from '../../shared/assistant-contracts.mjs'
import { assistantMatches } from '@/lib/assistant'
import { readCalendarCache, writeCalendarCache } from '@/lib/bgmCache'
import { fetchBgmCalendarSnapshot } from '@/lib/bgmDiscover'
import { DOMESTIC_SOURCES, fetchDomesticSnapshot, readDomesticSnapshot, resolveScheduleIdentities, SCHEDULE_NAMES } from '@/lib/domesticSchedule'
import { writePref } from '@/lib/prefs'
import { beijingDate, BILI_TIMELINE_CACHE, dateInWeek, fetchBiliTimeline, readBiliTimeline, scheduleStatus, type ScheduleEntry } from '@/lib/updateCalendar'
import { isWeekday, WEEKDAYS } from '@/lib/weeklyCalendar'
import type { SeasonRow } from '@/types'

import { createScheduleView, domesticCoverage } from '@/lib/scheduleView'

export function datesForSchedule(intent: ScheduleArgs, now = Date.now()): string[] {
  const today = beijingDate(now)
  if (intent.when === 'week') return WEEKDAYS.map(day => dateInWeek(today, day))
  if (intent.when === 'tomorrow') return [beijingDate(now + 86_400_000)]
  if (isWeekday(intent.weekday)) return [dateInWeek(today, intent.weekday)]
  return [today]
}

async function fromSource<T>(fresh: () => Promise<T>, cached: () => T | null | Promise<T | null>) {
  try { return { data: await fresh(), stale: false } }
  catch { return { data: await cached(), stale: true } }
}

export async function queryAssistantSchedule(intent: ScheduleArgs, rows: SeasonRow[], signal: AbortSignal, now = Date.now(), dates = datesForSchedule(intent, now), resolveMissing = true) {
  const cached = await readCalendarCache().catch(() => null)
  const providerSignal = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  const [bili, bgm, , ...others] = await Promise.all([
    fromSource(async () => {
      const data = await fetchBiliTimeline(providerSignal)
      writePref(BILI_TIMELINE_CACHE, JSON.stringify(data))
      return data
    }, readBiliTimeline),
    fromSource(async () => {
      if (cached?.fresh) return { days: cached.days, fetchedAt: cached.sourceFetchedAt }
      const data = await fetchBgmCalendarSnapshot(providerSignal)
      if (data.days.length) void writeCalendarCache(data.days, data.fetchedAt).catch(() => {})
      return data
    }, () => cached && ({ days: cached.days, fetchedAt: cached.sourceFetchedAt })),
    resolveMissing ? resolveScheduleIdentities(rows, providerSignal) : Promise.resolve(),
    ...DOMESTIC_SOURCES.map(source => fromSource(() => fetchDomesticSnapshot(source, providerSignal), () => readDomesticSnapshot(source))),
  ] as const)
  signal.throwIfAborted()
  const today = beijingDate(now)
  const selected = intent.title ? new Set(assistantMatches(rows, intent.title, intent.season).map(row => row.season.id)) : null
  const { entriesFor, notices } = createScheduleView({ rows, now, timeline: bili.data, days: bgm.data?.days ?? [],
    domesticEvents: others.flatMap(source => source.data?.items ?? []),
    announcements: others.flatMap(source => source.data?.notices ?? []) })
  const entries = dates.map(date => {
    const list = entriesFor(date, 'all', intent.scope !== 'platform')
    return { date, entries: !selected ? list : list.filter(entry => entry.row ? selected.has(entry.row.season.id) : intent.scope === 'platform' && entry.title.includes(intent.title!)) }
  })
  return {
    now,
    entries,
    notices,
    sources: [
      { name: 'B 站国创', available: !!bili.data, stale: bili.stale || !!bili.data?.stale, fetchedAt: bili.data?.fetchedAt ?? null, partial: !!bili.data && dates.some(date => !bili.data!.dates.includes(date)) },
      { name: 'Bangumi', available: !!bgm.data, stale: bgm.stale, fetchedAt: bgm.data?.fetchedAt ?? null, partial: dates.some(date => dateInWeek(date, 1) !== dateInWeek(today, 1)), reference: true },
      ...others.map((source, index) => ({ name: SCHEDULE_NAMES[DOMESTIC_SOURCES[index]], available: !!source.data,
        stale: source.stale || !!source.data?.stale, fetchedAt: source.data?.fetchedAt ?? null, partial: !!source.data && (source.data.partial || dates.some(date => domesticCoverage(source.data!, date, today) === 'unannounced')) })),
    ],
  }
}

export function scheduleLabel(entry: ScheduleEntry, date: string, now: number) {
  const timed = entry.bili ?? entry.domestic
  const source = entry.bili ? 'B 站国创' : entry.domestic ? SCHEDULE_NAMES[entry.domestic.source]
    : entry.notice ? SCHEDULE_NAMES[entry.notice.source] : entry.bgmId ? 'Bangumi' : null
  return [timed?.time, timed?.episode, scheduleStatus(entry, date, now), source,
    entry.provisional ? '季度待核对' : null].filter(Boolean).join(' · ')
}
