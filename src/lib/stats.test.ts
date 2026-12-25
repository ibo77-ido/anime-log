import { describe, expect, it } from 'vitest'
import { monthEpisodes, yearFinished } from '@/lib/stats'
import type { LogSource, ProgressLog, Season } from '@/types'

const NOW = new Date(2026, 10, 28) // 2026-11-28
const THIS_MONTH = new Date(2026, 10, 5).getTime()
const LAST_MONTH = new Date(2026, 9, 20).getTime()

function log(fromEp: number, toEp: number, at: number, source: LogSource = 'tap'): ProgressLog {
  return { id: `${fromEp}-${toEp}-${at}-${source}`, seasonId: 's1', fromEp, toEp, at, source }
}

function season(over: Partial<Season> = {}): Season {
  return {
    id: 's1', workId: 'w1', label: '第 1 季', order: 1,
    totalEps: 12, airedEps: 12, watchedEps: 0, status: 'done',
    prevStatus: null, startedAt: null, finishedAt: new Date(2026, 5, 1).getTime(),
    lastWatchedAt: null, updatedAt: 1, ...over,
  }
}

describe('本月看了多少集', () => {
  it('只算这个月的日志', () => {
    expect(
      monthEpisodes([log(0, 3, THIS_MONTH), log(3, 9, LAST_MONTH)], NOW)
    ).toBe(3)
  })

  it('弃番的 reset 日志不会把数字减掉', () => {
    expect(monthEpisodes([log(0, 5, THIS_MONTH), log(5, 0, THIS_MONTH, 'reset')], NOW)).toBe(5)
  })

  it('体检修正不算真实观看', () => {
    expect(
      monthEpisodes([log(0, 5, THIS_MONTH), log(5, 12, THIS_MONTH, 'fix')], NOW)
    ).toBe(5)
  })

  it('补记到上个月的不算本月，补记到本月算', () => {
    const lastMonth = new Date(2026, 9, 5).getTime()
    const thisMonthDay = new Date(2026, 10, 20, 12).getTime()
    const rows = [
      { ...log(0, 3, NOW.getTime()), watchedAt: lastMonth, datePrecision: 'day' as const },
      { ...log(0, 4, NOW.getTime()), watchedAt: thisMonthDay, datePrecision: 'month' as const },
      { ...log(0, 2, NOW.getTime()), watchedAt: new Date(2026, 11, 1).getTime() },
    ]
    expect(monthEpisodes(rows, NOW)).toBe(4)
  })

  it('记多了退回一集，按最终净值算（误操作不该被记成看过）', () => {
    expect(monthEpisodes([log(0, 5, THIS_MONTH), log(5, 4, THIS_MONTH)], NOW)).toBe(4)
  })

  it('长按连加算真实增量', () => {
    expect(monthEpisodes([log(0, 4, THIS_MONTH, 'hold')], NOW)).toBe(4)
  })

  it('没有日志就是 0', () => {
    expect(monthEpisodes([], NOW)).toBe(0)
  })
})

describe('今年看完多少季', () => {
  it('只算今年完成的、且确实是看完状态', () => {
    const list = [
      season({ id: 'a', finishedAt: new Date(2026, 2, 1).getTime() }),
      season({ id: 'b', finishedAt: new Date(2025, 11, 31).getTime() }),
      season({ id: 'c', status: 'watching' }),
    ]
    expect(yearFinished(list, NOW)).toBe(1)
  })
})
