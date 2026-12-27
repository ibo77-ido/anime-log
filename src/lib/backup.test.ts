import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWork, db, deleteSeason, purgeExpiredTrash, purgeWork, restoreWork, softDeleteWork } from '@/db'
import {
  buildSnapshot,
  mergedEmpty,
  mergeSnapshot,
  parseSnapshot,
  type Snapshot,
} from '@/lib/backup'
import { applyProgress, undoLog } from '@/lib/progress'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  await db.mediaShelf.clear()
})

function emptySnap(): Snapshot {
  return { app: 'anime-log', version: 1, exportedAt: Date.now(), works: [], seasons: [], logs: [] }
}

describe('季度更新日备份与同步', () => {
  it('只改星期也进入增量备份，较新的观看进度不会覆盖手动排期', async () => {
    const { season } = await createWork({ title: '周历回归', totalEps: 12 })
    const base = await buildSnapshot()
    const changedAt = season.updatedAt + 1000
    await db.seasons.update(season.id, { airingWeekday: 4, airingWeekdayAt: changedAt })

    const delta = parseSnapshot(JSON.stringify(await buildSnapshot(changedAt - 1)))
    expect(delta.seasons).toHaveLength(1)
    expect(delta.seasons[0]).toMatchObject({ airingWeekday: 4, airingWeekdayAt: changedAt, updatedAt: season.updatedAt })

    const progress = { ...season, watchedEps: 5, updatedAt: changedAt + 1000, progressAt: changedAt + 1000 }
    await db.seasons.put(progress)
    await mergeSnapshot(delta)
    expect(await db.seasons.get(season.id)).toMatchObject({ watchedEps: 5, airingWeekday: 4, airingWeekdayAt: changedAt })

    // 同毫秒时恢复自动胜出。随后收到离线旧排期，也不会把手动星期重新带回来。
    const reset = { ...base, seasons: [{ ...season, airingWeekday: null, airingWeekdayAt: changedAt }] }
    await mergeSnapshot(reset)
    await mergeSnapshot(delta)
    expect(await db.seasons.get(season.id)).toMatchObject({ watchedEps: 5, airingWeekday: null, airingWeekdayAt: changedAt })

    const portable = parseSnapshot(JSON.stringify(await buildSnapshot()))
    await db.seasons.clear()
    await mergeSnapshot(portable)
    expect(await db.seasons.get(season.id)).toMatchObject({ watchedEps: 5, airingWeekday: null, airingWeekdayAt: changedAt })
  })

  it('兼容无排期的旧快照，拒绝越界星期和缺少更新时间的手动设置', async () => {
    const { season } = await createWork({ title: '旧备份' })
    const base = await buildSnapshot()
    expect(parseSnapshot(base).seasons[0].airingWeekday).toBeUndefined()
    for (const patch of [{ airingWeekday: 8, airingWeekdayAt: 10 }, { airingWeekday: 2 }, { airingWeekdayAt: 10 }]) {
      expect(() => parseSnapshot({ ...base, seasons: [{ ...season, ...patch }] })).toThrow('无效的季度更新日')
    }
  })
})

