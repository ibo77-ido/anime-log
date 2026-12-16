import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { createWork } from '@/db'
import type { BgmCard } from '@/lib/bgmDiscover'
import { bangumiOwners, nextDraw, popularAiring } from '@/lib/watchPlanner'

const card = (id: number, collection: number, watching?: number): BgmCard => ({
  id, collection, watching, title: '日历候选', cover: null, date: null, totalEps: null,
  score: null, platform: null, tags: [], rank: null,
})

describe('看片与抽卡', () => {
  it('热门按实际在看人数排名，缺失在看人数的收藏不参与排行', () => {
    const days = [{ id: 1, label: '', items: [card(11, 100_000), card(31, 500, 410), card(21, 780, 410), card(41, 5_000, 300)] }]
    expect(popularAiring(days)?.id).toBe(21)
    expect(popularAiring([{ id: 5, label: '', items: [card(11, 100_000), card(16, 500, 0)] }])).toBeUndefined()
  })

  it('只合并已确定覆盖整个季度的 Bangumi 关联，冲突则保留为不同候选', async () => {
    const { work, season } = await createWork({ title: '卡池作品' })
    const row = { work, season: { ...season, sourceLinks: [{ key: 'bgm:3', title: work.title }, { key: 'bgm:4', title: work.title, start: 1, end: 2 }] }, multi: true }
    expect(bangumiOwners([row]).get('bgm:3')).toBe(row)
    expect(bangumiOwners([row]).has('bgm:4')).toBe(false)
    const sequel = { ...row, season: { ...season, id: 'sequel', source: 'bgm' as const, sourceId: 3 } }
    expect(bangumiOwners([row, sequel]).get('bgm:3')).toBeNull()
  })

  it('同一轮按别名排除抽过的季度，并允许中途加入其他季度', () => {
    const first = { aliases: ['season:first', 'bgm:1'] }
    const second = { aliases: ['season:second'] }
    const extra = { aliases: ['season:extra'] }
    expect(nextDraw([first, second], [], 0)).toBe(first)
    expect(nextDraw([first, second], [], .5)).toBe(second)
    expect(nextDraw([first, second], ['bgm:1'], 0)).toBe(second)
    expect(nextDraw([first, second], ['bgm:1', 'season:second'], 0)).toBeUndefined()
    expect(nextDraw([first, second, extra], ['bgm:1', 'season:second'], 0)).toBe(extra)
  })
})
