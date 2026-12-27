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
  // 不能只抓数字：否则「2026-01-02 前后」「昨天 2026」也会变成一次确定的写入。
  const parts = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/.exec(s)
    ?? /^(\d{4})\s*年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号]?)?)?$/.exec(s)
  if (!parts) return null
  const nums = parts.slice(1).filter(Boolean).map(Number)
  const y = nums[0]
  if (y < 1900 || y > 2200) return null
  const m = nums[1]
  const d = nums[2]
  if (m != null && (m < 1 || m > 12)) return null
  if (d != null && (d < 1 || d > 31)) return null

  const precision: DatePrecision = d != null ? 'day' : m != null ? 'month' : 'year'
  // 用本地时间的中午，避开 UTC 换算把日期推到前一天/后一天
  const date = new Date(y, (m ?? 1) - 1, d ?? 1, 12)
  if (date.getMonth() !== (m ?? 1) - 1 || date.getDate() !== (d ?? 1)) return null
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

/** 助手和原生编辑共用本地中午与精度。相对词由设备在预览时解析，不由模型换算。 */
export function resolveWatchDate(input: string, now = new Date()): WatchDate | null {
  const value = input.trim()
  const offset = ['今天', '昨天', '前天'].indexOf(value)
  if (offset !== -1) return parseWatchDate(relativeDate(-offset, now))
  if (value === '本月' || value === '上月') {
    const month = new Date(now.getFullYear(), now.getMonth() - Number(value === '上月'), 1, 12)
    return { ts: month.getTime(), precision: 'month' }
  }
  if (value === '今年' || value === '去年') return parseWatchDate(String(now.getFullYear() - Number(value === '去年')))
  return parseWatchDate(value)
}

/** 只转换日精度记录；只记到月/年的日历标签不跨时区平移。 */
export function watchDayKey(timeZone?: string): (ts: number) => string {
  if (!timeZone) return ts => todayText(new Date(ts))
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return ts => format.format(ts)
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
