import type { ProgressLog } from '@/types'
import { netEpisodes } from '@/lib/stats'
import { watchDateOf } from '@/lib/watchdate'
import { estimateFor, plannerPool, type PlannerLibrary } from './assistantPlannerData'
import type { PlannerDraft } from './assistantPlanner'

/** 只在用户主动估算时读取日志。按观看日而非写入日取最近四个完整的本地周长区间。 */
export function plannerPace(logs: ProgressLog[], now: number) {
  const end = new Date(now)
  end.setHours(0, 0, 0, 0)
  const start = new Date(end)
  start.setDate(end.getDate() - 28)
  const byDay = new Map<string, ProgressLog[]>()
  for (const log of logs) {
    const { precision, ts } = watchDateOf(log)
    if (precision !== 'day' || ts < +start || ts >= +end || log.source === 'reset' || log.source === 'fix') continue
    const key = new Date(ts).toDateString()
    if (!byDay.has(key)) byDay.set(key, [])
    byDay.get(key)!.push(log)
  }
  const active = [...byDay.values()].filter(group => netEpisodes(group, +start, +end).total > 0).length
  const reliable = [...byDay.values()].flat()
  const net = netEpisodes(reliable, +start, +end).total
  const weeks = Array.from({ length: 4 }, (_, i) => {
    const first = new Date(start), last = new Date(start)
    first.setDate(start.getDate() + i * 7)
    last.setDate(start.getDate() + (i + 1) * 7)
    return netEpisodes(reliable, +first, +last).total
  })
  return { active, net, weeks, sufficient: active >= 4 && net > 0 && weeks.filter(Boolean).length >= 2 }
}

export function plannerCapacity(draft: PlannerDraft, library: PlannerLibrary, logs: ProgressLog[]) {
  let minutes = 0, confirmed = 0, estimated = 0, unknown = 0
  let shortest = Infinity, longest = 0
  for (const c of plannerPool(library, draft.rules)) {
    const record = (m: number, count: number) => {
      if (!count) return
      minutes += m * count
      shortest = Math.min(shortest, m)
      longest = Math.max(longest, m)
    }
    for (const m of c.durations.values()) record(m, 1)
    confirmed += c.durations.size
    const estimate = estimateFor(c, draft.rules)
    const missing = c.last - c.first + 1 - c.durations.size
    if (estimate) { estimated += missing; record(estimate, missing) }
    else unknown += missing
  }
  const available = draft.days.filter(day => day.date >= library.today && !day.rest)
  const slots = (m: number) => Math.min(confirmed + estimated, available.reduce((sum, d) => sum + (d.locked ? d.items.length :
    Math.min(d.limit ?? Infinity, Math.floor((d.budget ?? 0) / m))), 0))
  const range = longest && available.some(d => d.budget != null) ? [slots(longest), slots(shortest)] : null
  const pace = plannerPace(logs, library.now)
  const usual = pace.sufficient ? [Math.floor(Math.min(...pace.weeks) * available.length / 7),
    Math.ceil(Math.max(...pace.weeks) * available.length / 7)] : null
  return { minutes, confirmed, estimated, unknown, shortest, longest, range, pace, usual, days: available.length }
}