describe('快照合并', () => {
  it('空库导入 = 全部新增', async () => {
    const { work, season } = await createWork({ title: '芙莉莲', totalEps: 28 })
    const snap = await buildSnapshot()

    await db.works.clear()
    await db.seasons.clear()

    const r = await mergeSnapshot(snap)
    expect(r.addedWorks).toBe(1)
    expect(r.addedSeasons).toBe(1)
    expect(await db.works.get(work.id)).toBeTruthy()
    expect(await db.seasons.get(season.id)).toBeTruthy()
  })

  it('同一条记录，更新时间新的赢', async () => {
    const { work, season } = await createWork({ title: '迷宫饭', totalEps: 24 })
    await db.works.update(work.id, { updatedAt: 1000 })
    await db.seasons.update(season.id, { watchedEps: 5, updatedAt: 1000 })

    const snap = emptySnap()
    snap.works.push({ ...work, title: '迷宫饭（改过）', updatedAt: 2000 })
    snap.seasons.push({ ...season, watchedEps: 9, updatedAt: 2000 })

    const r = await mergeSnapshot(snap)
    expect(r.updatedWorks).toBe(1)
    expect(r.updatedSeasons).toBe(1)

    const w = await db.works.get(work.id)
    const s = await db.seasons.get(season.id)
    expect(w?.title).toBe('迷宫饭（改过）')
    expect(s?.watchedEps).toBe(9)
  })

  it('对方更旧就不动本地', async () => {
    const { work, season } = await createWork({ title: '孤独摇滚', totalEps: 12 })
    await db.seasons.update(season.id, { watchedEps: 7, updatedAt: 5000 })

    const snap = emptySnap()
    snap.works.push({ ...work, updatedAt: 1000 })
    snap.seasons.push({ ...season, watchedEps: 1, updatedAt: 1000 })

    const r = await mergeSnapshot(snap)
    expect(mergedEmpty(r)).toBe(true)
    expect((await db.seasons.get(season.id))?.watchedEps).toBe(7)
  })

  it('日志按 id 求并集，不重复计入统计', async () => {
    const { season } = await createWork({ title: '冰菓', totalEps: 23 })
    const log = { id: 'l_1', seasonId: season.id, fromEp: 0, toEp: 1, at: 1, source: 'tap' as const }
    await db.logs.add(log)

    const snap = await buildSnapshot()
    const again = await mergeSnapshot(snap)
    expect(again.addedLogs).toBe(0)
    expect(await db.logs.count()).toBe(1)

    snap.logs.push({ ...log, id: 'l_2', fromEp: 1, toEp: 2 })
    const r = await mergeSnapshot(snap)
    expect(r.addedLogs).toBe(1)
    expect(await db.logs.count()).toBe(2)
  })

  it('同一条日志改过观看日期后，新的那份覆盖旧的', async () => {
    const { season } = await createWork({ title: '葬送的芙莉莲', totalEps: 28 })
    const oldAt = new Date(2026, 10, 1).getTime()
    const newAt = new Date(2026, 4, 2, 12).getTime()
    await db.logs.add({
      id: 'l_edit', seasonId: season.id, fromEp: 0, toEp: 3,
      at: oldAt, watchedAt: oldAt, datePrecision: 'day', updatedAt: 1000, source: 'tap',
    })

    const snap = emptySnap()
    snap.logs.push({
      id: 'l_edit', seasonId: season.id, fromEp: 0, toEp: 3,
      at: oldAt, watchedAt: newAt, datePrecision: 'month', updatedAt: 2000, source: 'tap',
    })
    await mergeSnapshot(snap)

    const l = await db.logs.get('l_edit')
    expect(l?.watchedAt).toBe(newAt)
    expect(l?.datePrecision).toBe('month')
    expect(await db.logs.count()).toBe(1)
  })

  it('软删除也是一种更新：新时间戳的删除会覆盖本地', async () => {
    const { work } = await createWork({ title: '鬼灭之刃', totalEps: 26 })
    await db.works.update(work.id, { updatedAt: 1000 })

    const snap = emptySnap()
    snap.works.push({ ...work, deletedAt: 9999, updatedAt: 9999 })
    await mergeSnapshot(snap)

    const w = await db.works.get(work.id)
    expect(w?.deletedAt).toBe(9999)
  })
})

