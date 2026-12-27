import type { ProgressLog, SeasonRow } from '@/types'
import { db } from '@/db'
import { bgmCache } from '@/lib/bgmCache'
import { fingerprint } from '@/lib/assistantReferences'
import { genres, sourceLabels, valueLabel, yearOf, type Dimension, type InsightQuery, type Period, type Rule } from '@/lib/assistantInsightsFilters'
import { readMonthPlan } from '@/lib/monthPlan'
import { readList } from '@/lib/prefs'
import { fullyAired, movieProgress, percentOf, seasonProgressType } from '@/lib/runstate'
import { seasonNoOf } from '@/lib/series'
import { primarySourceKey, slotOf } from '@/lib/source'
import { netEpisodes, withoutUndo } from '@/lib/stats'
import { watchDateOf } from '@/lib/watchdate'
import { bangumiOwners, readDrawPool } from '@/lib/watchPlanner'
import { calendarProgress } from '@/lib/weeklyCalendar'

export function mediaOf({ work, season }: SeasonRow) { return seasonProgressType(season.mediaType ?? work.type, season) }
export function airingOf(row: SeasonRow) {
  const { airedEps, totalEps } = row.season
  if (airedEps == null) return null
  if (!airedEps) return 'upcoming'
  if (totalEps && fullyAired(row.season)) return 'finished'
  return 'airing'
}

export function sourcesOf(row: SeasonRow) {
  const slots = new Set<string>()
  if (primarySourceKey(row.season)) slots.add(slotOf(row.season))
  for (const link of row.season.sourceLinks ?? []) {
    if (link.start == null && link.end == null) {
      const key = link.key.split(':')[0]
      if (Object.hasOwn(sourceLabels, key)) slots.add(key)
    }
  }
  return [...slots]
}

export function progressOf(row: SeasonRow) {
  const s = row.season, type = mediaOf(row)
  const total = type === 'movie' ? 1 : s.totalEps && s.totalEps > 0 ? s.totalEps : null
  const watched = type === 'movie' ? movieProgress(s, s.watchedEps) : s.watchedEps
  const { aired, pending } = calendarProgress(type === row.work.type && watched === s.watchedEps ? row :
    { ...row, work: { ...row.work, type }, season: { ...s, watchedEps: watched } })
  return { total, watched, aired, pending, percent: percentOf(s, type, watched) }
}

function prerequisites(rows: SeasonRow[]) {
  const done = new Map<string, Set<number>>()
  for (const { season: s } of rows) {
    if (s.kind === 'extra') continue
    const no = seasonNoOf(s)
    if (no && s.status === 'done') {
      const set = done.get(s.workId) ?? new Set<number>()
      set.add(no)
      done.set(s.workId, set)
    }
  }
  return ({ season: s }: SeasonRow) => {
    if (s.kind === 'extra') return null
    const no = seasonNoOf(s)
    if (!no || no < 1) return null
    const seen = done.get(s.workId)
    if (no - 1 > (seen?.size ?? 0)) return 'no'
    for (let i = 1; i < no; i++) if (!seen?.has(i)) return 'no'
    return 'yes'
  }
}

// 月/年精度的旧记录只有整个时间段落入请求时才算命中，不能假定是 1 日。
function dateMatch(log: ProgressLog, { start, end }: Period) {
  const { ts, precision } = watchDateOf(log)
  if (precision === 'day') return ts >= start && ts < end
  const date = new Date(ts), year = date.getFullYear(), m = date.getMonth()
  const a = +new Date(year, precision === 'year' ? 0 : m), b = precision === 'year' ? +new Date(year + 1, 0) : +new Date(year, m + 1)
  return a >= start && b <= end ? true : b <= start || a >= end ? false : null
}

