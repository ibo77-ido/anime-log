import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { buildSnapshot, mergedEmpty, mergeSnapshot, parseSnapshot, type Snapshot } from '@/lib/backup'
import { peerFingerprint, PeerSession, type PeerProgress } from '@/lib/peer'
import { changeSourceLink } from '@/lib/libraryIdentity'
import { relinkWork } from '@/lib/relink'
import { primarySourceKey } from '@/lib/source'
import type { BiliItem } from '@/types'

const empty: Snapshot = { app: 'anime-log', version: 1, exportedAt: 100, works: [], seasons: [], logs: [] }
const part = { key: 'bgm:42', title: '下篇', start: 7, end: 12 }

function entry(id: string, watchedEps = 0): Snapshot {
  const workId = `w-${id}`
  return {
    ...empty,
    works: [{ id: workId, title: '同名', titleOriginal: null, aliases: [], type: 'tv', coverUrl: null,
      coverSeed: id, biliSeasonId: 42, bgmId: null, pinned: false, deletedAt: null, yearSeason: null,
      createdAt: 10, updatedAt: 10 }],
    seasons: [{ id, workId, label: '第一季', order: 1, totalEps: 12, airedEps: 12, watchedEps,
      status: watchedEps ? 'watching' : 'wish', prevStatus: null, startedAt: null, finishedAt: null,
      lastWatchedAt: null, updatedAt: 10, source: 'bili', sourceId: 42 }],
    logs: watchedEps ? [{ id: `l-${id}`, seasonId: id, fromEp: 0, toEp: watchedEps, at: 10, source: 'tap' }] : [],
  }
}

async function reset() {
  await Promise.all([db.works.clear(), db.seasons.clear(), db.logs.clear(), db.graves.clear()])
}
beforeEach(reset)

it.each([[2, 6], [0, 0]])('两端独立收录（%i / %i 集），双向保留原归属、提示一致、重放不写库', async (x, y) => {
  const a = entry('a', x), b = entry('b', y)
  b.seasons[0] = { ...b.seasons[0], source: undefined, sourceId: null, biliSeasonId: 42 }
  const signatures = new Set<string>()
  for (const [local, remote] of [[a, b], [b, a]]) {
    await reset()
    await mergeSnapshot(local)
    const first = await mergeSnapshot(remote)
    expect(first.identityConflicts).toMatchObject([{ key: 'bili:42', seasonIds: ['a', 'b'] }])
    expect(first.conflicts).toBe(0)
    const again = await mergeSnapshot(remote)
    expect(mergedEmpty(again)).toBe(true)
    expect(again.identityConflicts).toEqual(first.identityConflicts)
    const result = await buildSnapshot()
    expect(result.seasons).toEqual([...a.seasons, ...b.seasons])
    expect(result.logs).toEqual([...a.logs, ...b.logs])
    signatures.add(peerFingerprint(result))
    signatures.add(peerFingerprint({ ...result, works: [...result.works].reverse(),
      seasons: [...result.seasons].reverse(), logs: [...result.logs].reverse() }))
  }
  expect(signatures.size).toBe(1)
})

it('不同来源、手动同名不撞，增量出现已确认的分段关联时只提示，日志仍归原季', async () => {
  const a = entry('a', 1), b = entry('b', 4), c = entry('c')
  b.seasons[0].source = 'bgm'
  c.seasons[0].sourceId = null
  await mergeSnapshot(a)
  expect((await mergeSnapshot(b)).identityConflicts).toBeUndefined()
  expect((await mergeSnapshot(c)).identityConflicts).toBeUndefined()
  const delta = { ...empty, seasons: [{ ...a.seasons[0], sourceLinks: [part], updatedAt: 20 }] }
  expect((await mergeSnapshot(delta)).identityConflicts).toMatchObject([{ key: 'bgm:42', seasonIds: ['a', 'b'] }])
  const log = { ...b.logs[0], updatedAt: 30, watchedAt: 25 }
  const result = await mergeSnapshot({ ...empty, logs: [log] })
  expect(result.identityConflicts).toHaveLength(1)
  expect(await db.logs.toArray()).toEqual([a.logs[0], log])
})

