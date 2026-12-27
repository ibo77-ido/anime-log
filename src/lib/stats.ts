import type { ProgressLog, Season } from '@/types'
import { watchDateOf } from '@/lib/watchdate'

// 旧快照的显式 undo 要在筛选观看日期前按操作顺序消解。
// 只撤回同季紧邻的逆操作；孤立 undo（包括撤回减集）本身不算观看。
export function withoutUndo(logs: ProgressLog[]) {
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

  for (const l of withoutUndo(logs)) {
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

/** 按本地观看月汇总各季的正净推进，普通减集仍参与当月抵扣。 */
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