describe('墓碑：删掉的东西不会被旧设备送回来', () => {
  it('彻底删除之后，另一台设备的旧副本连带它的季都不会再落地', async () => {
    const { work, season } = await createWork({ title: '葬送的芙莉莲', totalEps: 28 })
    // 另一台设备手里那份：作品还活着
    const old = await buildSnapshot()

    const delAt = Date.now() + 1000
    await db.works.update(work.id, { deletedAt: delAt, updatedAt: delAt })
    await db.seasons.update(season.id, { updatedAt: delAt })
    await purgeWork(work.id)
    expect(await db.works.get(work.id)).toBeUndefined()

    const r = await mergeSnapshot(old)
    expect(r.addedWorks).toBe(0)
    expect(r.addedSeasons).toBe(0)
    expect(await db.works.get(work.id)).toBeUndefined()
    expect(await db.seasons.where('workId').equals(work.id).count()).toBe(0)
  })

  it('92 天前的旧作品快照在 91 天前删除后不会复活，也不产生冲突', async () => {
    const today = Date.now()
    let now = today - 92 * 86400_000
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const { work, season } = await createWork({ title: '雾山五行', totalEps: 3 })
      const progress = await applyProgress({ seasonId: season.id, toEp: 1, source: 'tap' })
      expect(progress).toBeTruthy()
      const old = await buildSnapshot()
      expect(old.logs).toHaveLength(1)
      const oldRevision = Math.max(work.updatedAt, season.updatedAt, old.logs[0].updatedAt ?? old.logs[0].at)

      now = today - 91 * 86400_000
      await softDeleteWork(work.id)
      const graveAt = (await db.works.get(work.id))!.deletedAt!
      expect(oldRevision).toBeLessThan(graveAt)
      await purgeWork(work.id)

      now = today
      await purgeExpiredTrash()
      expect((await db.graves.get(work.id))?.at).toBe(graveAt)

      const result = await mergeSnapshot(old)
      expect(result.conflicts).toBe(0)
      expect(result.addedWorks).toBe(0)
      expect(result.addedSeasons).toBe(0)
      expect(result.addedLogs).toBe(0)
      expect(await db.works.get(work.id)).toBeUndefined()
      expect(await db.seasons.get(season.id)).toBeUndefined()
      expect(await db.logs.count()).toBe(0)
    } finally {
      dateNow.mockRestore()
    }
  })

  it('收到别处的墓碑：本地那份进回收站，不是硬删', async () => {
    const { work } = await createWork({ title: '孤独摇滚', totalEps: 12 })
    const delAt = Date.now() + 1000

    const snap = emptySnap()
    snap.graves = [{ id: work.id, at: delAt }]
    const r = await mergeSnapshot(snap)

    const w = await db.works.get(work.id)
    expect(w).toBeTruthy()
    expect(w?.deletedAt).toBe(delAt)
    expect(r.updatedWorks).toBe(1)
    expect((await db.graves.get(work.id))?.at).toBe(delAt)
  })

  it('收到删除后才编辑的副本时，不在已经彻底删除的设备上复活作品或其季和日志', async () => {
    const { work, season } = await createWork({ title: '月刊少女野崎君', totalEps: 12 })
    const at = Date.now()
    const other = emptySnap()
    other.works.push({ ...work, updatedAt: at + 1000 })
    other.seasons.push({ ...season, progressAt: at + 1000, watchedEps: 1 })
    other.logs.push({ id: 'new-log', seasonId: season.id, fromEp: 0, toEp: 1, at: at + 1000, source: 'tap' })
    await db.works.update(work.id, { deletedAt: at })
    await purgeWork(work.id)

    expect((await mergeSnapshot(other)).conflicts).toBe(1)
    expect(await db.works.get(work.id)).toBeUndefined()
    expect(await db.seasons.get(season.id)).toBeUndefined()
    expect(await db.logs.count()).toBe(0)
  })

  it('只有明确的恢复操作可以解除旧墓碑', async () => {
    const { work } = await createWork({ title: '夏目友人帐', totalEps: 13 })
    const at = Date.now() - 1000
    await db.works.update(work.id, { deletedAt: at, updatedAt: at })
    await db.graves.put({ id: work.id, at })
    await restoreWork(work.id)
    const restored = await buildSnapshot()
    await db.works.clear()
    await db.seasons.clear()
    await db.graves.put({ id: work.id, at })

    await mergeSnapshot(restored)
    expect(await db.graves.get(work.id)).toBeUndefined()
    expect((await db.works.get(work.id))?.deletedAt).toBeNull()
  })

  it('删除之后本地又动过：不带走，留给人处理', async () => {
    const { work } = await createWork({ title: '冰菓', totalEps: 23 })
    await db.works.update(work.id, { updatedAt: Date.now() + 5000 })

    const snap = emptySnap()
    snap.graves = [{ id: work.id, at: Date.now() }]
    const r = await mergeSnapshot(snap)

    expect((await db.works.get(work.id))?.deletedAt).toBeNull()
    // 这种「删 vs 改」两边都有道理，只计数交给界面提示，不擅自选一边
    expect(r.conflicts).toBe(1)
  })

  it('季：对面删了、这边之后又记了进度，保留进度并记一次冲突', async () => {
    const { season } = await createWork({ title: '悠哉日常大王', totalEps: 12 })
    const delAt = Date.now()
    await db.seasons.update(season.id, { watchedEps: 7, progressAt: delAt + 5000, updatedAt: delAt - 1 })

    const snap = emptySnap()
    snap.graves = [{ id: season.id, at: delAt, kind: 'season' }]
    const r = await mergeSnapshot(snap)

    expect(r.conflicts).toBe(1)
    expect((await db.seasons.get(season.id))?.watchedEps).toBe(7)
  })

  it('已经删除单季的一端不会收到随后编辑的季，只有手动恢复可以带回', async () => {
    const { work, season } = await createWork({ title: '龙与虎', totalEps: 25 })
    const other = await buildSnapshot()
    await deleteSeason(season.id)
    const at = (await db.graves.get(season.id))!.at
    other.seasons = [{ ...season, updatedAt: at + 1000 }]
    expect((await mergeSnapshot(other)).conflicts).toBe(1)
    expect(await db.seasons.get(season.id)).toBeUndefined()

    other.seasons[0].restoredAt = at + 1000
    await mergeSnapshot(other)
    expect(await db.graves.get(season.id)).toBeUndefined()
    expect((await db.seasons.get(season.id))?.workId).toBe(work.id)
  })

  it('从回收站恢复会撤掉墓碑，别的设备不会再照它删一遍', async () => {
    const { work } = await createWork({ title: '迷宫饭', totalEps: 24 })
    const delAt = Date.now() + 1000
    const snap = emptySnap()
    snap.graves = [{ id: work.id, at: delAt }]
    await mergeSnapshot(snap)
    expect((await db.graves.get(work.id))?.at).toBe(delAt)

    await restoreWork(work.id)

    expect(await db.graves.get(work.id)).toBeUndefined()
    expect((await db.works.get(work.id))?.deletedAt).toBeNull()
  })

  it('老备份里没有 graves 字段也照常合并', async () => {
    const { work } = await createWork({ title: '轻音少女', totalEps: 13 })
    const snap = emptySnap()
    delete snap.graves

    const r = await mergeSnapshot(snap)
    expect(mergedEmpty(r)).toBe(true)
    expect(await db.works.get(work.id)).toBeTruthy()
  })

  it('删掉单独一季之后，另一台设备的旧副本不会再把它加回来', async () => {
    const { season } = await createWork({ title: '鬼灭之刃', totalEps: 26 })
    await db.seasons.add({ ...season, id: 's_2', label: '柱训练篇', order: 2 })
    await db.logs.add({ id: 'l_2', seasonId: 's_2', fromEp: 0, toEp: 3, at: 1, source: 'tap' })

    // 另一台设备手里那份：两季都在
    const old = await buildSnapshot()
    expect((await deleteSeason('s_2')).ok).toBe(true)
    expect((await db.graves.get('s_2'))?.kind).toBe('season')

    const r = await mergeSnapshot(old)
    expect(r.addedSeasons).toBe(0)
    expect(await db.seasons.get('s_2')).toBeUndefined()
    expect(await db.logs.get('l_2')).toBeUndefined()
  })

  it('收到季墓碑：本地那一季跟着删，日志一起走，别的季不误伤', async () => {
    const { season } = await createWork({ title: '鬼灭之刃', totalEps: 26 })
    await db.seasons.add({ ...season, id: 's_2', label: '柱训练篇', order: 2 })
    await db.logs.add({ id: 'l_2', seasonId: 's_2', fromEp: 0, toEp: 3, at: 1, source: 'tap' })

    const snap = emptySnap()
    snap.graves = [{ id: 's_2', at: Date.now() + 1000, kind: 'season' }]
    const r = await mergeSnapshot(snap)

    expect(await db.seasons.get('s_2')).toBeUndefined()
    expect(await db.logs.get('l_2')).toBeUndefined()
    expect(r.updatedSeasons).toBe(1)
    expect(await db.seasons.get(season.id)).toBeTruthy()
  })

  it('删季之后那一季又动过：不删，留给人处理', async () => {
    const { season } = await createWork({ title: '鬼灭之刃', totalEps: 26 })
    await db.seasons.add({ ...season, id: 's_2', label: '柱训练篇', order: 2 })
    await db.seasons.update('s_2', { updatedAt: Date.now() + 5000 })

    const snap = emptySnap()
    snap.graves = [{ id: 's_2', at: Date.now(), kind: 'season' }]
    await mergeSnapshot(snap)

    expect(await db.seasons.get('s_2')).toBeTruthy()
  })

  it('撤销掉的日志不会被另一台设备的旧副本送回来', async () => {
    const { season } = await createWork({ title: '冰菓', totalEps: 23 })
    const r = await applyProgress({ seasonId: season.id, toEp: 1, source: 'tap' })
    expect(r).toBeTruthy()

    // 另一台设备手里那份：这条日志还在
    const old = await buildSnapshot()
    await undoLog(r!.logId)
    expect((await db.graves.get(r!.logId))?.kind).toBe('log')

    const m = await mergeSnapshot(old)
    expect(m.addedLogs).toBe(0)
    expect(await db.logs.get(r!.logId)).toBeUndefined()
  })

  it('另一端在撤销后改了观看日期：记录冲突，但不让日志复活', async () => {
    const { season } = await createWork({ title: '四叠半神话大系', totalEps: 11 })
    const r = await applyProgress({ seasonId: season.id, toEp: 1, source: 'tap' })
    const other = await buildSnapshot()
    await undoLog(r!.logId)
    const grave = (await db.graves.get(r!.logId))!
    other.logs[0] = { ...other.logs[0], updatedAt: grave.at + 1000 }

    expect((await mergeSnapshot(other)).conflicts).toBe(1)
    expect(await db.logs.get(r!.logId)).toBeUndefined()
  })

  it('收到日志墓碑：本地那条跟着删', async () => {
    const { season } = await createWork({ title: '冰菓', totalEps: 23 })
    const r = await applyProgress({ seasonId: season.id, toEp: 1, source: 'tap' })

    const snap = emptySnap()
    snap.graves = [{ id: r!.logId, at: Date.now() + 1000, kind: 'log' }]
    await mergeSnapshot(snap)

    expect(await db.logs.get(r!.logId)).toBeUndefined()
  })
})

