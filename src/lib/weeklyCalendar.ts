import type { BgmCalendarDay } from '@/lib/bgmDiscover'
import { beijingDate } from '@/lib/updateCalendar'
import { epCeiling, seasonProgressType } from '@/lib/runstate'
import { primarySourceKey } from '@/lib/source'
import type { Season, SeasonRow, Weekday } from '@/types'

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
export const WEEKDAY_NAMES = ['一', '二', '三', '四', '五', '六', '日'] as const

export function isWeekday(value: unknown): value is Weekday {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7
}

export function calendarIndex(days: BgmCalendarDay[]) {
  const index = new Map<string, Weekday | null>()
  for (const { id, items } of days) {
    if (!isWeekday(id)) continue
    for (const item of items) {
      const key = `bgm:${item.id}`
      index.set(key, index.has(key) && index.get(key) !== id ? null : id)
    }
  }
  return index
}

export function automaticWeekday(season: Season, index: ReadonlyMap<string, Weekday | null>): Weekday | null {
  const keys = (season.sourceLinks ?? [])
    .filter((link) => link.start === undefined && link.end === undefined)
    .map((link) => link.key)
  const primary = primarySourceKey(season)
  if (primary) keys.unshift(primary)

  let day: Weekday | null = null
  for (const key of keys) {
    const candidate = index.get(key)
    if (candidate === undefined) continue
    if (candidate === null || (day !== null && day !== candidate)) return null
    day = candidate
  }
  return day
}

export function hasReleaseToday(season: Season, date: Date, now = Date.now()): boolean {
  const ymd = beijingDate(date)
  const start = new Date(`${ymd}T00:00:00+08:00`).getTime()
  const end = start + 86_400_000
  const aired = season.airedEps ?? 0
  return aired > 0 && (season.episodes ?? []).some((episode, index) =>
    index < aired && (typeof episode.publishedAt === 'number'
      ? episode.publishedAt >= start && episode.publishedAt < end && episode.publishedAt <= now
      : episode.airDate === ymd))
}

export function calendarProgress({ season, work }: SeasonRow) {
  const movie = seasonProgressType(work.type, season) === 'movie'
  const limit = movie ? 1 : epCeiling(season)
  const aired = season.airedEps == null ? null : Math.min(season.airedEps, limit ?? season.airedEps)
  return {
    aired,
    pending: aired === null ? null : Math.max(0, aired - season.watchedEps),
    canAdvance: limit === null || season.watchedEps < limit,
  }
}

/** 公开排期只能说明有该条更新。待看始终按该季自己的已播和已看计算。 */
export function calendarPosition(row: SeasonRow) {
  if (seasonProgressType(row.work.type, row.season) === 'movie') {
    return row.season.watchedEps || row.season.status === 'done' ? '正片已看完' : '正片未看'
  }
  const { aired, pending } = calendarProgress(row)
  const watched = `已看 ${row.season.watchedEps} 集`
  return aired == null ? `${watched} · 已播待核实` : `${watched} · 已播 ${aired} 集 · 待看 ${pending} 集`
}
