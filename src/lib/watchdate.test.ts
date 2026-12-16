import { describe, expect, it } from 'vitest'
import {
  compactDate,
  dateHeading,
  dateKeyOf,
  formatWatchDate,
  parseWatchDate,
  relativeDate,
  watchDateOf,
} from '@/lib/watchdate'

const NOW = new Date(2026, 10, 28, 20, 45)

describe('观看日期解析', () => {
  it('日/月/年三种精度', () => {
    expect(parseWatchDate('2026-11-28')).toEqual({
      ts: new Date(2026, 10, 28, 12).getTime(), precision: 'day',
    })
    expect(parseWatchDate('2026/11')).toEqual({
      ts: new Date(2026, 10, 1, 12).getTime(), precision: 'month',
    })
    expect(parseWatchDate('2026 年')).toEqual({
      ts: new Date(2026, 0, 1, 12).getTime(), precision: 'year',
    })
  })

  it('乱写会返回 null，不会记成奇怪的日期', () => {
    expect(parseWatchDate('')).toBeNull()
    expect(parseWatchDate('昨天')).toBeNull()
    expect(parseWatchDate('2026-13')).toBeNull()
    expect(parseWatchDate('2026-02-30')).toBeNull()
    expect(parseWatchDate('1800')).toBeNull()
  })
})

describe('旧日志兼容', () => {
  it('没有 watchedAt 时用操作时间', () => {
    const at = new Date(2026, 9, 3, 9).getTime()
    expect(watchDateOf({ at })).toEqual({ ts: at, precision: 'day' })
  })

  it('有 watchedAt 就用观看日期，精度缺省按天', () => {
    const at = new Date(2026, 10, 28).getTime()
    const watchedAt = new Date(2026, 4, 1, 12).getTime()
    expect(watchDateOf({ at, watchedAt })).toEqual({ ts: watchedAt, precision: 'day' })
  })
})

describe('显示与分组', () => {
  it('不同精度的分组键不混在一起', () => {
    const day = parseWatchDate('2026-11-28')!
    const month = parseWatchDate('2026-11')!
    const year = parseWatchDate('2026')!
    expect([dateKeyOf(day), dateKeyOf(month), dateKeyOf(year)]).toEqual([
      '2026-11-28', '2026-11', '2026',
    ])
    expect([compactDate(day), compactDate(month), compactDate(year)]).toEqual([
      '11/28', '2026/11', '2026',
    ])
    expect(formatWatchDate(month)).toBe('2026 年 11 月')
  })

  it('今天/昨天只对日精度说，模糊日期老老实实显示', () => {
    expect(dateHeading(parseWatchDate('2026-11-28')!, NOW)).toContain('今天')
    expect(dateHeading(parseWatchDate('2026-11-27')!, NOW)).toContain('昨天')
    expect(dateHeading(parseWatchDate('2026-11')!, NOW)).toBe('2026 年 11 月')
  })

  it('相对日期跨月不出错', () => {
    expect(relativeDate(-1, new Date(2026, 0, 1))).toBe('2025-12-31')
  })
})
