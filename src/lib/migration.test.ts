import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWork, db, softDeleteWork } from '@/db'
import { buildSnapshot, mergeSnapshot, type Snapshot } from '@/lib/backup'
import { inspectBackup, serializeBackup } from '@/lib/backupFile'
import { draftRecord } from '@/lib/mediaStore'
import { snapshotTables } from '@/lib/r7Journal'
import { applyMigration, auditMigration, backupCounts, MigrationChangedError, planMigration } from '@/lib/migration'

async function clearLibrary() {
  await Promise.all(snapshotTables().map(table => table.clear()))
}

beforeEach(clearLibrary)

async function createLibrary() {
  const { work, season } = await createWork({ title: '搬家测试', totalEps: 12 })
  const at = Date.now()
  await db.seasons.update(season.id, {
    watchedEps: 5, status: 'watching', progressAt: at, resume: { episode: 6, seconds: 21 }, resumeAt: at,
    airingWeekday: 3, airingWeekdayAt: at,
  })
  await db.logs.add({ id: 'log_1', seasonId: season.id, fromEp: 1, toEp: 5, at, source: 'input', watchedAt: at })
  return { work, season, at, snapshot: await buildSnapshot() }
}

function read(snapshot: Snapshot) { return inspectBackup(serializeBackup(snapshot)).snapshot }

describe('备份文件完整性', () => {
  it('验证新备份的摘要，接受历史备份，并拒绝改动和截断', async () => {
    const { snapshot } = await createLibrary()
    const text = serializeBackup(snapshot)
    expect(inspectBackup(text)).toMatchObject({ verified: true, exportedAt: snapshot.exportedAt })
    const { graves: _, exportedAt: _at, ...old } = snapshot
    expect(inspectBackup(JSON.stringify(old))).toMatchObject({ verified: false, exportedAt: null })
    expect(() => inspectBackup(text.replace('搬家测试', '另一部番'))).toThrow('校验值不匹配')
    expect(() => inspectBackup(text.slice(0, -1))).toThrow('无法读取')
    expect(() => inspectBackup(JSON.stringify({ ...old, version: 99 }))).toThrow('先升级')
  })

  it('拒绝重复 ID、缺少父记录和非法删除记录', async () => {
    const { snapshot } = await createLibrary()
    expect(() => read({ ...snapshot, works: [...snapshot.works, ...snapshot.works] })).toThrow('重复')
    expect(() => read({ ...snapshot, works: [] })).toThrow('缺少所属作品')
    expect(() => read({ ...snapshot, seasons: [] })).toThrow('缺少所属季度')
    expect(() => read({ ...snapshot, graves: [{ id: 'bad', at: -1 }] })).toThrow('无效的删除记录')
  })
})

