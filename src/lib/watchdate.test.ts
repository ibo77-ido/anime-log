import { describe, expect, it } from 'vitest'
import {
  compactDate,
  dateHeading,
  dateKeyOf,
  formatWatchDate,
  parseWatchDate,
  relativeDate,
  resolveWatchDate,
  toInputValue,
  watchDayKey,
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

describe('个人观看日期与助手契约', () => {
  it('原生日历解析补记、更正与跨年的昨天，保留原精度', () => {
    const now = new Date(2027, 0, 1, 0, 10)
    expect(resolveWatchDate('昨天', now)).toEqual(parseWatchDate('2026年12月31日'))
    expect(resolveWatchDate('前天', now)).toEqual(parseWatchDate('2026-12-30'))
    expect(resolveWatchDate('上月', now)).toEqual(parseWatchDate('2026-12'))
    expect(resolveWatchDate('本月', now)).toEqual(parseWatchDate('2027年1月'))
    expect(resolveWatchDate('去年', now)).toEqual(parseWatchDate('2026'))
    for (const value of ['2026', '2026-09', '2024-02-29']) expect(toInputValue(resolveWatchDate(value)!)).toBe(value)
    for (const value of ['昨天 2026', '2026-2-29', '2026-05-01 前后', '2026-1 到 2 月', '2026-01-01T00:00Z']) expect(resolveWatchDate(value)).toBeNull()
  })

  it('同一瞬间分别归到上海 12 月与洛杉矶 11 月；夏令时跳时不造成换日', () => {
    const at = Date.parse('2026-12-01T00:30:00+08:00')
    expect(watchDayKey('Asia/Shanghai')(at)).toBe('2026-12-01')
    const la = watchDayKey('America/Los_Angeles')
    expect(la(at)).toBe('2026-11-30')
    expect(la(Date.parse('2026-03-08T10:00:00Z'))).toBe('2026-03-08')
    expect(la(Date.parse('2026-11-01T09:00:00Z'))).toBe('2026-11-01')
  })

  it('个人日期允许相对词和部分精度，周历独立；未协商时写动作降为原生编辑', async () => {
    const { parseActionArgs } = await import('../../shared/assistant-catalog.mjs')
    const { editWatchDate, editWork, openFeature, WATCH_DATE_CONTRACT, negotiateWatchDateAction } = await import('../../shared/assistant-app-actions.mjs')
    const target = { title: '甲', season: 1 }
    const correction = { kind: 'edit_watch_date', args: { ...target, previous: '2026-02', episode: 2, next: '昨天' } }
    const progress = { kind: 'edit_work', args: { ...target, operation: 'absolute_progress', value: 9, date: '2026', pin: null, text: null, seconds: null, status: null } }
    expect(parseActionArgs(editWatchDate, correction.args)).toEqual(correction.args)
    expect(parseActionArgs(editWork, progress.args)).toEqual(progress.args)
    expect(parseActionArgs(editWatchDate, { ...correction.args, next: '2026-02-29' })).toBeNull()
    expect(editWork.fields.date.description).toContain('本地日期')
    expect(openFeature.fields.date.description).toContain('北京时间')
    const call = { kind: 'app_sequence', args: { steps: [progress, correction] } }
    const handoff = { kind: 'open_work_editor', args: { ...target, editor: 'history_date' } }
    expect(negotiateWatchDateAction(call)).toEqual({ kind: 'app_sequence', args: { steps: [handoff, handoff] } })
    expect(negotiateWatchDateAction(call, WATCH_DATE_CONTRACT)).toBe(call)
  })
})
