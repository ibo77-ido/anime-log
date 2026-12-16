import { describe, expect, it } from 'vitest'
import { buildReview } from '@/lib/review'
import type { ProgressLog, Season, Work } from '@/types'

const NOW = new Date('2026-11-29T12:00:00+08:00')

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
    watchedAt: new Date(day).getTime(),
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
    createdAt: new Date(createdAt).getTime(),
    updatedAt: 1,
  } as Work
}

describe('回顾统计', () => {
  const w1 = makeWork('w1', '鬼灭之刃', '2026-11-26')      // 本周新增
  const w2 = makeWork('w2', '迷宫饭', '2026-01-05')        // 年初新增
  const s1 = makeSeason('s1', 'w1')
  const s2 = makeSeason('s2', 'w2', new Date('2026-11-28').getTime()) // 本周看完

  const logs: ProgressLog[] = [
    // 本周：周一到周三各 3 集
    makeLog('s1', 0, 3, '2026-11-24'),
    makeLog('s1', 3, 6, '2026-11-25'),
    makeLog('s1', 6, 9, '2026-11-26'),
    // 上周（本周一之前）不算进周报
    makeLog('s2', 0, 5, '2026-11-21'),
    // 弃番的 reset 不算
    { ...makeLog('s2', 5, 0, '2026-11-27'), source: 'reset' },
    // 十月的一笔（本月内、不在本周）
    makeLog('s2', 5, 9, '2026-11-10'),
  ]

  it('周报：只算本周一之后的正增量', () => {
    const [week] = buildReview(logs, [s1, s2], [w1, w2], NOW)
    expect(week.label).toBe('本周')
    expect(week.episodes).toBe(9)
    expect(week.finished).toBe(1)
    expect(week.added).toBe(1)
    expect(week.activeDays).toBe(3)
    expect(week.top).toEqual([{ title: '鬼灭之刃', episodes: 9 }])
  })

  it('月报：包含十月到现在的全部', () => {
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
