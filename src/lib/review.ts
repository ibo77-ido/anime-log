import type { ProgressLog, Season, Work } from '@/types'
import { netEpisodes } from '@/lib/stats'
import { dateKeyOf, parseWatchDate, todayText, watchDateOf, watchDayKey } from '@/lib/watchdate'

export type ReviewKey = 'week' | 'month' | 'year'
export interface ReviewRange { from: string; to: string } // 两端都包含，均为日历日
export interface ReviewTop { title: string; episodes: number }
export interface ReviewBlock {
  key: ReviewKey
  label: string
  sub: string
  episodes: number
  finished: number
  added: number
  activeDays: number
  top: ReviewTop[]
}

// UTC 仅作为公历运算容器，绝不用它把用户输入的日历日解释为某个瞬间。
const calendar = (day: string) => new Date(`${day}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)
export function shiftDay(day: string, count: number): string {
  const date = calendar(day)
  date.setUTCDate(date.getUTCDate() + count)
  return iso(date)
}

export function daysApart(from: string, to: string): number {
  // 两个公历序号之差，不是两个本地午夜的时长。
  return (calendar(to).getTime() - calendar(from).getTime()) / 86_400_000
}

/** 平移到目标月份；闰日和月末截到该月最后一天。 */
export function shiftMonth(day: string, count: number): string {
  const date = calendar(day)
  const target = date.getUTCMonth() + count
  const last = new Date(Date.UTC(date.getUTCFullYear(), target + 1, 0))
  date.setUTCMonth(target, Math.min(date.getUTCDate(), last.getUTCDate()))
  return iso(date)
}

export function reviewRange(key: ReviewKey, day: string): ReviewRange {
  if (key === 'week') {
    const from = shiftDay(day, -(calendar(day).getUTCDay() + 6) % 7)
    return { from, to: shiftDay(from, 6) }
  }
  const from = key === 'month' ? `${day.slice(0, 7)}-01` : `${day.slice(0, 4)}-01-01`
  return { from, to: shiftDay(shiftMonth(from, key === 'month' ? 1 : 12), -1) }
}

export function inRange(day: string, range: ReviewRange): boolean {
  return day >= range.from && day <= range.to
}

// 现在撤销会直接删日志。兼容旧快照中显式的 undo：只消去相邻的逆操作，
// 绝不把孤立的 undo（尤其是撤回一次减集）重新算作观看。
function withoutUndo(logs: ProgressLog[]) {
  if (!logs.some(log => log.source === 'undo')) return logs
  const bySeason = new Map<string, ProgressLog[]>()
  for (const log of [...logs].sort((a, b) => a.at - b.at)) {
    const stack = bySeason.get(log.seasonId) ?? []
    if (log.source === 'undo') {
      const last = stack.at(-1)
      if (last?.toEp === log.fromEp && last.fromEp === log.toEp) stack.pop()
    } else stack.push(log)
    bySeason.set(log.seasonId, stack)
  }
  return [...bySeason.values()].flat()
}

/** 同一份日期索引供原生三段回顾、助手各区间和对比复用。 */
export function reviewSource(logs: ProgressLog[], seasons: Season[], works: Work[], timeZone?: string) {
  const day = watchDayKey(timeZone)
  const byWork = new Map(works.map(w => [w.id, w]))
  const bySeason = new Map(seasons.map(s => [s.id, s]))
  const coarse = new Map<string, ReviewRange>()
  const precise = new Map<ProgressLog, string>()
  const records = withoutUndo(logs).flatMap(log => {
    if (log.source === 'fix' || log.source === 'reset') return []
    const wd = watchDateOf(log)
    if (!Number.isFinite(new Date(wd.ts).getTime())) return []
    if (wd.precision === 'day') {
      const key = day(wd.ts)
      precise.set(log, key)
      return [{ log, from: key, to: key }]
    }
    // 月/年记录只在完整覆盖该月/年时归入，不把存储用的 1 日当成观看日。
    const range = reviewRange(wd.precision, `${dateKeyOf(wd)}${wd.precision === 'month' ? '-01' : '-01-01'}`)
    coarse.set(`${log.seasonId}:${wd.ts}`, range)
    return [{ log, ...range }]
  })
  const seasonDay = (id: string, ts: number | null) => ts != null && Number.isFinite(ts) && !coarse.has(`${id}:${ts}`) ? day(ts) : null
  return { day, byWork, bySeason, records, precise, coarse, seasonDay, logCount: logs.length }
}
export type ReviewSource = ReturnType<typeof reviewSource>

export function reviewWindow(source: ReviewSource, range: ReviewRange) {
  const { bySeason, byWork, precise } = source
  const included: ProgressLog[] = []
  let uncertain = 0, partial = 0, recycled = 0, unmatched = 0
  for (const { log, from, to } of source.records) {
    if (to < range.from || from > range.to) continue
    if (from < range.from || to > range.to) { partial++; continue }
    included.push(log)
    if (!precise.has(log)) uncertain++
    const work = byWork.get(bySeason.get(log.seasonId)?.workId ?? '')
    if (!work) unmatched++
    else if (work.deletedAt != null) recycled++
  }

  // 已按指定日历和精度筛选；不要再让运行环境的时区参与区间判定。
  const { total, perSeason } = netEpisodes(included, -Infinity, Infinity)
  const perWork = new Map<string, number>()
  for (const [id, n] of perSeason) {
    const season = bySeason.get(id)
    if (season) perWork.set(season.workId, (perWork.get(season.workId) ?? 0) + n)
  }
  const top = [...perWork].sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([id, episodes]) => ({ title: byWork.get(id)?.title ?? '已移除的作品', episodes }))

  // netEpisodes.days 也含减集、月/年占位日。按操作顺序倒推仍保留的推进，
  // 不能把改回去的一天、只做减集的一天算作观看，补记则仍归观看日。
  const days = new Set<string>()
  const ceiling = new Map<string, number>()
  const baseline = new Map<string, number>()
  for (const log of included.sort((a, b) => b.at - a.at || b.fromEp - a.fromEp)) {
    if (!perSeason.has(log.seasonId)) continue
    // 倒序第一条的终点减区间净值就是期初基线；先减再补回基线也不是新增观看。
    if (!baseline.has(log.seasonId)) baseline.set(log.seasonId, log.toEp - perSeason.get(log.seasonId)!)
    const end = Math.min(log.toEp, ceiling.get(log.seasonId) ?? Infinity)
    const key = precise.get(log)
    if (key && end > Math.max(log.fromEp, baseline.get(log.seasonId)!)) days.add(key)
    ceiling.set(log.seasonId, Math.min(end, log.fromEp))
  }

  const completed = [...bySeason.values()].filter(s => {
    if (s.status !== 'done' || s.finishedAt == null || !Number.isFinite(s.finishedAt)) return false
    const span = source.coarse.get(`${s.id}:${s.finishedAt}`)
    return span ? span.from >= range.from && span.to <= range.to : inRange(source.day(s.finishedAt), range)
  })
  const added = [...byWork.values()].filter(w => w.deletedAt == null && Number.isFinite(w.createdAt) && inRange(source.day(w.createdAt), range)).length
  return { range, episodes: total, perSeason, perWork, days, activeDays: days.size, top, completed, finished: completed.length, added,
    coverage: { included: included.length, uncertain, partial, recycled, unmatched } }
}
export type ReviewWindow = ReturnType<typeof reviewWindow>

/** 轻量动作 app_summary 与原生回顾共享月份和净数；非法月份不静默回退。 */
export function reviewMonth(logs: ProgressLog[], month?: string | null, now = new Date()) {
  const target = month ?? todayText(now).slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(target) || parseWatchDate(target)?.precision !== 'month') throw new RangeError('请输入有效的统计月份，例如 2026-12。')
  const data = reviewWindow(reviewSource(logs, [], []), reviewRange('month', `${target}-01`))
  return { month: target, total: data.episodes, perSeason: data.perSeason }
}

export function buildReview(logs: ProgressLog[], seasons: Season[], works: Work[], now = new Date(), timeZone?: string): ReviewBlock[] {
  const source = reviewSource(logs, seasons, works, timeZone)
  const day = source.day(now.getTime())
  const short = (date: string) => date.slice(5).split('-').map(Number).join('.')
  const labels = { week: '本周', month: '本月', year: '今年' }
  return (['week', 'month', 'year'] as const).map(key => {
    const range = reviewRange(key, day)
    const { episodes, finished, added, activeDays, top } = reviewWindow(source, range)
    const sub = key === 'week' ? `${short(range.from)} – ${short(range.to)}`
      : key === 'month' ? `${Number(day.slice(5, 7))} 月` : `${day.slice(0, 4)} 年`
    return { key, label: labels[key], sub, episodes, finished, added, activeDays, top }
  })
}
