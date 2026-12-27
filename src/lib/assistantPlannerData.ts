import { assistantTitle } from '@/lib/assistant'
import { epCeiling, seasonProgressType } from '@/lib/runstate'
import { primarySourceKey } from '@/lib/source'
import { beijingDate, type BiliTimeline } from '@/lib/updateCalendar'
import type { EpisodeMeta, Region, SeasonRow } from '@/types'

export const plannerKinds = { series: '剧集', movie: '电影', short: '短篇', extra: '番外' } as const
export type PlannerKind = keyof typeof plannerKinds
export const plannerPriorities = {
  recent: '最近观看', updates: '今日更新', month: '本月计划', finish: '一口气看完', latest: '跟到最新', variety: '换换口味',
} as const
export type PlannerRules = {
  priority: keyof typeof plannerPriorities
  origin: Region | null
  maxTotal: number | null
  onlyPlan: boolean
  excluded: string[]
  omitted: PlannerKind[]
  estimates: Partial<Record<PlannerKind, number>>
  bySeason: Record<string, number>
  rotation: number
}

export function defaultRules(): PlannerRules {
  return { priority: 'recent', origin: null, maxTotal: null, onlyPlan: false, excluded: [], omitted: [],
    estimates: {}, bySeason: {}, rotation: 0 }
}

export function plannerKind({ work, season }: SeasonRow): PlannerKind {
  const type = seasonProgressType(season.mediaType ?? work.type, season)
  if (type === 'movie') return 'movie'
  if (type === 'short') return 'short'
  return type === 'ova' || season.kind === 'extra' ? 'extra' : 'series'
}

// 当前部分来源仅下发集号、标题、发布日期。不要从标题、续看秒数或无单位的 duration 猜时长。
type TimedEpisode = EpisodeMeta & { durationMinutes?: number; durationSeconds?: number; durationMs?: number }
function episodeMinutes(ep: TimedEpisode) {
  const values = [ep.durationMinutes, (ep.durationSeconds ?? 0) / 60, (ep.durationMs ?? 0) / 60000]
    .filter((m): m is number => m != null && Number.isFinite(m) && m > 0 && m <= 1440).map(Math.ceil)
  return values.length && values.every(m => m === values[0]) ? values[0] : null
}

export interface PlannerCandidate {
  row: SeasonRow
  id: string
  source: string | null
  title: string
  kind: PlannerKind
  inPlan: boolean
  today: boolean
  first: number
  last: number
  durations: Map<number, number>
}

/** 只取现有已播正片；排期、复播预告和季总数均不能扩大上限。 */
export function plannerLibrary(rows: SeasonRow[], planned: ReadonlySet<string>, now: number, timeline?: BiliTimeline | null) {
  const today = beijingDate(now)
  const updated = new Set(timeline?.items.filter(e => e.date === today && !e.delayed && e.published &&
    (e.at == null || e.at <= now)).map(e => `bili:${e.seasonId}`))
  const seen = new Set<string>()
  const candidates: PlannerCandidate[] = []
  for (const row of [...rows].sort((a, b) => b.season.watchedEps - a.season.watchedEps)) {
    const { season: s, work } = row
    if (work.deletedAt || s.workId !== work.id || s.status === 'dropped') continue
    const source = primarySourceKey(s)
    const keys = [`season:${s.id}`, ...(source ? [source] : []), ...(s.sourceLinks ?? [])
      .filter(link => link.start == null && link.end == null).map(link => link.key)]
    const duplicate = keys.some(key => seen.has(key))
    keys.forEach(key => seen.add(key))
    if (duplicate || (s.status !== 'watching' && s.status !== 'wish') || s.airedEps == null) continue
    const kind = plannerKind(row)
    const first = s.watchedEps + 1
    let last = Math.min(epCeiling(s) ?? 0, kind === 'movie' ? 1 : Infinity)
    if (!Number.isSafeInteger(first) || first < 1 || !Number.isSafeInteger(last) || last < first) continue
    const durations = new Map<number, number>()
    const numbers = new Set<number>()
    let released = keys.some(key => updated.has(key))
    for (const ep of s.episodes ?? []) {
      if (!Number.isInteger(ep.no) || ep.no < first || ep.no > last) continue
      const date = ep.publishedAt && Number.isFinite(ep.publishedAt) ? beijingDate(ep.publishedAt) : ep.airDate
      if ((ep.publishedAt && ep.publishedAt > now) || (date && date > today)) {
        last = ep.no - 1
        continue
      }
      if (date === today) released = true
      numbers.add(ep.no)
      const m = episodeMinutes(ep)
      if (m != null) durations.set(ep.no, durations.has(ep.no) && durations.get(ep.no) !== m ? 0 : m)
    }
    // 原生缺号不能用总数补齐中间不存在的一集。
    if (s.epNoNative) {
      let no = first
      while (no <= last && numbers.has(no)) no++
      last = no - 1
    }
    if (last < first) continue
    for (const [no, m] of durations) if (no > last || !m) durations.delete(no)
    candidates.push({ row, id: s.id, source, title: assistantTitle(row), kind, inPlan: planned.has(s.id),
      today: released, first, last, durations })
  }
  return { candidates, today, now }
}
export type PlannerLibrary = ReturnType<typeof plannerLibrary>

export function estimateFor(c: PlannerCandidate, rules: PlannerRules) {
  return Object.hasOwn(rules.bySeason, c.id) ? rules.bySeason[c.id] : rules.estimates[c.kind]
}

export function plannerPool(library: PlannerLibrary, rules: PlannerRules) {
  const { priority, origin, excluded, omitted, maxTotal, onlyPlan } = rules
  const pool = library.candidates.filter(c => !excluded.includes(c.id) && !omitted.includes(c.kind) && (!onlyPlan || c.inPlan) &&
    (maxTotal == null || (c.row.season.totalEps != null && c.row.season.totalEps <= maxTotal)))
  function rank(c: PlannerCandidate) {
    if (priority === 'month') return +!c.inPlan
    if (priority === 'updates') return +!c.today
    if (priority === 'finish') return c.last === c.row.season.totalEps ? c.last - c.first : Infinity
    if (priority === 'latest') return c.last - c.first
    return 0
  }
  pool.sort((a, b) => (origin ? +(b.row.work.origin === origin) - +(a.row.work.origin === origin) : 0) ||
    rank(a) - rank(b) || +(b.row.season.status === 'watching') - +(a.row.season.status === 'watching') ||
    (b.row.season.lastWatchedAt ?? 0) - (a.row.season.lastWatchedAt ?? 0) || a.title.localeCompare(b.title, 'zh-CN'))
  return pool.length ? [...pool.slice(rules.rotation % pool.length), ...pool.slice(0, rules.rotation % pool.length)] : []
}