it.each(['work', 'season'] as const)('%s 墓碑只遮住原 ID，旧副本不复活，恢复增量补齐原季与旧日志', async (kind) => {
  const a = entry('a', 2), b = entry('b', 4)
  const id = kind === 'work' ? 'w-b' : 'b'
  const deletion = { ...empty, graves: [{ id, kind, at: 20 }] }
  await mergeSnapshot(a)
  await mergeSnapshot(b)
  expect((await mergeSnapshot(deletion)).identityConflicts).toBeUndefined()
  expect((await mergeSnapshot(b)).identityConflicts).toBeUndefined()
  expect(await db.seasons.get('a')).toEqual(a.seasons[0])
  expect(await db.logs.get('l-a')).toEqual(a.logs[0])

  await reset()
  const restored = kind === 'work' ? b.works[0] : b.seasons[0]
  restored.updatedAt = restored.restoredAt = 30
  await mergeSnapshot(b)
  const delta = await buildSnapshot(20)
  expect(delta.works).toHaveLength(kind === 'work' ? 1 : 0)
  expect(delta.seasons).toEqual(b.seasons)
  expect(delta.logs).toEqual(b.logs)

  await reset()
  await mergeSnapshot(a)
  if (kind === 'season') await mergeSnapshot({ ...empty, works: b.works })
  await mergeSnapshot(deletion)
  expect((await mergeSnapshot(delta)).identityConflicts).toHaveLength(1)
  expect(await db.logs.toArray()).toEqual([...a.logs, ...b.logs])
  expect(mergedEmpty(await mergeSnapshot(delta))).toBe(true)
  const put = vi.spyOn(db.graves, 'bulkPut')
  const remove = vi.spyOn(db.graves, 'bulkDelete')
  try {
    expect((await mergeSnapshot(deletion)).identityConflicts).toHaveLength(1)
    expect(put).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(await db.graves.count()).toBe(0)
  } finally {
    put.mockRestore()
    remove.mockRestore()
  }
})

it.each([10, 20])('同一季并入另一端的来源字段与映射（时间 %i），双向收敛，旧客户端改名不清空映射', async (updatedAt) => {
  const a = entry('a'), b = entry('a')
  const meta = { sourceTitle: '原名', sourceSeriesTitle: '原系列', sourceYear: '2025', sourceAliases: ['别名'], mediaType: 'ova' as const }
  const equivalent = { key: 'iqiyi:5', title: '全篇' }
  Object.assign(a.seasons[0], meta, { sourceLinks: [part] })
  Object.assign(b.seasons[0], { sourceLinks: [equivalent], updatedAt })
  const fingerprints = new Set<string>()
  for (const [local, remote] of [[a, b], [b, a]]) {
    await reset()
    await mergeSnapshot(local)
    expect((await mergeSnapshot(remote)).updatedSeasons).toBe(1)
    expect(mergedEmpty(await mergeSnapshot(remote))).toBe(true)
    fingerprints.add(peerFingerprint(await buildSnapshot()))
    const old = entry('a', 5)
    Object.assign(old.seasons[0], { label: '新季名', updatedAt: 40, progressAt: 40 })
    await mergeSnapshot(old)
    expect(await db.seasons.get('a')).toMatchObject({ ...meta, label: '新季名', watchedEps: 5, sourceLinks: [part, equivalent] })
  }
  expect(fingerprints.size).toBe(1)
})