describe('元数据与进度分两条轴合并', () => {
  it('对方只改了季名：名字拿对方的，进度留在本地', async () => {
    const { work, season } = await createWork({ title: '沧元图', totalEps: 26 })
    await db.works.update(work.id, { updatedAt: 1000 })
    await db.seasons.update(season.id, {
      label: '第 1 季',
      watchedEps: 10,
      updatedAt: 1000,
      progressAt: 1000,
    })

    const snap = emptySnap()
    snap.works.push({ ...work, updatedAt: 2000 })
    // 对方只动了名字：updatedAt 更晚，但它没记过进度（progressAt 更早）
    snap.seasons.push({
      ...season,
      label: '沧元图 第一季',
      watchedEps: 2,
      updatedAt: 2000,
      progressAt: 500,
    })

    await mergeSnapshot(snap)
    const s = await db.seasons.get(season.id)
    expect(s?.label).toBe('沧元图 第一季')
    expect(s?.watchedEps).toBe(10)
  })

  it('对方只记了进度：进度拿对方的，季名留在本地', async () => {
    const { work, season } = await createWork({ title: '迷宫饭', totalEps: 24 })
    await db.works.update(work.id, { updatedAt: 2000 })
    await db.seasons.update(season.id, {
      label: '我自己起的名字',
      watchedEps: 3,
      updatedAt: 2000,
      progressAt: 100,
    })

    const snap = emptySnap()
    snap.works.push({ ...work, updatedAt: 1000 })
    snap.seasons.push({
      ...season,
      label: '第 1 季',
      watchedEps: 12,
      updatedAt: 1000,
      progressAt: 2000,
    })

    await mergeSnapshot(snap)
    const s = await db.seasons.get(season.id)
    expect(s?.label).toBe('我自己起的名字')
    expect(s?.watchedEps).toBe(12)
  })

  it('同一份快照并两遍，第二遍不再改库（否则会无限推送）', async () => {
    const { work, season } = await createWork({ title: '幂等', totalEps: 12 })
    await db.works.update(work.id, { updatedAt: 1000 })
    await db.seasons.update(season.id, { watchedEps: 4, updatedAt: 1000, progressAt: 1000 })

    const snap = emptySnap()
    snap.works.push({ ...work, title: '幂等（改名）', updatedAt: 2000 })
    snap.seasons.push({
      ...season,
      label: '新名字',
      watchedEps: 8,
      updatedAt: 2000,
      progressAt: 300,
    })

    const first = await mergeSnapshot(snap)
    expect(first.updatedSeasons).toBe(1)
    const second = await mergeSnapshot(snap)
    expect(mergedEmpty(second)).toBe(true)
  })

  it('两边都没有 progressAt 的老数据，仍按 updatedAt 整条比', async () => {
    const { work, season } = await createWork({ title: '老数据', totalEps: 12 })
    await db.works.update(work.id, { updatedAt: 1000 })
    await db.seasons.update(season.id, { watchedEps: 5, updatedAt: 1000 })

    const snap = emptySnap()
    snap.works.push({ ...work, updatedAt: 2000 })
    snap.seasons.push({ ...season, watchedEps: 9, updatedAt: 2000 })

    await mergeSnapshot(snap)
    expect((await db.seasons.get(season.id))?.watchedEps).toBe(9)
  })
})

