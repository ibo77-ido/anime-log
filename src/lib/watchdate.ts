import type { DatePrecision, ProgressLog } from '@/types'

/** 一条日志真正该显示/统计的观看日期。旧日志没有这个字段，回落到操作时间。 */
export interface WatchDate {
  ts: number
  precision: DatePrecision
}

export function watchDateOf(
  log: Pick<ProgressLog, 'at' | 'watchedAt' | 'datePrecision'>
): WatchDate {
  const ts = log.watchedAt != null ? log.watchedAt : log.at
  return { ts, precision: log.datePrecision ?? 'day' }
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 解析「2026-11-28」「2026/11」「2026年」「2026」几种写法 */
export function parseWatchDate(input: string): WatchDate | null {
  const s = input.trim()
  const parts = s.match(/\d+/g)
  if (!parts || parts.length === 0 || parts.length > 3) return null
  const nums = parts.map(Number)
  const y = nums[0]
  if (y < 1900 || y > 2200) return null
  const m = nums[1]
  const d = nums[2]
  if (m != null && (m < 1 || m > 12)) return null
  if (d != null && (d < 1 || d > 31)) return null

  const precision: DatePrecision = d != null ? 'day' : m != null ? 'month' : 'year'
  // 用本地时间的中午，避开 UTC 换算把日期推到前一天/后一天
  const date = new Date(y, (m ?? 1) - 1, d ?? 1, 12)
  if (date.getMonth() !== (m ?? 1) - 1) return null // 比如 2 月 30 日
  return { ts: date.getTime(), precision }
}

/** 相对日期：快捷按钮用，返回完整的 YYYY-MM-DD */
export function relativeDate(days: number, now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 12)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function todayText(now = new Date()): string {
  return relativeDate(0, now)
}

export function formatWatchDate(wd: WatchDate): string {
  const d = new Date(wd.ts)
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  if (wd.precision === 'year') return `${y} 年`
  if (wd.precision === 'month') return `${y} 年 ${m} 月`
  return `${y}-${pad(m)}-${pad(d.getDate())}`
}

/** 编辑框里的值按精度输出，避免把「只记到月」的记录强行补成某一天 */
export function toInputValue(wd: WatchDate): string {
  const d = new Date(wd.ts)
  const y = String(d.getFullYear())
  const m = pad(d.getMonth() + 1)
  if (wd.precision === 'year') return y
  if (wd.precision === 'month') return `${y}-${m}`
  return `${y}-${m}-${pad(d.getDate())}`
}

/** 历史条目左侧的短日期，省得长日期把一行撑破 */
export function compactDate(wd: WatchDate): string {
  const d = new Date(wd.ts)
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  if (wd.precision === 'year') return String(y)
  if (wd.precision === 'month') return `${y}/${m}`
  return `${m}/${pad(d.getDate())}`
}

/** 分组键。精度不同的记录不会混到同一天里 */
export function dateKeyOf(wd: WatchDate): string {
  const d = new Date(wd.ts)
  const y = String(d.getFullYear())
  const m = pad(d.getMonth() + 1)
  if (wd.precision === 'year') return y
  if (wd.precision === 'month') return `${y}-${m}`
  return `${y}-${m}-${pad(d.getDate())}`
}

/** 分组标题。「今天/昨天」只对日精度有意义 */
export function dateHeading(wd: WatchDate, now = new Date()): string {
  const base = formatWatchDate(wd)
  if (wd.precision !== 'day') return base
  const key = dateKeyOf(wd)
  if (key === dateKeyOf({ ts: now.getTime(), precision: 'day' })) return `今天 · ${base}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12)
  if (key === dateKeyOf({ ts: yesterday.getTime(), precision: 'day' })) return `昨天 · ${base}`
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][new Date(wd.ts).getDay()]
  return `${base} 周${weekday}`
}
