import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createWork,
  db,
  deleteSeason,
  moveSeason,
  renameSeason,
  updateWorkInfo,
} from '@/db'
import { applyProgress } from '@/lib/progress'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
})

/** 造一个三季的作品 */
async function threeSeasons() {
  const { work, season } = await createWork({ title: '鬼灭之刃', totalEps: 26 })
  const ids = [season.id]
  for (const [label, order] of [['柱训练篇', 2], ['刀匠村篇', 3]] as const) {
    const id = `s_${order}`
    await db.seasons.add({
      ...season,
      id,
      label,
      order,
      watchedEps: order,
      updatedAt: Date.now(),
    })
    ids.push(id)
  }
  return { workId: work.id, ids }
}

describe('改作品资料', () => {
  it('改名字顺带更新封面色种子', async () => {
    const { work } = await createWork({ title: '旧名字' })
    await updateWorkInfo(work.id, { title: '  新名字  ' })

    const w = await db.works.get(work.id)
    expect(w?.title).toBe('新名字')
    expect(w?.coverSeed).toBe('新名字')
  })

  it('空名字会被拒绝', async () => {
    const { work } = await createWork({ title: '名字' })
    await expect(updateWorkInfo(work.id, { title: '   ' })).rejects.toThrow('名字不能为空')
    expect((await db.works.get(work.id))?.title).toBe('名字')
  })

  it('别名会去掉空白项，原名留空则存 null', async () => {
    const { work } = await createWork({ title: '芙莉莲' })
    await updateWorkInfo(work.id, {
      aliases: [' 葬送的芙莉莲 ', '', '  ', 'Frieren'],
      titleOriginal: '   ',
    })

    const w = await db.works.get(work.id)
    expect(w?.aliases).toEqual(['葬送的芙莉莲', 'Frieren'])
    expect(w?.titleOriginal).toBeNull()
  })

  it('只传一部分字段时，其他字段不动', async () => {
    const { work } = await createWork({ title: 'A', totalEps: 12 })
    await updateWorkInfo(work.id, { titleOriginal: 'エー' })

    const w = await db.works.get(work.id)
    expect(w?.title).toBe('A')
    expect(w?.type).toBe('tv')
    expect(w?.titleOriginal).toBe('エー')
  })
})

describe('季度管理', () => {
  it('改季名', async () => {
    const { ids } = await threeSeasons()
    await renameSeason(ids[1], '  柱训练篇·改  ')
    expect((await db.seasons.get(ids[1]))?.label).toBe('柱训练篇·改')
  })

  it('季名为空会被拒绝', async () => {
    const { ids } = await threeSeasons()
    await expect(renameSeason(ids[0], ' ')).rejects.toThrow('季名不能为空')
  })

  it('上移下移会交换位置，并把 order 重排成 1..n', async () => {
    const { workId, ids } = await threeSeasons()
    expect(await moveSeason(ids[2], -1)).toBe(true)

    const sorted = (await db.seasons.where('workId').equals(workId).toArray())
      .sort((a, b) => a.order - b.order)
    expect(sorted.map((s) => s.label)).toEqual(['第 1 季', '刀匠村篇', '柱训练篇'])
    expect(sorted.map((s) => s.order)).toEqual([1, 2, 3])
  })

  it('已经在头/尾时移动无效，不会越界', async () => {
    const { ids } = await threeSeasons()
    expect(await moveSeason(ids[0], -1)).toBe(false)
    expect(await moveSeason(ids[2], 1)).toBe(false)
  })

  it('删掉中间一季，其他季的进度不受影响', async () => {
    const { workId, ids } = await threeSeasons()
    const r = await deleteSeason(ids[1])
    expect(r.ok).toBe(true)

    const left = await db.seasons.where('workId').equals(workId).toArray()
    expect(left).toHaveLength(2)
    expect(left.map((s) => s.id).sort()).toEqual([ids[0], ids[2]].sort())
    expect((await db.seasons.get(ids[2]))?.watchedEps).toBe(3)
  })

  it('删季会连带删掉它的进度日志，别的季的日志留着', async () => {
    const { ids } = await threeSeasons()
    await applyProgress({ seasonId: ids[0], toEp: 5, source: 'input' })
    await applyProgress({ seasonId: ids[1], toEp: 4, source: 'input' })

    await deleteSeason(ids[1])

    const logs = await db.logs.toArray()
    expect(logs.every((l) => l.seasonId !== ids[1])).toBe(true)
    expect(logs.some((l) => l.seasonId === ids[0])).toBe(true)
  })

  it('最后一季也能删干净，作品留着', async () => {
    const { work, season } = await createWork({ title: '单季番', totalEps: 12 })
    const r = await deleteSeason(season.id)
    expect(r.ok).toBe(true)
    expect(await db.seasons.count()).toBe(0)
    expect(await db.works.get(work.id)).toBeTruthy()
  })
})
