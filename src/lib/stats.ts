import type { ProgressLog, Season } from '@/types'
import { watchDateOf } from '@/lib/watchdate'

/**
 * 区间内的净推进集数。
 *
 * 按「季」聚合后算净变化，而不是把每条正增量加起来：
 * 点错了 +1 再 −1 改回来，两条日志互相抵消成 0；
 * 直接累加正数会把那次误操作永久记成「看过 1 集」。
 *
 * 归类按观看日期，先后顺序按操作时间（补记过去的日期时 at 才是真实的操作顺序）。
 */
export interface NetResult {
  total: number
  /** 每季的净推进，只留正数 */
  perSeason: Map<string, number>
  /** 有观看记录的日子（去重） */
  days: Set<string>
}

export function netEpisodes(logs: ProgressLog[], start: number, end: number): NetResult {
  const bySeason = new Map<string, ProgressLog[]>()
  const days = new Set<string>()

  for (const l of logs) {
    if (l.source === 'reset' || l.source === 'fix') continue
    const at = watchDateOf(l).ts
    if (at < start || at >= end) continue
    days.add(new Date(at).toDateString())
    const arr = bySeason.get(l.seasonId)
    if (arr) arr.push(l)
    else bySeason.set(l.seasonId, [l])
  }

  const perSeason = new Map<string, number>()
  let total = 0
  for (const [id, list] of bySeason) {
    // 同一毫秒的多次操作靠起始集数定先后，否则净变化会算出 0
    list.sort((a, b) => a.at - b.at || a.fromEp - b.fromEp)
    const net = list[list.length - 1].toEp - list[0].fromEp
    if (net <= 0) continue
    perSeason.set(id, net)
    total += net
  }
  return { total, perSeason, days }
}

/**
 * 本月看了多少集。
 *
 * 只累加正增量：
 * - 弃番会写一条 `fromEp → 0` 的 reset 日志，直接算差值会把「弃了 5 集」记成 -5；
 * - `−1` 退回一集也算负增量，但它只是修正，不该让本月数字变小；
 * - 撤销是真删日志，所以不会重复扣；
 * - 体检修正只是把写错的值拨正，不是真的看了，所以也不计入。
 */
export function monthEpisodes(logs: ProgressLog[], now = new Date()): number {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime()
  return netEpisodes(logs, start, end).total
}

/** 今年看完多少季（按 finishedAt 落在今年算，跨年那晚不会算错） */
export function yearFinished(seasons: Season[], now = new Date()): number {
  const start = new Date(now.getFullYear(), 0, 1).getTime()
  return seasons.filter(
    (s) => s.status === 'done' && s.finishedAt != null && s.finishedAt >= start
  ).length
}
