import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, expect, it } from 'vitest'
import { AnimeDB, createWork, db, purgeExpiredTrash, purgeWork, restoreWork, softDeleteWork } from '@/db'
import { applyProgress, undoLog } from './progress'
import { changeRecord, draftRecord, saveRecord } from './mediaStore'
import { buildSnapshot, mergeSnapshot, parseSnapshot } from './backup'
import { inspectBackup, serializeBackup } from './backupFile'
import { applyMigration, auditMigration, planMigration } from './migration'
import { peerFingerprint } from './peer'
import { activeEvents, projectNetwork, saveRelation, setPlan, subjectFor } from './workConnections'
import { animeOnly } from './useWorkNetwork'
import { snapshotTables } from './r7Journal'
import type { Edge } from './r7'

async function clear() { await Promise.all(snapshotTables().map(t => t.clear())) }
beforeEach(clear)

it('v8 现有收藏原样升级，不从位置倒造足迹；v1 可回读', async () => {
  const old = new Dexie('r7-legacy-test')
  old.version(8).stores({ mediaShelf: 'id, kind, sourceRef' })
  const record = draftRecord('novel', '旧书')
  record.position.number = 6
  await old.table('mediaShelf').put(record)
  old.close()
  const next = new AnimeDB(old.name)
  try {
    expect(await next.mediaShelf.get(record.id)).toEqual(record)
    expect(await next.recordEvents.count()).toBe(0)
  } finally { await next.delete() }
  const legacy = await buildSnapshot()
  expect(inspectBackup(serializeBackup(legacy)).snapshot.version).toBe(1)
})

it('位置/关联/意愿/计划完整备份，半途改动阻止覆盖，旧快照不复活解除的边', async () => {
  const { season } = await createWork({ title: '雾中', source: 'bgm', sourceId: 612 })
  const row = await saveRecord(draftRecord('novel', '雾中'))
  const saved = await changeRecord(row, { action: 'progress', commandId: 'replay', position: { ...row.position, number: 6 } })
  const edge: Edge = { id: 'rel', kind: 'adaptation', from: `season:${season.id}`, to: `record:${row.id}`,
    source: 'user', status: 'confirmed', evidence: '本人建立', updatedAt: Date.now() }
  await saveRelation(edge)
  await expect(saveRelation({ ...edge, id: 'duplicate' })).rejects.toThrow('已经存在')
  await db.recordStates.put({ id: row.id, release: 'ongoing', intent: 'hold', updatedAt: 9 })
  await setPlan(`record:${row.id}`, '2026-12-26')
  await setPlan(`record:${row.id}`, '2026-12-26')
  const snap = await buildSnapshot()
  expect(snap.version).toBe(2)
  expect(snap.journal?.personalPlans).toHaveLength(1)
  const text = serializeBackup(snap)
  expect(() => inspectBackup(text.replace('本人建立', '他人建立'))).toThrow('校验')
  expect(() => parseSnapshot({ ...snap, version: 1 })).toThrow()
  expect(() => parseSnapshot({ ...snap, journal: { ...snap.journal, relations: [{ ...edge, url: 'https://private.invalid' }] } })).toThrow()
  const decoded = inspectBackup(text).snapshot
  await clear()
  const plan = await planMigration(decoded)
  await applyMigration(plan)
  expect((await auditMigration(plan)).differences).toEqual([])
  expect(peerFingerprint(await buildSnapshot())).toBe(peerFingerprint(snap))
  const oldPlan = await planMigration(decoded)
  const old = snap.journal!.relations[0]
  const at = old.updatedAt + 1
  await saveRelation({ ...old, updatedAt: at, deletedAt: at }, old)
  await expect(applyMigration(oldPlan)).rejects.toThrow('预览')
  expect(peerFingerprint(await buildSnapshot())).not.toBe(peerFingerprint(snap))
  await mergeSnapshot(decoded)
  expect((await db.relations.get(edge.id))?.deletedAt).toBeTruthy()
  expect((await db.mediaShelf.get(row.id))?.position).toEqual(saved.position)
  const invalid = { ...decoded, journal: { ...decoded.journal, recordStates: [{ ...snap.journal!.recordStates[0], intent: 'drop' }] } }
  await expect(mergeSnapshot({ ...invalid, works: [{ ...snap.works[0], id: 'ghost' }] })).rejects.toThrow('同时')
  expect(await db.works.get('ghost')).toBeUndefined()
})

