import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { createWork } from '@/db'
import type { BgmCalendarDay, BgmCard } from '@/lib/bgmDiscover'
import { automaticWeekday, calendarIndex, calendarProgress, hasReleaseToday } from '@/lib/weeklyCalendar'

const card = (id: number): BgmCard => ({
  id, title: '同名作品', cover: null, date: null, totalEps: null,
  score: null, platform: null, tags: [], rank: null, collection: null,
})
const day = (id: number, ...ids: number[]): BgmCalendarDay => ({ id, label: '', items: ids.map(card) })

describe('我的周历', () => {
  it('精确识别同名季度与番外，忽略同号的其他来源及只关联部分集数的条目', async () => {
    const { season } = await createWork({ title: '同名作品' })
    const index = calendarIndex([day(1, 11), day(2, 21), day(5, 31)])
    expect(automaticWeekday({ ...season, source: 'bgm', sourceId: 11 }, index)).toBe(1)
    expect(automaticWeekday({ ...season, source: 'bgm', sourceId: 21, order: 2 }, index)).toBe(2)
    expect(automaticWeekday({ ...season, source: 'bgm', sourceId: 31, kind: 'extra' }, index)).toBe(5)
    expect(automaticWeekday({ ...season, source: 'bili', sourceId: 11 }, index)).toBeNull()
    expect(automaticWeekday({ ...season, sourceLinks: [{ key: 'bgm:21', title: '同名作品' }] }, index)).toBe(2)
    expect(automaticWeekday({ ...season, sourceLinks: [{ key: 'bgm:21', title: '同名作品', start: 7, end: 12 }] }, index)).toBeNull()
  })

  it('同一条目出现于不同星期或关联来源相互冲突时，不猜测更新日', async () => {
    const { season } = await createWork({ title: '更新日冲突' })
    const index = calendarIndex([day(1, 11, 14, 14), day(3, 11, 15), day(8, 19)])
    expect(automaticWeekday({ ...season, source: 'bgm', sourceId: 11 }, index)).toBeNull()
    expect(automaticWeekday({ ...season, source: 'bgm', sourceId: 14 }, index)).toBe(1)
    expect(automaticWeekday({ ...season, source: 'bgm', sourceId: 19 }, index)).toBeNull()
    expect(automaticWeekday({ ...season, source: 'bgm', sourceId: 14,
      sourceLinks: [{ key: 'bgm:15', title: '更新日冲突' }] }, index)).toBeNull()
  })

  it('今天更新需要明确分集日期和已播证据，不用首播或每周排期推断', async () => {
    const { season } = await createWork({ title: '今天更新回归' })
    const date = new Date('2026-12-14T00:00:00+08:00')
    const now = date.getTime() + 12 * 3600_000
    const past = { no: 1, title: '', airDate: '2026-12-13' }
    const today = { no: 2, title: '', airDate: '2026-12-14' }
    const future = { ...today, publishedAt: now + 3600_000 }
    expect(hasReleaseToday({ ...season, airedEps: 2, episodes: [past, today] }, date, now)).toBe(true)
    expect(hasReleaseToday({ ...season, airedEps: 1, episodes: [past, today] }, date, now)).toBe(false)
    expect(hasReleaseToday({ ...season, airedEps: null, episodes: [past, today] }, date, now)).toBe(false)
    expect(hasReleaseToday({ ...season, airedEps: 2, episodes: [past, future] }, date, now)).toBe(false)
  })

  it('未知已播不能由总集数推断，待看不为负数且加一上限沿用记集规则', async () => {
    const { work, season } = await createWork({ title: '进度回归', totalEps: 12 })
    const progress = (airedEps: number | null, watchedEps: number) =>
      calendarProgress({ work, multi: false, season: { ...season, airedEps, watchedEps } })
    expect(progress(null, 8)).toEqual({ aired: null, pending: null, canAdvance: true })
    expect(progress(10, 8)).toEqual({ aired: 10, pending: 2, canAdvance: true })
    expect(progress(10, 11)).toEqual({ aired: 10, pending: 0, canAdvance: false })
    expect(progress(14, 11)).toEqual({ aired: 12, pending: 1, canAdvance: true })
  })
})
