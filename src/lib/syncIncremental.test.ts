import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db'
import { buildSnapshot } from '@/lib/backup'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  await db.seasonTrash.clear()
})

const work = (id: string, at: number) => ({
  id,
  title: id,
  titleOriginal: null,
  aliases: [],
  type: 'tv' as const,
  coverUrl: null,
  coverSeed: id,
  biliSeasonId: null,
  bgmId: null,
  pinned: false,
  deletedAt: null,
  yearSeason: null,
  createdAt: at,
  updatedAt: at,
})

const season = (id: string, workId: string, at: number) => ({
  id,
  workId,
  label: '第 1 季',
  order: 1,
  totalEps: 12,
  airedEps: 12,
  watchedEps: 0,
  status: 'wish' as const,
  prevStatus: null,
  startedAt: null,
  finishedAt: null,
  lastWatchedAt: null,
  updatedAt: at,
})

const log = (id: string, seasonId: string, at: number) => ({
  id,
  seasonId,
  fromEp: 0,
  toEp: 1,
  at,
  source: 'tap' as const,
})

/** 旧记录 1000、新记录 5000，水位的边界就在这里 */
async function seed() {
  await db.works.bulkPut([work('w_old', 1000), work('w_new', 5000)])
  await db.seasons.bulkPut([season('s_old', 'w_old', 1000), season('s_new', 'w_new', 5000)])
  await db.logs.bulkPut([log('l_old', 's_old', 1000), log('l_new', 's_new', 5000)])
  await db.graves.bulkPut([{ id: 'w_gone', at: 5000 } as any])
}

describe('同步快照的增量打包', () => {
  it('since=0 打整份（导出、备份、第一次同步）', async () => {
    await seed()
    const snap = await buildSnapshot()
    expect(snap.works).toHaveLength(2)
    expect(snap.seasons).toHaveLength(2)
    expect(snap.logs).toHaveLength(2)
    expect(snap.graves).toHaveLength(1)
  })

  it('since 只打那之后动过的记录，一条旧的都不带', async () => {
    await seed()
    const snap = await buildSnapshot(2000)
    expect(snap.works.map((w) => w.id)).toEqual(['w_new'])
    expect(snap.seasons.map((s) => s.id)).toEqual(['s_new'])
    expect(snap.logs.map((l) => l.id)).toEqual(['l_new'])
    // 墓碑按 at 算，也是「动过」
    expect(snap.graves?.map((g) => g.id)).toEqual(['w_gone'])
  })

  it('水位等于记录时间时不重复打包（边界是 >，不是 >=）', async () => {
    await seed()
    const snap = await buildSnapshot(5000)
    expect(snap.works).toHaveLength(0)
    expect(snap.seasons).toHaveLength(0)
    expect(snap.logs).toHaveLength(0)
  })

  it('逐键解除时间晚于季度资料时，也要带上删除记录', async () => {
    await seed()
    const sourceLinkAt = { 'bgm:2': 7000 }
    await db.seasons.update('s_old', { sourceLinks: [], sourceLinkAt })
    const snap = await buildSnapshot(6000)
    expect(snap.seasons.map(s => s.id)).toEqual(['s_old'])
    expect(snap.seasons[0]).toMatchObject({ sourceLinks: [], sourceLinkAt })
  })

  it('日志只改了观看日期（updatedAt 变、at 不变）也能被增量带上', async () => {
    await seed()
    await db.logs.update('l_old', { updatedAt: 9000 })
    const snap = await buildSnapshot(5000)
    expect(snap.logs.map((l) => l.id)).toEqual(['l_old'])
  })
})
