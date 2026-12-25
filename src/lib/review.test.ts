import { describe, expect, it } from 'vitest'
import { buildReview, reviewMonth, reviewSource, reviewWindow } from '@/lib/review'
import type { ProgressLog, Season, Work } from '@/types'

const NOW = new Date(2026, 10, 29, 12)

let seq = 0
/** 操作时间要递增：补记过去的日期时，at 是「现在」，watchedAt 才是那一天 */
let opSeq = 0
const OP_BASE = NOW.getTime()
function makeLog(seasonId: string, from: number, to: number, day: string): ProgressLog {
  seq += 1
  opSeq += 1
  return {
    id: `l${seq}`,
    seasonId,
    fromEp: from,
    toEp: to,
    at: OP_BASE + opSeq * 1000,
    watchedAt: new Date(`${day}T12:00:00`).getTime(),
    datePrecision: 'day',
    updatedAt: OP_BASE + opSeq * 1000,
    source: 'tap',
  }
}

function makeSeason(id: string, workId: string, finishedAt?: number): Season {
  seq += 1
  return {
    id,
    workId,
    label: '第 1 季',
    order: 1,
    totalEps: 24,
    airedEps: 24,
    watchedEps: 12,
    status: finishedAt ? 'done' : 'watching',
    prevStatus: null,
    startedAt: null,
    finishedAt: finishedAt ?? null,
    lastWatchedAt: null,
    updatedAt: 1,
    biliSeasonId: null,
  } as Season
}

function makeWork(id: string, title: string, createdAt: string): Work {
  seq += 1
  return {
    id,
    title,
    titleOriginal: null,
    aliases: [],
    type: 'tv',
    coverUrl: null,
    coverSeed: title,
    biliSeasonId: null,
    bgmId: null,
    pinned: false,
    deletedAt: null,
    yearSeason: null,
    createdAt: new Date(`${createdAt}T12:00:00`).getTime(),
    updatedAt: 1,
  } as Work
}

describe('回顾统计', () => {
  const w1 = makeWork('w1', '鬼灭之刃', '2026-11-26')      // 本周新增
  const w2 = makeWork('w2', '迷宫饭', '2026-01-05')        // 年初新增
  const s1 = makeSeason('s1', 'w1')
  const s2 = makeSeason('s2', 'w2', new Date(2026, 10, 28, 12).getTime()) // 本周看完

  const logs: ProgressLog[] = [
    // 本周：周二到周四各 3 集
    makeLog('s1', 0, 3, '2026-11-24'),
    makeLog('s1', 3, 6, '2026-11-25'),
    makeLog('s1', 6, 9, '2026-11-26'),
    // 上周（本周一之前）不算进周报
    makeLog('s2', 0, 5, '2026-11-21'),
    // 弃番的 reset 不算
    { ...makeLog('s2', 5, 0, '2026-11-27'), source: 'reset' },
    // 十一月的一笔（本月内、不在本周）
    makeLog('s2', 5, 9, '2026-11-10'),
  ]

  it('周报：从周一开始按季求净值', () => {
    const [week] = buildReview(logs, [s1, s2], [w1, w2], NOW)
    expect(week.label).toBe('本周')
    expect(week.episodes).toBe(9)
    expect(week.finished).toBe(1)
    expect(week.added).toBe(1)
    expect(week.activeDays).toBe(3)
    expect(week.top).toEqual([{ title: '鬼灭之刃', episodes: 9 }])
  })

  it('月报：包含十一月的全部', () => {
    const [, month] = buildReview(logs, [s1, s2], [w1, w2], NOW)
    expect(month.episodes).toBe(18) // 9 + 5（11-21）+ 4（11-10），reset 不算
    expect(month.sub).toBe('11 月')
  })

  it('年报：看到全年累计', () => {
    const [, , year] = buildReview(logs, [s1, s2], [w1, w2], NOW)
    expect(year.sub).toBe('2026 年')
    expect(year.added).toBe(2)
    expect(year.episodes).toBe(18)
  })

  it('TOP 番按期内集数排序，最多三个', () => {
    const extra: ProgressLog[] = [
      makeLog('s2', 9, 12, '2026-11-25'), // 迷宫饭本周 3 集
    ]
    const [, month] = buildReview([...logs, ...extra], [s1, s2], [w1, w2], NOW)
    expect(month.top[0]).toEqual({ title: '迷宫饭', episodes: 12 })
    expect(month.top[1]).toEqual({ title: '鬼灭之刃', episodes: 9 })
  })

  it('点了 +1 又改回去，那次误点不算看过', () => {
    const updown = [
      makeLog('s1', 0, 3, '2026-11-25'),
      makeLog('s1', 3, 4, '2026-11-25'),
      makeLog('s1', 4, 3, '2026-11-25'),
    ]
    const [week] = buildReview(updown, [s1, s2], [w1, w2], NOW)
    expect(week.episodes).toBe(3)
  })

  it('记多了又退回去，只算最终推进', () => {
    const messy = [
      makeLog('s1', 0, 5, '2026-11-25'),
      makeLog('s1', 5, 9, '2026-11-25'),
      makeLog('s1', 9, 6, '2026-11-25'),
      makeLog('s1', 6, 7, '2026-11-25'),
    ]
    const [week] = buildReview(messy, [s1, s2], [w1, w2], NOW)
    expect(week.episodes).toBe(7)
  })

  it('期初已经看过一部分，只算期内推进', () => {
    const cross = [makeLog('s2', 10, 12, '2026-11-25')]
    const [week] = buildReview(cross, [s1, s2], [w1, w2], NOW)
    expect(week.episodes).toBe(2)
  })

  it('同一部作品的两季合并成一条 TOP，不重复出现', () => {
    const s1b = makeSeason('s1b', 'w1')
    const extraTwo = [makeLog('s1b', 0, 2, '2026-11-25')]
    const [week] = buildReview([...logs, ...extraTwo], [s1, s2, s1b], [w1, w2], NOW)
    expect(week.top).toEqual([{ title: '鬼灭之刃', episodes: 11 }])
  })

  it('被删进回收站的作品不算「新收录」', () => {
    const deleted = { ...makeWork('w3', '弃番的番', '2026-11-27'), deletedAt: Date.now() }
    const [, month] = buildReview(logs, [s1, s2], [w1, w2, deleted], NOW)
    expect(month.added).toBe(1)
  })
})

