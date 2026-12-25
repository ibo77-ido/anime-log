import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db, repairIqiyiAired } from '@/db'
import { epCeiling } from '@/lib/runstate'
import { airedOfItem } from '@/lib/series'
import type { BiliItem } from '@/types'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  await db.seasonTrash.clear()
})

function item(patch: Partial<BiliItem>): BiliItem {
  return {
    seasonId: 1,
    source: 'iqiyi',
    title: '沧元图 动画版',
    cover: null,
    indexShow: '',
    totalEps: null,
    airedEps: null,
    type: 'tv',
    styles: '',
    yearSeason: null,
    episodes: [],
    ...patch,
  }
}

describe('外站「更新至 N 集」不能当上限', () => {
  it('优酷那条 total 未知、更新至 60 集：已播数按未知存', () => {
    const it = item({ totalEps: null, airedEps: 60, site: '优酷' })
    expect(airedOfItem(it)).toBeNull()
    // 上限跟着变空 = 不会被 60 卡住（真剧已 105+）
    expect(epCeiling({ totalEps: null, airedEps: airedOfItem(it) })).toBeNull()
  })

  it('外站给了「52集全」这种确定结论时照旧写入', () => {
    const it = item({ totalEps: 52, airedEps: 52 })
    expect(airedOfItem(it)).toBe(52)
  })

  it('B 站自己的已播数不受影响', () => {
    const it = item({ source: 'bili', totalEps: null, airedEps: 12 })
    expect(airedOfItem(it)).toBe(12)
  })

  it('爱奇艺原专辑已核对的已播数与最终总数相互独立', () => {
    const it = item({ pageUrl: 'https://www.iqiyi.com/a_galaxy.html', airedEps: 25, externalVerified: true })
    expect(airedOfItem(it)).toBe(25)
    expect(airedOfItem({ ...it, externalVerified: false })).toBeNull()
    expect(airedOfItem({ ...it, pageUrl: 'https://v.youku.com/v_show/id_example.html' })).toBeNull()
  })

  it('启动修复：只清「外站 + 总数未知」的旧已播数，52集全不动', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: null })
    const now = Date.now()
    await db.seasons.add({
      id: 's_stale', workId: work.id, label: '沧元图', order: 1,
      totalEps: null, airedEps: 60, watchedEps: 20, status: 'watching',
      prevStatus: null, startedAt: null, finishedAt: null,
      lastWatchedAt: now, updatedAt: now, source: 'iqiyi',
    })
    await db.seasons.add({
      id: 's_full', workId: work.id, label: '沧元图 动态漫画', order: 2,
      totalEps: 52, airedEps: 52, watchedEps: 0, status: 'wish',
      prevStatus: null, startedAt: null, finishedAt: null,
      lastWatchedAt: null, updatedAt: now, source: 'iqiyi',
    })

    const n = await repairIqiyiAired()
    expect(n).toBe(1)
    expect((await db.seasons.get('s_stale'))?.airedEps).toBeNull()
    expect((await db.seasons.get('s_full'))?.airedEps).toBe(52)
    // 修完之后这条能记到 105 集
    expect(epCeiling((await db.seasons.get('s_stale'))!)).toBeNull()
    // 幂等：再跑一次没有可改的
    expect(await repairIqiyiAired()).toBe(0)
  })
})