describe('来源关联按键同步', () => {
  it('同毫秒解除优先，保留不相关的键和历史季', async () => {
    const { season } = await createWork({ title: '原版', sourceId: 1, totalEps: 6 })
    const confirmed = { ...season, updatedAt: 500, sourceLinkAt: { 'bgm:2': 100, 'bgm:3': 400 },
      sourceLinks: [{ key: 'bgm:2', title: '旧关联' }, { key: 'bgm:3', title: '另一个关联' }] }
    const removed = { ...season, updatedAt: 100, sourceLinks: [], sourceLinkAt: { 'bgm:2': 100 } }
    const history = { ...season, id: 'history', sourceId: 2, order: 2, watchedEps: 4 }
    await db.seasons.add(history)
    for (const [local, incoming] of [[confirmed, removed], [removed, confirmed]]) {
      await db.seasons.put(local)
      await mergeSnapshot({ ...emptySnap(), seasons: [incoming] })
      expect(await db.seasons.get(season.id)).toMatchObject({
        sourceLinks: [confirmed.sourceLinks[1]], sourceLinkAt: confirmed.sourceLinkAt,
      })
      expect(await db.seasons.get(history.id)).toEqual(history)
      expect(await db.graves.count()).toBe(0)
    }
  })

  it('同一键同时间范围冲突时两边均拒绝，较新的明确确认不受整季更新时间影响', async () => {
    const { season } = await createWork({ title: '原版', sourceId: 1, totalEps: 6 })
    const a = { ...season, updatedAt: 900, sourceLinkAt: { 'bgm:2': 100 },
      sourceLinks: [{ key: 'bgm:2', title: '分篇', start: 1, end: 3 }] }
    const b = { ...a, updatedAt: 200, sourceLinks: [{ ...a.sourceLinks[0], start: 4, end: 6 }] }
    for (const [local, incoming] of [[a, b], [b, a]]) {
      await db.seasons.put(local)
      await expect(mergeSnapshot({ ...emptySnap(), seasons: [incoming] })).rejects.toThrow('关联范围不一致')
      expect(await db.seasons.get(season.id)).toEqual(local)
    }
    await db.seasons.put(a)
    await mergeSnapshot({ ...emptySnap(), seasons: [{ ...b, sourceLinkAt: { 'bgm:2': 101 } }] })
    expect(await db.seasons.get(season.id)).toMatchObject({ updatedAt: 900, sourceLinks: b.sourceLinks })
  })

  it('不同主来源不拼接备用键或解除记录', async () => {
    const { season } = await createWork({ title: '原版', sourceId: 1, totalEps: 6 })
    const old = { ...season, updatedAt: 100, sourceLinkAt: { 'bgm:2': 100, 'bgm:3': 100 },
      sourceLinks: [{ key: 'bgm:3', title: '旧主来源的关联' }] }
    const current = { ...season, sourceId: 2, updatedAt: 200, sourceLinkAt: { 'bgm:2': 20 },
      sourceLinks: [{ key: 'bgm:2', title: '当前主来源的关联' }] }
    for (const [local, incoming] of [[old, current], [current, old]]) {
      await db.seasons.put(local)
      await mergeSnapshot({ ...emptySnap(), seasons: [incoming] })
      expect(await db.seasons.get(season.id)).toMatchObject({
        sourceId: 2, sourceLinks: current.sourceLinks, sourceLinkAt: current.sourceLinkAt,
      })
    }
  })

  it.each([{ 'bgm:2': -1 }, { 'bgm:2': '100' }, { 'bgm:0': 100 }, []])('拒绝无效的逐键来源时间：%j', async sourceLinkAt => {
    const { season } = await createWork({ title: '原版' })
    expect(() => parseSnapshot({ ...emptySnap(), seasons: [{ ...season, sourceLinkAt }] })).toThrow('无效的季度来源')
  })
})

