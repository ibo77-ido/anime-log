import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db, deleteSeason, moveSeason, repairSeasonLabels } from '@/db'
import { applyProgress } from '@/lib/progress'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  // 单季删除会写回收站快照，不清的话会串到下一个用例
  await db.seasonTrash.clear()
})

async function twoSeasons() {
  const { work, season } = await createWork({ title: '鬼灭之刃', totalEps: 26, status: 'watching' })
  await db.seasons.add({
    id: 's_2', workId: work.id, label: '柱训练篇', order: 2,
    totalEps: 8, airedEps: 8, watchedEps: 0, status: 'wish',
    prevStatus: null, startedAt: null, finishedAt: null,
    lastWatchedAt: null, updatedAt: Date.now(),
  })
  return { work, first: season }
}

describe('删掉某一季', () => {
  it('还有别的季时，只删这一季，作品留着', async () => {
    const { work, first } = await twoSeasons()
    const r = await deleteSeason(first.id)

    expect(r.ok).toBe(true)
    expect(await db.seasons.get(first.id)).toBeUndefined()
    expect(await db.seasons.where('workId').equals(work.id).count()).toBe(1)
    expect((await db.works.get(work.id))?.deletedAt).toBeNull()
  })

  it('最后一季也能删：作品留着，季和日志都清空', async () => {
    const { work, first } = await twoSeasons()
    await applyProgress({ seasonId: first.id, toEp: 3, source: 'input' })
    await deleteSeason(first.id)

    const r = await deleteSeason('s_2')
    expect(r.ok).toBe(true)
    expect(await db.seasons.get('s_2')).toBeUndefined()
    expect(await db.seasons.where('workId').equals(work.id).count()).toBe(0)
    expect(await db.logs.count()).toBe(0)
    // 作品没被删，只是没有季；墓碑只记季，不记作品
    const kept = await db.works.get(work.id)
    expect(kept).toBeTruthy()
    expect(kept?.deletedAt).toBeNull()
    const graves = await db.graves.toArray()
    expect(graves.some((g) => g.id === 's_2' && g.kind === 'season')).toBe(true)
    expect(graves.some((g) => g.id === work.id)).toBe(false)
  })

  it('这一季的进度日志跟着一起删，不留孤儿', async () => {
    const { first } = await twoSeasons()
    await applyProgress({ seasonId: first.id, toEp: 3, source: 'input' })
    expect(await db.logs.count()).toBe(1)

    await deleteSeason(first.id)
    expect(await db.logs.count()).toBe(0)
  })
})

describe('调整季度顺序', () => {
  it('往下移一季，order 互换', async () => {
    const { first } = await twoSeasons()
    const ok = await moveSeason(first.id, 1)

    expect(ok).toBe(true)
    expect((await db.seasons.get(first.id))?.order).toBe(2)
    expect((await db.seasons.get('s_2'))?.order).toBe(1)
  })

  it('已经在边界时返回 false，不乱改', async () => {
    const { first } = await twoSeasons()
    expect(await moveSeason(first.id, -1)).toBe(false)
    expect((await db.seasons.get(first.id))?.order).toBe(1)
  })
})

describe('启动时的季名修复不再编「第 N 季」', () => {
  it('两季正常同名（两个不同的番外篇）时，季名保持原样', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: 26 })
    await db.seasons.bulkAdd([
      {
        id: 'sp1', workId: work.id, label: '番外篇', order: 1, totalEps: 7, airedEps: 7,
        watchedEps: 0, status: 'wish', prevStatus: null, startedAt: null, finishedAt: null,
        lastWatchedAt: null, updatedAt: Date.now(), source: 'bgm', sourceId: 100,
        biliSeasonId: null, coverUrl: null, episodes: null,
      },
      {
        id: 'sp2', workId: work.id, label: '番外篇', order: 2, totalEps: 4, airedEps: 4,
        watchedEps: 0, status: 'wish', prevStatus: null, startedAt: null, finishedAt: null,
        lastWatchedAt: null, updatedAt: Date.now(), source: 'bgm', sourceId: 200,
        biliSeasonId: null, coverUrl: null, episodes: null,
      },
    ] as never)

    await repairSeasonLabels()

    const after = (await db.seasons.where('workId').equals(work.id).toArray()).sort(
      (a, b) => a.order - b.order
    )
    // 旧实现在这里会把它们改成「第 1 季」「第 2 季」，把真名字抹掉
    expect(after.map((s) => s.label)).toEqual(['第 1 季', '番外篇', '番外篇'])
  })
})