describe('T06 原生回顾与助手统计边界', () => {
  const la = 'America/Los_Angeles'
  const sh = 'Asia/Shanghai'
  const event = (time: string, n = 1): ProgressLog => ({ id: time, seasonId: 's', at: Date.parse(time), fromEp: n - 1, toEp: n, source: 'input' })
  it('用观看日期优先，旧日志用操作时间；月末、跨年、指定时区与设备本地一致', () => {
    const first = event('2026-12-01T00:30:00+08:00')
    const second = { ...event('2027-01-02T12:00:00+08:00', 2), watchedAt: Date.parse('2027-01-01T00:01:00+08:00') }
    const logs = [first, second]
    const now = new Date('2026-12-15T12:00:00Z')
    expect(buildReview(logs, [], [], now, la).map(x => x.episodes)).toEqual([0, 1, 2])
    expect(buildReview(logs, [], [], now, sh).map(x => x.episodes)).toEqual([0, 1, 1])
    expect(buildReview([first], [], [], now, la)[1].episodes).toBe(0)
    expect(buildReview([first], [], [], new Date('2026-11-15T12:00:00Z'), la)[1].episodes).toBe(1)
    expect(reviewMonth(logs, null, now).total).toBe(buildReview(logs, [], [], now)[1].episodes)
    expect(() => reviewMonth(logs, '2026-13')).toThrow(RangeError)
  })

  it.each([
    ['2026-03-08', '2026-03-09T06:59:59Z', '2026-03-09T07:00:00Z', '3.2 – 3.8'],
    ['2026-11-01', '2026-11-02T07:59:59Z', '2026-11-02T08:00:00Z', '10.26 – 11.1'],
  ])('洛杉矶夏令时周 %s 的周日完整、周一不越界', (today, inside, outside, sub) => {
    const logs = [event(inside), event(outside, 2)]
    const [week] = buildReview(logs, [], [], new Date(`${today}T12:00:00Z`), la)
    expect(week).toMatchObject({ episodes: 1, activeDays: 1, sub })
  })

  it('月、年补记不占据 1 日，也不混入仅部分覆盖的周或月份', () => {
    const logs: ProgressLog[] = [
      { ...makeLog('s', 0, 5, '2026-11-01'), datePrecision: 'month' },
      { ...makeLog('b', 0, 7, '2026-01-01'), datePrecision: 'year' },
    ]
    const blocks = buildReview(logs, [], [], new Date(2026, 10, 1))
    expect(blocks.map(x => [x.episodes, x.activeDays])).toEqual([[0, 0], [5, 0], [12, 0]])
    expect(reviewMonth(logs, '2026-01').total).toBe(0)
    expect(reviewMonth(logs, '2026-11').total).toBe(5)
    expect(reviewWindow(reviewSource(logs, [], []), { from: '2026-10-30', to: '2026-11-04' }).coverage.partial).toBe(2)
  })

  it('先减后补回期初进度，恢复旧进度的日子不算新观看日', () => {
    const logs = [makeLog('b', 10, 6, '2026-11-23'), makeLog('b', 6, 8, '2026-11-24'), makeLog('b', 8, 11, '2026-11-25')]
    expect(buildReview(logs, [], [], NOW)[0]).toMatchObject({ episodes: 1, activeDays: 1 })
  })

  it('撤销、重置、修复、纯减集和被抵消的天数不增加观看量', () => {
    const logs: ProgressLog[] = [makeLog('s', 0, 2, '2026-11-23'), makeLog('s', 2, 3, '2026-11-24'), makeLog('s', 3, 2, '2026-11-25'),
      { ...makeLog('s', 2, 12, '2026-11-26'), source: 'fix' }, { ...makeLog('s', 12, 0, '2026-11-27'), source: 'reset' },
      makeLog('b', 1, 3, '2026-11-24'), { ...makeLog('b', 3, 1, '2026-11-25'), source: 'undo' },
      { ...makeLog('c', 0, 3, '2026-11-28'), source: 'undo' }, makeLog('d', 7, 6, '2026-11-29')]
    expect(buildReview(logs, [], [], NOW)[0]).toMatchObject({ episodes: 2, activeDays: 1 })
  })
})