it('异常来源关联在写入前拒绝，完整等价和合法的 1-based 范围能通过', async () => {
  const snapshot = entry('a')
  const withFields = (fields: object) => ({ ...snapshot, seasons: [{ ...snapshot.seasons[0], ...fields }] })
  const invalidLinks = [null, {}, [null], [part, part], [{ ...part, title: ' ' }],
    ...['bili:42', 'bad:42', 'bgm:0', 'bgm:01', 'bgm:9007199254740992', 'tencent:../'].map(key => [{ ...part, key }]),
    ...[{ start: 0 }, { start: 1.5 }, { start: 13 }, { end: 13 }, { start: undefined }, { end: undefined }]
      .map(range => [{ ...part, ...range }])]
  for (const fields of [...invalidLinks.map(sourceLinks => ({ sourceLinks })),
    { sourceTitle: 5 }, { sourceSeriesTitle: 5 }, { sourceYear: 2025 }, { sourceAliases: [true] }, { mediaType: 'xxx' }]) {
    await expect(mergeSnapshot(withFields(fields))).rejects.toThrow('无效')
  }
  expect(await db.works.count()).toBe(0)
  expect(parseSnapshot(withFields({ sourceYear: null, sourceLinks: [part, { key: 'tencent:mcv8hkc8zk8lnov', title: '全篇' }] })).seasons).toHaveLength(1)
})

it('软删只改变在库范围，恢复后仍能找到同一个冲突，腾讯 CID 区分同号聚合结果', async () => {
  const a = entry('a'), b = entry('b'), c = entry('c')
  for (const snap of [a, b, c]) {
    Object.assign(snap.seasons[0], { source: 'iqiyi', sourceId: snap === b ? 52 : 42,
      pageUrl: `https://v.qq.com/x/cover/${snap === c ? 'other' : 'mcv8hkc8zk8lnov'}.html` })
  }
  await mergeSnapshot(a)
  await mergeSnapshot(c)
  const first = await mergeSnapshot(b)
  expect(first.identityConflicts).toMatchObject([{ key: 'tencent:mcv8hkc8zk8lnov', seasonIds: ['a', 'b'] }])
  const deleted = { ...b.works[0], deletedAt: 30, updatedAt: 30 }
  expect((await mergeSnapshot({ ...empty, works: [deleted] })).identityConflicts).toBeUndefined()
  const restored = { ...b.works[0], restoredAt: 40, updatedAt: 40 }
  expect((await mergeSnapshot({ ...empty, works: [restored] })).identityConflicts).toEqual(first.identityConflicts)
})

it.each([{ sourceTitle: '原名' }, { sourceSeriesTitle: '原系列' }, { sourceYear: null }, { sourceAliases: ['别名'] }, { mediaType: 'movie' },
  { sourceLinks: [part] }])('仅补充一个来源字段，同一时间戳也入库并且幂等 %j', async fields => {
  const a = entry('a')
  await mergeSnapshot(a)
  Object.assign(a.seasons[0], fields)
  expect((await mergeSnapshot(a)).updatedSeasons).toBe(1)
  expect(await db.seasons.get('a')).toMatchObject(fields)
  expect(mergedEmpty(await mergeSnapshot(a))).toBe(true)
})

it('日志撤销增量只作用于原日志，不影响另一端同源的记录和待确认提示', async () => {
  const a = entry('a', 3), b = entry('b', 3)
  await mergeSnapshot(a)
  const { identityConflicts } = await mergeSnapshot(b)
  const undo: Snapshot = { ...empty, graves: [{ id: 'l-b', at: 40, kind: 'log' }] }
  expect((await mergeSnapshot(undo)).identityConflicts).toEqual(identityConflicts)
  expect(mergedEmpty(await mergeSnapshot(b))).toBe(true)
  expect(await db.logs.toArray()).toEqual(a.logs)
  expect((await buildSnapshot(30)).graves).toEqual(undo.graves)
})

