import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createWork,
  db,
  deleteSeason,
  purgeExpiredTrash,
  purgeSeason,
  purgeWork,
  restoreSeason,
  restoreWork,
  softDeleteWork,
} from '@/db'
import { applyProgress } from '@/lib/progress'
import { buildSnapshot, mergeSnapshot } from '@/lib/backup'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  await db.seasonTrash.clear()
})

/** 一季：看过 3 集，带 3 条观看日志 */
async function watchedSeason(title = '葬送的芙莉莲', eps = 3) {
  const { work, season } = await createWork({ title, totalEps: 28, status: 'watching' })
  for (let i = 0; i < eps; i += 1) {
    await applyProgress({ seasonId: season.id, toEp: i + 1, source: 'tap' })
  }
  const fresh = (await db.seasons.get(season.id))!
  const logs = await db.logs.where('seasonId').equals(season.id).toArray()
  return { work, season: fresh, logs }
}

describe('单季删除进回收站', () => {
  it('删掉的季连同日志进快照，不在季表里', async () => {
    const { work, season, logs } = await watchedSeason()

    const r = await deleteSeason(season.id)
    expect(r.ok).toBe(true)

    expect(await db.seasons.get(season.id)).toBeUndefined()
    expect(await db.logs.where('seasonId').equals(season.id).count()).toBe(0)

    const snap = await db.seasonTrash.get(season.id)
    expect(snap).toBeTruthy()
    expect(snap!.workId).toBe(work.id)
    // 标题带作品名和季名，回收站里不用再去查作品
    expect(snap!.title).toContain('葬送的芙莉莲')
    expect(snap!.logs).toHaveLength(logs.length)
    expect(snap!.season.watchedEps).toBe(3)

    // 作品本身还在，只是没有季了
    expect((await db.works.get(work.id))!.deletedAt).toBeNull()
    // 墓碑要留，否则另一台设备会把这一季推回来
    expect((await db.graves.get(season.id))?.kind).toBe('season')
  })

  it('恢复：季和日志按原 id 回来，进度一条不少', async () => {
    const { season, logs } = await watchedSeason()
    await deleteSeason(season.id)

    const r = await restoreSeason(season.id)
    expect(r.ok).toBe(true)

    const back = await db.seasons.get(season.id)
    expect(back?.watchedEps).toBe(3)
    expect(back?.status).toBe(season.status)
    expect(await db.logs.where('seasonId').equals(season.id).count()).toBe(logs.length)
    // 恢复之后快照、墓碑都要撤掉，不然会被再删一次
    expect(await db.seasonTrash.get(season.id)).toBeUndefined()
    expect(await db.graves.get(season.id)).toBeUndefined()
  })

  it('恢复时季号被占了就排到最后，不覆盖别人的位置', async () => {
    const { season } = await watchedSeason()
    await deleteSeason(season.id)
    // 删掉之后又手动加了一季，占了第 1 季
    await db.seasons.add({ ...season, id: 's_new', order: 1, label: '第 1 季' })

    await restoreSeason(season.id)
    const back = await db.seasons.get(season.id)
    expect(back?.order).toBe(2)
    // 季名保持原样：按位置改写季名会造出数据源里没有的「第 N 季」
    expect(back?.label).toBe(season.label)
  })

  it('作品还在回收站里时，季恢复不了并说明原因', async () => {
    const { work, season } = await watchedSeason()
    await deleteSeason(season.id)
    await softDeleteWork(work.id)

    const r = await restoreSeason(season.id)
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('先恢复作品')
    expect(await db.seasons.get(season.id)).toBeUndefined()

    // 恢复作品之后就能恢复了
    await restoreWork(work.id)
    expect((await restoreSeason(season.id)).ok).toBe(true)
  })

  it('彻底删除：快照没了、墓碑还在（别的设备不会推回来）', async () => {
    const { season } = await watchedSeason()
    await deleteSeason(season.id)

    await purgeSeason(season.id)
    expect(await db.seasonTrash.get(season.id)).toBeUndefined()
    expect(await db.graves.get(season.id)).toBeTruthy()
  })

  it('92 天前的旧季度快照在 91 天前删除后不会复活，其他季进度保留', async () => {
    const today = Date.now()
    let now = today - 92 * 86400_000
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const { work, season: deletedSeason } = await watchedSeason('雾山五行', 2)
      const keptSeason = { ...deletedSeason, id: 's_kept', order: 2, label: '第二季', watchedEps: 0 }
      await db.seasons.add(keptSeason)
      const progress = await applyProgress({ seasonId: keptSeason.id, toEp: 1, source: 'tap' })
      expect(progress).toBeTruthy()
      const old = await buildSnapshot()
      expect(old.logs).toHaveLength(3)

      now = today - 91 * 86400_000
      const deletedAt = now
      expect(deletedSeason.updatedAt).toBeLessThan(deletedAt)
      const deletion = await deleteSeason(deletedSeason.id)
      expect(deletion.ok).toBe(true)
      await purgeSeason(deletedSeason.id)

      now = today
      await purgeExpiredTrash()
      expect(await db.graves.get(deletedSeason.id)).toMatchObject({ at: deletedAt, kind: 'season' })
      const result = await mergeSnapshot(old)

      expect(result.conflicts).toBe(0)
      expect(result.addedSeasons).toBe(0)
      expect(result.addedLogs).toBe(0)
      expect(await db.works.get(work.id)).toBeTruthy()
      expect(await db.seasons.get(deletedSeason.id)).toBeUndefined()
      expect(await db.seasons.where('workId').equals(work.id).count()).toBe(1)
      expect(await db.seasons.get(keptSeason.id)).toMatchObject({ watchedEps: 1 })
      expect(await db.logs.where('seasonId').equals(deletedSeason.id).count()).toBe(0)
      expect(await db.logs.where('seasonId').equals(keptSeason.id).count()).toBe(1)
    } finally {
      dateNow.mockRestore()
    }
  })

  it('彻底删作品时，它那几季的回收站快照一起清掉', async () => {
    const { work, season } = await watchedSeason()
    await deleteSeason(season.id)
    await softDeleteWork(work.id)

    await purgeWork(work.id)
    expect(await db.seasonTrash.get(season.id)).toBeUndefined()
  })

  it('超过 7 天的单季快照会被自动清掉', async () => {
    const { season } = await watchedSeason()
    await deleteSeason(season.id)
    await db.seasonTrash.update(season.id, { deletedAt: Date.now() - 8 * 86400_000 })

    await purgeExpiredTrash()
    expect(await db.seasonTrash.get(season.id)).toBeUndefined()
  })
})