it('重复派发与有意两次不同，撤销不倒退后来的进度，撤销记录本身不算足迹', async () => {
  const { season } = await createWork({ title: '测试', totalEps: 12 })
  const command = { seasonId: season.id, commandId: 'tap', delta: 1, source: 'tap' as const }
  const one = await applyProgress(command)
  await applyProgress(command)
  expect(await db.logs.count()).toBe(1)
  const two = await applyProgress({ ...command, commandId: 'tap2' })
  expect(two?.to).toBe(2)
  expect(await undoLog(one!.logId)).toBe(false)
  expect(await undoLog(two!.logId)).toBe(true)
  expect(await applyProgress({ ...command, commandId: 'tap2' })).toBeNull()
  const r = await saveRecord(draftRecord('manga', '第一版'))
  const p = { action: 'progress' as const, commandId: 'mark', position: { ...r.position, number: 6 } }
  const next = await changeRecord(r, p)
  await changeRecord(r, p)
  expect(await db.recordEvents.count()).toBe(1)
  const undo = await changeRecord(next, { action: 'progress', position: r.position, undo: true })
  const events = await db.recordEvents.toArray()
  expect(activeEvents(events)).toHaveLength(0)
  expect(activeEvents(events.map(e => e.undoOf ? { ...e, recordId: 'other-edition' } : e))).toEqual(events.filter(e => !e.undoOf))
  await changeRecord(undo, { ...p, commandId: 'mark2' })
  await expect(changeRecord(next, { action: 'progress', position: r.position, undo: true })).rejects.toThrow('变化')
})

it('同名不推导关系、分篇不拿来匹配整季、移除隐藏原 ID 恢复再显示', async () => {
  const { season, work } = await createWork({ title: '同名' })
  expect(subjectFor({ ...season, sourceLinks: [{ key: 'bgm:3', start: 1, end: 2, title: '上篇' }] })).toBeUndefined()
  const a = await saveRecord(draftRecord('novel', '同名'))
  const rows = [{ work, season, multi: false }]
  const edge: Edge = { id: 'manual', from: `season:${season.id}`, to: `record:${a.id}`, updatedAt: 1, kind: 'personal', status: 'confirmed', source: 'user', evidence: '' }
  expect(projectNetwork(rows, [a], [], []).edges).toHaveLength(0)
  const network = projectNetwork(rows, [a], [edge], [])
  expect(network.edges).toHaveLength(1)
  for (const status of ['confirmed', 'candidate'] as const) {
    const restricted = animeOnly({ ...network, edges: [{ ...edge, status }] })
    expect(restricted.nodes.some(n => n.category !== 'anime')).toBe(false)
    expect(restricted.nodes.some(n => n.id === edge.from)).toBe(true)
    expect(restricted.edges).toEqual([])
  }
  const removed = await changeRecord(a, { action: 'remove' })
  expect(projectNetwork(rows, [removed], [edge], []).edges).toHaveLength(0)
  const restored = await changeRecord(removed, { action: 'restore' })
  expect(projectNetwork(rows, [restored], [edge], []).edges).toHaveLength(1)
})

it.each(['manual', 'expiry'])('软删除可恢复，彻底删除后计划和关系不会从旧记录复活 · %s', async mode => {
  const { work, season } = await createWork({ title: '山川' })
  const target = `season:${season.id}` as const
  const row = await saveRecord(draftRecord('novel', '溪流'))
  await saveRelation({ id: 'erase', kind: 'adaptation', from: target, to: `record:${row.id}`, source: 'user', status: 'confirmed', evidence: '独立核对', updatedAt: 10 })
  await setPlan(target, '2026-12-27')
  await setPlan(`record:${row.id}`, '2026-12-27')
  const before = await buildSnapshot()
  await softDeleteWork(work.id)
  await restoreWork(work.id)
  expect((await db.relations.get('erase'))?.deletedAt).toBeFalsy()
  await softDeleteWork(work.id)
  if (mode === 'manual') await purgeWork(work.id)
  else await purgeExpiredTrash(-1)
  await mergeSnapshot(before)
  expect((await db.relations.get('erase'))?.deletedAt).toBeTruthy()
  expect((await db.personalPlans.where('target').equals(target).first())?.deletedAt).toBeTruthy()
  expect((await db.personalPlans.where('target').equals(`record:${row.id}`).first())?.deletedAt).toBeFalsy()
})