it('换源后重放同季旧快照或旧备份，不带回旧系列名和分段关联', async () => {
  const old = entry('a', 3), current = entry('a', 3)
  Object.assign(old.seasons[0], { sourceSeriesTitle: '旧系列', sourceLinks: [part] })
  Object.assign(current.seasons[0], { source: 'iqiyi', totalEps: 6, airedEps: 6, updatedAt: 20 })
  await mergeSnapshot(old)
  await mergeSnapshot(current)
  for (const stale of [old, JSON.stringify(old)]) {
    expect(mergedEmpty(await mergeSnapshot(stale))).toBe(true)
    expect(await db.seasons.get('a')).toEqual(current.seasons[0])
    expect(await db.logs.toArray()).toEqual(current.logs)
  }
})

it('同源缩短总集数与已确认区间冲突时，双向合并均回滚', async () => {
  const linked = entry('a', 3), shorter = entry('a', 3)
  linked.seasons[0].sourceLinks = [part]
  Object.assign(shorter.seasons[0], { totalEps: 6, airedEps: 6, updatedAt: 20 })
  for (const [local, remote] of [[linked, shorter], [shorter, linked]]) {
    await reset()
    await mergeSnapshot(local)
    await expect(mergeSnapshot(remote)).rejects.toThrow('总集数冲突')
    expect(peerFingerprint(await buildSnapshot())).toBe(peerFingerprint(local))
  }
})

it('显式解除关联后，旧列表不能把已撤销的映射送回来', async () => {
  const a = entry('a')
  const linked = { ...a, seasons: [{ ...a.seasons[0], sourceLinks: [part] }] }
  await mergeSnapshot(linked)
  const unlinked = { ...empty, seasons: [{ ...a.seasons[0], sourceLinks: [], updatedAt: 20 }] }
  await mergeSnapshot(unlinked)
  expect(mergedEmpty(await mergeSnapshot(linked))).toBe(true)
  expect((await db.seasons.get('a'))?.sourceLinks).toEqual([])
})

it('同季同时间同一来源确认了不同范围时回滚整次合并', async () => {
  const a = entry('a')
  await mergeSnapshot({ ...a, seasons: [{ ...a.seasons[0], sourceLinks: [part] }] })
  const before = await buildSnapshot()
  const b = entry('b')
  await expect(mergeSnapshot({ ...b, seasons: [...b.seasons,
    { ...a.seasons[0], sourceLinks: [{ ...part, start: 6 }] }] })).rejects.toThrow('关联范围不一致')
  expect(peerFingerprint(await buildSnapshot())).toBe(peerFingerprint(before))
})

it('设备第二轮核对成功后仍提示待确认来源，不重复累计或误报删除冲突', async () => {
  const a = entry('a', 1), b = entry('b', 2)
  await mergeSnapshot(a)
  const sig = peerFingerprint({ ...empty, works: [...a.works, ...b.works],
    seasons: [...a.seasons, ...b.seasons], logs: [...a.logs, ...b.logs] })
  let delivered = false
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (!path.startsWith('/api/peer/recv')) return Response.json({ ok: true })
    if (delivered) return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', reject, { once: true }))
    delivered = true
    return Response.json({ ok: true, messages: [
      { seq: 1, type: 'peer-approved' },
      { seq: 2, type: 'snap', data: { round: 1, snapshot: b } },
      { seq: 3, type: 'sig', data: { round: 1, sig: 'retry' } },
      { seq: 4, type: 'snap', data: { round: 2, snapshot: b } },
      { seq: 5, type: 'sig', data: { round: 2, sig } },
    ] })
  })
  const phases: PeerProgress[] = []
  const session = new PeerSession('test', p => phases.push(p))
  try {
    await session.run(false, Date.now() + 5000)
    expect(phases.at(-1)).toMatchObject({ phase: 'done', verified: true, round: 2,
      result: { conflicts: 0, addedSeasons: 1, identityConflicts: [{ key: 'bili:42', seasonIds: ['a', 'b'] }] } })
    expect(phases.at(-1)?.message).toMatch(/bili:42.*统计可能重复.*人工核对/)
  } finally {
    session.stop()
    vi.unstubAllGlobals()
  }
})

const alternate = (seasonId: number): BiliItem => ({
  source: 'bgm', seasonId, title: '同名', type: 'tv', totalEps: 12, airedEps: 12,
  cover: null, yearSeason: null, indexShow: '', styles: '',
})