async function readHistory(index: Map<string, SeasonRow>, period?: Period) {
  const positive = new Map<string, number>(), uncertain = new Set<string>(), recorded = new Set<string>()
  if (!period) return { positive, uncertain, recorded }
  let logs: ProgressLog[]
  try { logs = await db.logs.where('seasonId').anyOf([...index.keys()]).toArray() }
  catch { return { positive, uncertain, recorded, missing: true } }
  const eligible: ProgressLog[] = []
  // 撤销消解后也不是无日志的季，不能回退到 lastWatchedAt 重新命中。
  for (const log of logs) if (log.source === 'undo') recorded.add(log.seasonId)
  for (const log of withoutUndo(logs)) {
    if (log.source === 'fix' || log.source === 'reset') continue
    recorded.add(log.seasonId)
    const match = dateMatch(log, period)
    if (match === null) uncertain.add(log.seasonId)
    else if (match) eligible.push(log)
  }
  const { perSeason } = netEpisodes(eligible, period.start, period.end)
  return { positive: perSeason, uncertain, recorded }
}

async function localTags(owners: ReturnType<typeof bangumiOwners>, need: boolean) {
  const tags = new Map<string, string[]>()
  const ids = [...owners].filter(([, row]) => row).map(([key]) => Number(key.slice(4))).filter(id => Number.isSafeInteger(id) && id > 0)
  if (!need || !ids.length) return tags
  try {
    // 仅按唯一、整季身份读取现有缓存；卡片简介、分集标题不进入结果或引用。
    for (const record of await bgmCache.subjects.bulkGet(ids)) {
      if (!record || record.id !== record.subject.id) continue
      const id = owners.get(`bgm:${record.id}`)?.season.id
      if (!id) continue
      const safe = record.subject.tags.filter(tag => genres.includes(tag))
      if (safe.length) tags.set(id, [...new Set([...(tags.get(id) ?? []), ...safe])])
    }
  } catch { /* 缓存不可读不是没有标签。 */ }
  return tags
}

export interface Facts {
  row: SeasonRow
  id: string
  status: SeasonRow['season']['status']
  type: SeasonRow['work']['type']
  origin: NonNullable<SeasonRow['work']['origin']> | null
  source: string[]
  run: string | null
  kind: string
  year: number | null
  tags: string[]
  series: string
  plan: string | null
  pool: string
  before: string | null
  total: number | null
  watched: number
  aired: number | null
  pending: number | null
  percent: number | null
  last: number | null
  created: number
  title: string
  minutes: number | null
  order: number
  inPeriod?: boolean | null
  net?: number
  blocked: boolean
  drawn: boolean
}

export async function collectFacts(index: Map<string, SeasonRow>, query: InsightQuery, advice: boolean) {
  const rows = [...index.values()]
  const prerequisite = prerequisites(rows)
  const useTags = advice || query.rules.some(r => r.by === 'tags') || query.group === 'tags' || query.sort?.by === 'tags'
  const owners = bangumiOwners(rows)
  const [tags, history, plan] = await Promise.all([localTags(owners, useTags), readHistory(index, query.period),
    query.month ? readMonthPlan(query.month).then(entries => new Set(entries.map(e => e.seasonId))).catch(() => null) : null])
  const usePool = query.rules.some(rule => rule.by === 'pool')
  const pool = usePool ? readDrawPool() : undefined
  const selected = new Set(pool?.selected), drawn = new Set(pool?.drawn)
  const blocked = new Set(advice ? readList('anime-log-watch-blocked') : [])
  for (const [key, owner] of owners) {
    if (!owner) continue
    for (const set of [selected, drawn, blocked]) if (set.has(key)) set.add(`season:${owner.season.id}`)
  }
  const facts = new Map<string, Facts>()
  for (const [order, row] of rows.entries()) {
    const { season: s, work: w } = row, id = s.id, key = `season:${id}`
    const progress = progressOf(row)
    const { total, watched } = progress
    const estimate = query.estimate && mediaOf(row) !== 'movie' ? query.estimate : null
    const minutes = !estimate ? null : !query.finish ? estimate : total == null ? null : Math.max(0, total - watched) * estimate
    const fact: Facts = { id, order, row, status: s.status, type: mediaOf(row), origin: w.origin ?? null, source: sourcesOf(row),
      run: airingOf(row), kind: s.kind ?? 'main', year: yearOf(row), tags: tags.get(id) ?? [], series: w.id,
      plan: !plan ? null : plan.has(id) ? 'yes' : 'no', pool: selected.has(key) ? 'yes' : 'no', before: prerequisite(row),
      ...progress, last: s.lastWatchedAt, created: w.createdAt, title: w.title, minutes, blocked: blocked.has(key), drawn: drawn.has(key) }
    if (query.period) {
      const { start, end, negative } = query.period
      const hasLast = fact.last != null && fact.last >= start && fact.last < end
      const fallback = !history.recorded.has(id) && fact.last != null
      fact.net = history.positive.get(id)
      fact.inPeriod = history.uncertain.has(id) || history.missing && !fallback ? null :
        fallback ? (hasLast || fact.last! < start ? hasLast !== negative : null) :
          negative && !history.recorded.has(id) ? null : history.positive.has(id) !== negative
    }
    facts.set(id, fact)
  }
  const evidence = fingerprint([query.month && [query.month, plan && [...plan].sort()], query.period &&
    [...facts.values()].map(f => [f.id, f.inPeriod, f.net]).sort(), pool && [pool.selected, pool.drawn], useTags && [...tags].sort()])
  return { facts, evidence, missingPlan: !!query.month && !plan, missingLogs: history.missing }
}

