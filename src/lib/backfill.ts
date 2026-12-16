import { parseWatchDate, type WatchDate } from '@/lib/watchdate'

export interface BackfillRowInput {
  ep: string
  date: string
}

export interface PreparedBackfill {
  ep: number
  wd: WatchDate
  /** 原始行号，用来报错时说「第几笔」 */
  index: number
}

/**
 * 校验并按观看日期从早到晚排序。
 *
 * applyProgress 的起点是当前进度；如果用户按 10/20 → 10/05 的顺序填，
 * 直接顺序写会把第二笔当成「从 20 集退到 15 集」而拒绝。所以必须先排序。
 * 校验全部通过才返回 items，避免写一半留下脏日志。
 */
export function prepareBackfill(
  rows: BackfillRowInput[]
): { items: PreparedBackfill[]; error: string | null } {
  const items: PreparedBackfill[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const wd = parseWatchDate(rows[i].date)
    const ep = Math.floor(Number(rows[i].ep))
    if (!wd || !Number.isFinite(ep) || ep < 1) {
      return { items: [], error: `第 ${i + 1} 笔：填看到第几集，并选好日期` }
    }
    items.push({ ep, wd, index: i })
  }
  items.sort((a, b) => a.wd.ts - b.wd.ts || a.ep - b.ep)

  // 按日期排好后集数必须递增。否则会写出「10/20 从 12 集退到 11 集」这种
  // 明明是填反了、却被当成真实回退的日志。宁可整批拒绝让用户改。
  for (let i = 1; i < items.length; i += 1) {
    if (items[i].ep <= items[i - 1].ep) {
      return {
        items: [],
        error: `第 ${items[i].index + 1} 笔的集数比前一天还小，检查是不是填反了`,
      }
    }
  }
  return { items, error: null }
}

/** 过滤掉不比当前进度大的集数，返回跳过的笔数 */
export function applicableBackfills(items: PreparedBackfill[], currentEp: number) {
  const apply: PreparedBackfill[] = []
  const skipped: number[] = []
  for (const item of items) {
    if (item.ep <= currentEp) skipped.push(item.index + 1)
    else apply.push(item)
  }
  return { apply, skipped }
}