function switchFixture() {
  const snap = entry('a', 3)
  Object.assign(snap.seasons[0], { sourceId: 100, biliSeasonId: 100, sourceTitle: '同名', progressAt: 10,
    sourceLinks: [{ key: 'bgm:2', title: '同名' }, { key: 'bgm:3', title: '同名' }],
    sourceLinkAt: { 'bgm:2': 11, 'bgm:3': 12 } })
  return snap
}

it.each([19, 20, 21])('换主与解除并发（解除时间 %i），全量和增量双向收敛，旧主快照重放不复活', async removedAt => {
  const common = switchFixture()
  const legacy = { ...common, seasons: common.seasons.map(({ sourceLinkAt: _at, ...old }) => old) }
  await mergeSnapshot(common)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(20)
  try {
    await relinkWork('w-a', 'a', alternate(2))
    const promoted = await buildSnapshot()
    const promotionDelta = await buildSnapshot(19)
    await reset()
    await mergeSnapshot(common)
    clock.mockReturnValue(removedAt)
    await changeSourceLink(alternate(3), 'a', true)
    const removed = await buildSnapshot()
    const removalDelta = await buildSnapshot(removedAt - 1)
    expect(promotionDelta.seasons).toHaveLength(1)
    expect(removalDelta.seasons).toHaveLength(1)

    for (const [local, incoming] of [[promoted, removed], [removed, promoted],
      [promoted, removalDelta], [removed, promotionDelta]]) {
      await reset()
      await mergeSnapshot(local)
      await mergeSnapshot(incoming)
      const result = (await db.seasons.get('a'))!
      expect(primarySourceKey(result)).toBe('bgm:2')
      expect(result.sourceLinks?.map(link => link.key)).toEqual(['bili:100'])
      expect(result.sourceLinkAt?.['bgm:3']).toBe(removedAt)
      expect(await db.logs.toArray()).toEqual(common.logs)
      expect(result.watchedEps).toBe(3)
      for (const stale of [common, legacy, incoming]) {
        expect((await mergeSnapshot(JSON.stringify(stale))).updatedSeasons).toBe(0)
      }
    }
  } finally {
    clock.mockRestore()
  }
})

it('旧主一端后续改名不撤回已验证的换主，合并后两端都保留新季名', async () => {
  const common = switchFixture()
  await mergeSnapshot(common)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(20)
  try {
    await relinkWork('w-a', 'a', { ...alternate(2), sourceTypeLabel: '新主来源的类型' })
    const promoted = await buildSnapshot()
    const renamed = { ...common, seasons: [{ ...common.seasons[0], label: '另端新季名', updatedAt: 90 }] }
    for (const [local, incoming] of [[promoted, renamed], [renamed, promoted]]) {
      await reset()
      await mergeSnapshot(local)
      await mergeSnapshot(incoming)
      const result = (await db.seasons.get('a'))!
      expect(primarySourceKey(result)).toBe('bgm:2')
      expect(result).toMatchObject({ label: '另端新季名', sourceTypeLabel: '新主来源的类型', updatedAt: 90 })
      expect((await mergeSnapshot(renamed)).updatedSeasons).toBe(0)
    }
  } finally {
    clock.mockRestore()
  }
})

