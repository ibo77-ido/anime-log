import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db } from '@/db'
import { applyProgress } from '@/lib/progress'
import { batchSetProgress, batchSetRegion, batchSetStatus, batchSetTotalEps, batchSetType } from '@/lib/batch'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
})

describe('批量改状态', () => {
  it('一次改多条，已是对应状态的不算改动', async () => {
    const a = await createWork({ title: 'A', totalEps: 12 })
    const b = await createWork({ title: 'B', totalEps: 24 })
    await db.seasons.update(a.season.id, { status: 'watching' })

    const n = await batchSetStatus([a.season.id, b.season.id], 'watching')
    expect(n).toBe(1)
    expect((await db.seasons.get(b.season.id))?.status).toBe('watching')
  })

  it('批量弃番也遵守「清空进度」的既有规则', async () => {
    const a = await createWork({ title: 'A', totalEps: 12 })
    await applyProgress({ seasonId: a.season.id, toEp: 5, source: 'input' })
    await batchSetStatus([a.season.id], 'dropped')

    const s = await db.seasons.get(a.season.id)
    expect(s?.watchedEps).toBe(0)
    expect(s?.status).toBe('dropped')
    // 清空动作留了日志，本月统计不会凭空少掉
    expect(await db.logs.count()).toBe(2)
  })
})

describe('批量设进度', () => {
  it('各自按自己的总集数封顶，并统计被截断的条数', async () => {
    const a = await createWork({ title: '短番', totalEps: 12 })
    const b = await createWork({ title: '长番', totalEps: 24 })

    const r = await batchSetProgress([a.season.id, b.season.id], 20)
    expect(r.changed).toBe(2)
    expect(r.clamped).toBe(1)
    expect((await db.seasons.get(a.season.id))?.watchedEps).toBe(12)
    expect((await db.seasons.get(b.season.id))?.watchedEps).toBe(20)
  })

  it('总集数未知的季不被设上限', async () => {
    const a = await createWork({ title: '未知', totalEps: null })
    await batchSetProgress([a.season.id], 99)
    expect((await db.seasons.get(a.season.id))?.watchedEps).toBe(99)
  })

  it('连载番按已播封顶也算「被截断」，提示不能只看总集数', async () => {
    /*
     * 回归用例：total 24 只播到 10，写 20 实际只能记到 10。
     * 原来按「toEp > totalEps」判断，20 > 24 不成立，于是这条被封顶了
     * 却一条都不计数，用户只看到「已设为第 20 集」。
     */
    const a = await createWork({ title: '连载中', totalEps: 24, airedEps: 10 })
    const r = await batchSetProgress([a.season.id], 20)
    expect(r.changed).toBe(1)
    expect(r.clamped).toBe(1)
    expect((await db.seasons.get(a.season.id))?.watchedEps).toBe(10)
  })
})

describe('批量改总集数', () => {
  it('改小会把进度钳住并转成看完', async () => {
    const a = await createWork({ title: 'A', totalEps: 24 })
    await applyProgress({ seasonId: a.season.id, toEp: 20, source: 'input' })

    const n = await batchSetTotalEps([a.season.id], 12)
    expect(n).toBe(1)

    const s = await db.seasons.get(a.season.id)
    expect(s?.totalEps).toBe(12)
    expect(s?.watchedEps).toBe(12)
    expect(s?.status).toBe('done')
  })

  it('值没变就不算改动', async () => {
    const a = await createWork({ title: 'A', totalEps: 12 })
    expect(await batchSetTotalEps([a.season.id], 12)).toBe(0)
  })
})

describe('批量改类型', () => {
  it('挂在作品上，季不受影响', async () => {
    const a = await createWork({ title: 'A', totalEps: 1 })
    const n = await batchSetType([a.work.id], 'movie')
    expect(n).toBe(1)
    expect((await db.works.get(a.work.id))?.type).toBe('movie')
    expect((await db.seasons.get(a.season.id))?.totalEps).toBe(1)
  })
})

it('批量产地按作品去重，人工留空也不会被自动补回', async () => {
  const a = await createWork({ title: '同一作品', origin: 'jp' })
  expect(await batchSetRegion([a.work.id, a.work.id], 'cn')).toBe(1)
  expect(await db.works.get(a.work.id)).toMatchObject({ origin: 'cn', originManual: true })
  expect(await batchSetRegion([a.work.id], null)).toBe(1)
  const { saveAutoRegion } = await import('@/lib/backfillRegion')
  expect(await saveAutoRegion(a.work.id, 'jp')).toBe(false)
  expect(await db.works.get(a.work.id)).toMatchObject({ origin: null, originManual: true })
})

it('可重新批量标记看完，补齐旧记录且不改原完成日期', async () => {
  const { season } = await createWork({ title: '旧记录', totalEps: 12, airedEps: 8 })
  await db.seasons.update(season.id, { status: 'done', watchedEps: 3, finishedAt: 1000 })
  expect(await batchSetStatus([season.id], 'done')).toBe(1)
  expect(await db.seasons.get(season.id)).toMatchObject({ status: 'done', watchedEps: 8, finishedAt: 1000 })
  expect(await batchSetStatus([season.id], 'done')).toBe(0)
})