describe('快照解析', () => {
  it('包含无效条目的备份不改变现有番库', async () => {
    const { work } = await createWork({ title: '原番库' })
    await expect(mergeSnapshot({ ...emptySnap(), works: [{ ...work, title: 42, updatedAt: work.updatedAt + 1 }] }))
      .rejects.toThrow('无效的作品记录')
    expect(await db.works.get(work.id)).toEqual(work)
  })

  it('不是番账的文件会被拒绝', () => {
    expect(() => parseSnapshot({ app: 'other' })).toThrow('不是「番账」的备份文件')
  })

  it('缺表会被拒绝', () => {
    expect(() => parseSnapshot({ app: 'anime-log', version: 1, works: [] })).toThrow('缺少')
  })

  it('来自更高版本会被拒绝', () => {
    expect(() =>
      parseSnapshot({ app: 'anime-log', version: 99, works: [], seasons: [], logs: [] })
    ).toThrow('更新的版本')
  })
})

it('较新的标题和旧一些的手动产地共存，手动未标注不会被更新的自动产地覆盖', async () => {
  const { work } = await createWork({ title: '旧名字', origin: 'cn' })
  const base = { ...work, updatedAt: 1000 }
  await db.works.put({ ...base, origin: 'jp', originManual: true, originAt: 1500 })
  const snap = emptySnap()
  snap.works.push({ ...base, title: '新名字', updatedAt: 3000, originAt: 2800 })
  await mergeSnapshot(snap)
  expect(await db.works.get(work.id)).toMatchObject({ title: '新名字', updatedAt: 3000, origin: 'jp', originManual: true, originAt: 1500 })
  expect((await mergeSnapshot(snap)).updatedWorks).toBe(0)

  snap.works[0] = { ...base, origin: null, originManual: true, originAt: 1600, updatedAt: 1600 }
  await mergeSnapshot(snap)
  expect(await db.works.get(work.id)).toMatchObject({ title: '新名字', updatedAt: 3000, origin: null, originManual: true, originAt: 1600 })
  snap.works[0] = { ...base, title: '再改标题', origin: 'cn', originAt: 3900, updatedAt: 4000 }
  await mergeSnapshot(snap)
  expect(await db.works.get(work.id)).toMatchObject({ title: '再改标题', origin: null, originManual: true, originAt: 1600 })
})