it.each([19, 20, 21])('两端各升一个整季备用（第二端时间 %i），选主确定且落败主键只出现一次', async secondAt => {
  const common = switchFixture()
  await mergeSnapshot(common)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(20)
  try {
    await relinkWork('w-a', 'a', alternate(2))
    const a = await buildSnapshot()
    await reset()
    await mergeSnapshot(common)
    clock.mockReturnValue(secondAt)
    await relinkWork('w-a', 'a', alternate(3))
    const b = await buildSnapshot()
    const expected = secondAt > 20 ? 'bgm:3' : 'bgm:2'
    const signatures = new Set<string>()
    for (const [local, incoming] of [[a, b], [b, a]]) {
      await reset()
      await mergeSnapshot(local)
      await mergeSnapshot(incoming)
      const result = (await db.seasons.get('a'))!
      expect(primarySourceKey(result)).toBe(expected)
      expect(result.sourceLinks?.map(link => link.key)).toEqual([expected === 'bgm:2' ? 'bgm:3' : 'bgm:2', 'bili:100'])
      expect((await mergeSnapshot(incoming)).updatedSeasons).toBe(0)
      signatures.add(JSON.stringify(result.sourceLinkAt))
    }
    expect(signatures.size).toBe(1)
  } finally {
    clock.mockRestore()
  }
})

it.each([true, false])('旧快照仅在双方有整季互证时拼接，分篇及同号跨源不作证据（整季 %s）', async whole => {
  const old = entry('a', 3), newer = entry('a', 3)
  Object.assign(old.seasons[0], { sourceLinks: [{ key: 'bgm:42', title: '同名' }, { key: 'iqiyi:8', title: '旧主关联' }] })
  Object.assign(newer.seasons[0], { source: 'bgm', updatedAt: 20,
    sourceLinks: [{ key: 'bili:42', title: '同名', ...(whole ? {} : { start: 1, end: 6 }) }] })
  if (!whole) {
    // 两端独立写入的整数时间碰巧相同，既不是关联凭证，也不能用来补足分篇证据。
    old.seasons[0].sourceLinkAt = { 'bgm:42': 10, 'iqiyi:8': 10 }
    newer.seasons[0].sourceLinkAt = { 'bili:42': 10, 'bgm:42': 10 }
  }
  for (const [local, incoming] of [[old, newer], [newer, old]]) {
    await reset()
    await mergeSnapshot(local)
    await mergeSnapshot(incoming)
    const result = (await db.seasons.get('a'))!
    expect(primarySourceKey(result)).toBe('bgm:42')
    expect(result.sourceLinks?.map(link => link.key)).toEqual(whole ? ['bili:42', 'iqiyi:8'] : ['bili:42'])
  }
})

it('未验证同内容的换绑不带入旧主解除记录，相同数字的跨源独立记录也不改挂', async () => {
  const old = entry('a')
  Object.assign(old.seasons[0], { sourceLinks: [], sourceLinkAt: { 'iqiyi:9': 12 } })
  const independent = entry('b', 2)
  await mergeSnapshot(old)
  await mergeSnapshot(independent)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(20)
  try {
    await relinkWork('w-a', 'a', { ...alternate(42), title: '完全不同的作品' })
    const rebound = await buildSnapshot()
    for (const [local, incoming] of [[rebound, old], [old, rebound]]) {
      await reset()
      await mergeSnapshot(local)
      await mergeSnapshot(incoming)
      const result = (await db.seasons.get('a'))!
      expect(primarySourceKey(result)).toBe('bgm:42')
      expect(result.sourceLinks).toEqual([])
      expect(result.sourceLinkAt).toBeUndefined()
      expect(await db.seasons.get('b')).toEqual(independent.seasons[0])
      expect(await db.logs.toArray()).toEqual(independent.logs)
    }
  } finally {
    clock.mockRestore()
  }
})

it('聚合数字 ID 相同但完整主键不同，不能据此携带旧关联', async () => {
  const old = entry('a', 3)
  Object.assign(old.seasons[0], { source: 'iqiyi', pageUrl: null,
    sourceLinks: [{ key: 'bgm:2', title: '原版关联' }], sourceLinkAt: { 'bgm:2': 10 } })
  await mergeSnapshot(old)
  const candidate = { ...alternate(42), source: 'iqiyi' as const, pageUrl: 'https://v.qq.com/x/cover/abcde123.html' }
  await expect(relinkWork('w-a', 'a', candidate)).rejects.toThrow('已有备用来源')
  expect(await db.seasons.get('a')).toEqual(old.seasons[0])
})