describe('搬家预览和对账', () => {
  it('确认前核对来源内容，预览后同一份来源有变化就拒绝写入', async () => {
    const { snapshot } = await createLibrary()
    await clearLibrary()
    const plan = await planMigration(snapshot)
    snapshot.seasons[0].watchedEps++
    await expect(applyMigration(plan)).rejects.toThrow('来源')
    expect(await db.works.count()).toBe(0)
    const fresh = await planMigration(snapshot)
    await applyMigration(fresh)
    expect((await auditMigration(fresh)).differences).toEqual([])
  })

  it('移除小说、关系、计划和事件要列出受影响版本，重复合并旧备份不会复活', async () => {
    const { season, at } = await createLibrary()
    const row = { ...draftRecord('novel', '辨认版本'), edition: '旧译本', updatedAt: at, progressAt: at }
    const target = `record:${row.id}` as const
    await db.mediaShelf.add(row)
    await db.personalPlans.add({ id: 'plan', target, day: '2027-01-02', updatedAt: at })
    await db.relations.add({ id: 'edge', from: target, to: `season:${season.id}`, kind: 'adaptation', source: 'user', status: 'confirmed', evidence: '', updatedAt: at })
    await db.recordEvents.add({ id: 'event', recordId: row.id, before: row.position, after: { ...row.position, number: 2 }, occurredAt: at, recordedAt: at, updatedAt: at })
    const older = await buildSnapshot()
    const source = read(older)
    source.mediaShelf![0].deletedAt = at + 100
    for (const rows of [source.journal!.relations, source.journal!.personalPlans, source.journal!.recordEvents]) {
      rows[0].updatedAt = rows[0].deletedAt = at + 100
    }
    const plan = await planMigration(source)
    expect(plan.targetCounts.mediaShelf).toBe(0)
    expect(plan.removed.mediaShelf).toEqual([expect.stringContaining('旧译本')])
    expect(plan.removed.journal).toHaveLength(3)
    expect(plan.removed.journal.every(name => name.includes('旧译本'))).toBe(true)
    expect(backupCounts(source).trash.mediaShelf).toBe(1)
    await applyMigration(plan)
    expect((await auditMigration(plan)).differences).toEqual([])
    const replay = await planMigration(older)
    await applyMigration(replay)
    expect((await auditMigration(plan)).differences).toEqual([])
    expect(replay.added.mediaShelf).toBe(0)
  })

  it('迁移影视与阅读进度和已核实入口，校验回读且只合并较新的位置', async () => {
    const row = draftRecord('novel', '测试小说')
    row.author = '作者'
    row.edition = '繁体版'
    row.position = { unit: '章', number: 8, volume: '第一卷', chapter: '远行', page: 0, part: '', done: false }
    row.updatedAt = row.progressAt = row.linksAt = Date.now()
    row.links = [{ level: 'info', url: 'https://bgm.tv/subject/12345', label: 'Bangumi · 作品资料' }]
    await db.mediaShelf.add(row)
    const snapshot = read(await buildSnapshot())
    expect(snapshot.mediaShelf).toEqual([row])
    expect(inspectBackup(serializeBackup(snapshot)).snapshot.mediaShelf).toEqual([row])
    const oldFormat = { ...snapshot }
    delete oldFormat.mediaShelf
    expect(inspectBackup(JSON.stringify(oldFormat)).snapshot.mediaShelf).toEqual([])

    await clearLibrary()
    const plan = await planMigration(snapshot)
    expect(plan.sourceCounts.mediaShelf).toBe(1)
    await applyMigration(plan)
    expect(await auditMigration(plan)).toMatchObject({ verifiedCounts: { mediaShelf: 1 }, differences: [] })

    const incoming = { ...snapshot, mediaShelf: [{ ...row, position: { ...row.position, number: 3 }, progressAt: row.progressAt - 1 }] }
    await mergeSnapshot(incoming)
    expect(await db.mediaShelf.get(row.id)).toMatchObject({ position: { number: 8 }, links: row.links })
  })

  it('空库完整恢复含软删作品的备份，之后再恢复不新增', async () => {
    await createLibrary()
    const { work } = await createWork({ title: '回收站作品' })
    await softDeleteWork(work.id)
    const snapshot = read(await buildSnapshot())
    await clearLibrary()
    const plan = await planMigration(snapshot)
    expect(plan.empty).toBe(true)
    expect(backupCounts(snapshot)).toEqual({ active: { works: 1, seasons: 1, logs: 1, mediaShelf: 0 }, trash: { works: 1, seasons: 1, logs: 0, mediaShelf: 0 } })
    expect(await db.works.count()).toBe(0)
    await applyMigration(plan)
    expect(await auditMigration(plan)).toMatchObject({ verifiedCounts: { works: 1, seasons: 1, logs: 1 }, differences: [] })
    expect((await db.works.get(work.id))?.deletedAt).toBeTruthy()
    const repeated = await planMigration(snapshot)
    expect(repeated.added).toEqual({ works: 0, seasons: 0, logs: 0, mediaShelf: 0 })
    await applyMigration(repeated)
    expect((await auditMigration(repeated)).differences).toEqual([])
  })

  it('保持本机较新的进度，逐条发现总数相同的错记和进度回退', async () => {
    const { season, at, snapshot } = await createLibrary()
    await db.seasons.update(season.id, { watchedEps: 7, progressAt: at + 50, resume: null, resumeAt: at + 50 })
    const plan = await planMigration(read(snapshot))
    expect(plan.keptProgress[0].final).toMatchObject({ watchedEps: 7, resume: null })
    await applyMigration(plan)
    expect((await auditMigration(plan)).differences).toEqual([])
    const actual = await buildSnapshot()
    const wrongLog = await auditMigration(plan, { ...actual, logs: [{ ...actual.logs[0], id: 'other' }] })
    expect(wrongLog.actualCounts.logs).toBe(1)
    expect(wrongLog.verifiedCounts.logs).toBe(0)
    expect(wrongLog.differences.map(row => row.id)).toEqual(['log_1', 'other'])
    const wrongProgress = await auditMigration(plan, { ...actual, seasons: [{ ...actual.seasons[0], watchedEps: 5 }] })
    expect(wrongProgress.differences[0].issue).toContain('实际已看 5 集')
  })

  it('预览删除造成的移除；预览失效时完全不写库', async () => {
    const { season, at, snapshot } = await createLibrary()
    const incoming = read({ ...snapshot, seasons: [], logs: [], graves: [{ id: season.id, kind: 'season', at: at + 100 }] })
    const plan = await planMigration(incoming)
    expect(plan.removed.seasons).toHaveLength(1)
    expect(plan.removed.logs).toHaveLength(1)
    await db.seasons.update(season.id, { progressAt: at + 200, watchedEps: 8 })
    await expect(applyMigration(plan)).rejects.toBeInstanceOf(MigrationChangedError)
    expect(await db.graves.count()).toBe(0)
    expect(await db.logs.count()).toBe(1)
    const refreshed = await planMigration(incoming)
    expect(refreshed.conflicts).toHaveLength(1)
    expect(refreshed.removed.seasons).toEqual([])
    await applyMigration(refreshed)
    expect((await auditMigration(refreshed)).differences).toEqual([])
  })

  it('已有删除记录时按已有库处理，符合预览才在事务中移除旧季度与日志', async () => {
    const { season, at, snapshot } = await createLibrary()
    const incoming = read({ ...snapshot, seasons: [], logs: [], graves: [{ id: season.id, kind: 'season', at: at + 100 }] })
    const plan = await planMigration(incoming)
    await applyMigration(plan)
    expect(await db.seasons.count()).toBe(0)
    expect(await db.logs.count()).toBe(0)
    expect((await auditMigration(plan)).differences).toEqual([])
    await db.works.clear()
    const old = await planMigration(read(snapshot))
    expect(old.empty).toBe(false)
    expect(old.excluded.map(row => row.label)).toEqual(['季度', '观看记录'])
  })

  it('写入中途失败，恢复事务回滚已写入的作品和季度', async () => {
    const { snapshot } = await createLibrary()
    await clearLibrary()
    const plan = await planMigration(read(snapshot))
    const failing = vi.spyOn(db.logs, 'bulkAdd').mockRejectedValueOnce(new Error('写入失败'))
    try { await expect(applyMigration(plan)).rejects.toThrow('写入失败') }
    finally { failing.mockRestore() }
    expect(await db.works.count()).toBe(0)
    expect(await db.seasons.count()).toBe(0)
  })
})