it('自动产地补全不改变作品新旧顺序，但仍会被备份并合并到已有记录', async () => {
  const { saveAutoRegion } = await import('@/lib/backfillRegion')
  const { work } = await createWork({ title: '待分类的作品' })
  const base = { ...work, updatedAt: 1000 }
  await db.works.put(base)
  expect(await saveAutoRegion(work.id, 'cn')).toBe(true)
  const delta = await buildSnapshot(1000)
  expect(delta.works).toMatchObject([{ id: work.id, origin: 'cn', updatedAt: 1000 }])
  await db.works.put({ ...base, title: '另一台已改名', updatedAt: Date.now() + 1000 })
  await mergeSnapshot(delta)
  expect(await db.works.get(work.id)).toMatchObject({ title: '另一台已改名', origin: 'cn' })
})


it('续看进入增量备份，异端改季名不覆盖，清除后旧快照不恢复它', async () => {
  const { season } = await createWork({ title: '续看同步', totalEps: 24 })
  const local = { ...season, watchedEps: 7, updatedAt: 100, progressAt: 100,
    resume: { episode: 8, seconds: 754 }, resumeAt: 300 }
  await db.seasons.put(local)
  expect((await buildSnapshot(200)).seasons).toEqual([local])
  const snap = emptySnap()
  snap.seasons = [{ ...season, label: '手机改名', updatedAt: 400 }]
  await mergeSnapshot(snap)
  expect(await db.seasons.get(season.id)).toMatchObject({ label: '手机改名', resume: local.resume, watchedEps: 7 })
  snap.seasons = [{ ...local, resume: null, resumeAt: 500 }]
  await mergeSnapshot(snap)
  snap.seasons = [local]
  await mergeSnapshot(snap)
  expect(await db.seasons.get(season.id)).toMatchObject({ label: '手机改名', resume: null, resumeAt: 500 })
})

it('跨端已完成的集不会再显示旧续看，备份拒绝无效时间', async () => {
  const { season } = await createWork({ title: '续看冲突', totalEps: 24 })
  await db.seasons.put({ ...season, updatedAt: 100, resume: { episode: 3, seconds: 30 }, resumeAt: 300 })
  const snap = emptySnap()
  snap.seasons = [{ ...season, watchedEps: 3, updatedAt: 400, progressAt: 400 }]
  await mergeSnapshot(snap)
  expect(await db.seasons.get(season.id)).toMatchObject({ watchedEps: 3, resume: null })
  snap.seasons = [{ ...season, resume: { episode: 3, seconds: -5 } }]
  expect(() => parseSnapshot(snap)).toThrow('无效的续看位置')
})