function matchesRule(f: Facts, rule: Rule): boolean | null {
  const { by, values, not, min, max } = rule, v = f[by]
  const absent = v == null || (Array.isArray(v) && !v.length)
  if (rule.unknown) return absent !== !!not
  if (absent) return null
  if (values) {
    const match = values.some(value => {
      if (by === 'run' && value === 'caught') return f.run === 'airing' && f.pending === 0
      if (by === 'tags' && (value === '轻松' || value === '下饭')) return f.tags.some(t => ['搞笑', '日常', '治愈', '轻松', '喜剧', value].includes(t))
      return Array.isArray(v) ? v.includes(value) : String(v) === value
    })
    return match !== !!not
  }
  return ((min == null || Number(v) >= min) && (max == null || Number(v) <= max)) !== !!not
}

export function matchesFacts(f: Facts, query: InsightQuery) {
  const tests = query.rules.map(rule => matchesRule(f, rule))
  if (query.period) tests.push(f.inPeriod ?? null)
  if (query.finish) {
    tests.push(f.run == null ? null : f.run === 'finished' && f.total != null && f.watched < f.total)
    if (!query.rules.some(r => r.by === 'minutes')) tests.push(null)
  }
  return tests.includes(false) ? false : tests.includes(null) ? null : true
}

const collator = new Intl.Collator('zh-CN', { numeric: true })
export function compareFacts(a: Facts, b: Facts, by: Dimension, desc: boolean) {
  const left = a[by], right = b[by]
  if (left == null || right == null) return Number(left == null) - Number(right == null)
  const cmp = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right))
  return desc ? -cmp : cmp
}

export function aggregate(facts: Facts[], group?: Dimension) {
  const groups = new Map<string, number>(), works = new Set<string>()
  let watched = 0, pending = 0, pendingUnknown = 0, total = 0, totalUnknown = 0, done = 0, net = 0, netUnknown = 0
  for (const f of facts) {
    works.add(f.series)
    watched += f.watched
    if (f.status === 'done') done++
    if (f.total == null) totalUnknown++
    else total += f.total
    if (f.pending == null) pendingUnknown++
    else pending += f.pending
    if (f.net == null) netUnknown++
    else net += f.net
    if (group) {
      const value = f[group]
      const keys = Array.isArray(value) ? value : value == null ? [] : [String(value)]
      for (const key of keys.length ? keys : ['未知']) {
        const label = valueLabel(group, key)
        groups.set(label, (groups.get(label) ?? 0) + 1)
      }
    }
  }
  return { works: works.size, watched, done, total, totalUnknown, pending, pendingUnknown, net, netUnknown,
    groups: [...groups].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0])) }
}
