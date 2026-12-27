import test from 'node:test'
import assert from 'node:assert/strict'
import { withMediaServer } from '../scripts/media-lab/service.mjs'
import { sliceSince, validMediaShelf } from './sync-snapshot.mjs'
import { checkedJournal, mergeJournal, validJournalVersion } from '../shared/journal.mjs'

const row = (patch = {}) => ({
  id: 'media_abcdef', kind: 'novel', title: '测试作品', year: '', author: '', edition: '', region: '', sourceRef: '',
  position: { unit: '章', number: 3, volume: '', chapter: '', page: 0, part: '', done: false },
  progressAt: 30, updatedAt: 10, deletedAt: 0, restoredAt: 0, linksAt: 20,
  links: [{ level: 'info', label: '资料页', url: 'https://bgm.tv/subject/123' }], ...patch,
})

test('增量拉取包含书架进度、入口修改和删除恢复记录', () => {
  const old = row({ id: 'media_oldold', progressAt: 5, updatedAt: 5, linksAt: 5 })
  const changedProgress = row({ id: 'media_newnew', progressAt: 30 })
  const changedLink = row({ id: 'media_linked', progressAt: 5, linksAt: 31 })
  const removed = row({ id: 'media_removed', progressAt: 5, deletedAt: 32 })
  const restored = row({ id: 'media_restore', progressAt: 5, restoredAt: 33 })
  const result = sliceSince({ works: [], seasons: [], logs: [], mediaShelf: [old, changedProgress, changedLink, removed, restored] }, 20)
  assert.deepEqual(result.mediaShelf.map(item => item.id), ['media_newnew', 'media_linked', 'media_removed', 'media_restore'])
})

test('服务端接受合法书架记录并拒绝结构损坏、重复 id 与私人链接字段', () => {
  assert.equal(validMediaShelf([row()]), true)
  assert.equal(validMediaShelf([{ ...row(), progressAt: '30' }]), false)
  assert.equal(validMediaShelf([row(), row()]), false)
  assert.equal(validMediaShelf([{ ...row(), bookmarks: [{ name: '私站', url: 'https://private.example' }] }]), false)
  assert.equal(validMediaShelf([{ ...row(), links: [{ level: 'work', label: '跳转', url: 'javascript:alert(1)' }] }]), false)
})

const legacy = { app: 'anime-log', version: 1, exportedAt: 1, works: [], seasons: [], logs: [], graves: [] }

function syncEndpoint(base, key) {
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
  return async (action, payload = {}, expected = 200, label = action) => {
    const r = await fetch(`${base}/api/sync/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, ...payload }), redirect: 'error', signal: AbortSignal.timeout(5000) })
    const json = await r.json()
    assert.ok([expected].flat().includes(r.status), `${label}：期望 ${expected}，实际 ${r.status} ${JSON.stringify(json)}`)
    assert.equal(json.ok, r.ok, label)
    return json
  }
}

test('真实 HTTP：双端推拉、字段冲突、过期重试、解绑与删除不复活、老端全推保留书架', { timeout: 30000 }, async () => {
  await withMediaServer(async base => {
    const post = syncEndpoint(base, 'media-smoke-only')
    const push = (baseRev, mediaShelf, since = 0, status) => post('push', { baseRev, data: { ...legacy, mediaShelf }, since }, status)
    const pull = (since = 0) => post('pull', { since })
    const old = row(), other = row({ id: 'media_other000', title: '同名不同版', edition: '其他版' })
    assert.equal((await push(0, [old, other])).rev, 1)
    const b = await pull()
    assert.deepEqual(b.data.mediaShelf, [old, other])
    const newer = { ...b.data.mediaShelf[0], position: { ...old.position, number: 9 }, progressAt: 44, linksAt: 45, links: [], deletedAt: 46 }
    await push(1, [newer], 30)
    await push(1, [old], 30, 409)
    await push(2, [{ ...old, title: '补全书名', updatedAt: 48 }], 30)
    const partial = await pull(40)
    assert.equal(partial.partial, true)
    assert.deepEqual(partial.data.mediaShelf, [{ ...newer, title: '补全书名', updatedAt: 48 }])
    await push(3, undefined) // 不认识新表的旧客户端
    assert.deepEqual((await pull()).data.mediaShelf, [...partial.data.mediaShelf, other])
    await push(4, [{ ...old, restoredAt: 50 }], 48)
    await push(5, [newer])
    assert.deepEqual((await pull(49)).data.mediaShelf, [{ ...partial.data.mediaShelf[0], restoredAt: 50 }])
    assert.equal((await post('pull', { rev: 6 })).unchanged, true)
    for (const invalid of [null, [{ ...old, sourceRef: 'bgm:subject:123' }], [{ ...old, bookmarks: [] }],
      [{ ...old, position: { ...old.position, url: 'https://private.example/work' } }],
      [{ ...old, links: [{ level: 'work', url: 'https://private.example/work', label: '不应上传' }] }],
      [{ ...old, position: { ...old.position, unit: '话' } }]]) await push(6, invalid, 0, 400)
    assert.equal((await pull()).rev, 6)
  })
})

const original = {
  id: 'event_1', recordId: row().id, before: { ...row().position, number: 0 }, after: row().position,
  occurredAt: 5, updatedAt: 30, // 旧补记：发生在 5，实际录入在 30，没有 recordedAt
}
const correction = { ...original, occurredAt: 9, recordedAt: 30, updatedAt: 40 }
const undo = { id: 'event_2', recordId: original.recordId, undoOf: original.id, before: original.after, after: original.before,
  occurredAt: 50, updatedAt: 50 }
const relation = { id: 'rel_1', from: 'season:abc', to: `record:${row().id}`, source: 'user', kind: 'adaptation',
  status: 'confirmed', evidence: '本人确认', updatedAt: 18 }
const state = { id: original.recordId, release: 'ongoing', intent: 'doing', updatedAt: 19 }
const plan = { id: 'plan_1', target: relation.to, day: '2026-12-26', updatedAt: 20 }
const journal = (patch = {}) => ({ relations: [], recordEvents: [], recordStates: [], personalPlans: [], ...patch })
const initial = journal({ relations: [relation], recordEvents: [original], recordStates: [state], personalPlans: [plan] })
const v2 = data => ({ ...legacy, version: 2, journal: data })

// 失败不能推进版本或部分写入，核对服务实际回读的整份快照（含 savedAt 和 rev）。
async function rejected(post, stored, label, payload, status = 400) {
  const response = await post('push', { baseRev: stored.rev, ...payload }, status, label)
  if (status === 409) {
    assert.equal(response.code, 'conflict')
    assert.equal(response.rev, stored.rev)
  }
  assert.deepEqual(await post('pull'), stored, label)
  return response.error
}

test('个人事件：已知撤销要同版、前后互换且不能再撤销；孤立增量与原记录任一先到都要复核', () => {
  const events = (...recordEvents) => journal({ recordEvents })
  const reverse = { ...undo, before: Object.fromEntries(Object.entries(undo.before).reverse()) }
  assert.doesNotThrow(() => checkedJournal(events(reverse, original)))
  assert.deepEqual(mergeJournal(events(reverse), events(original)), events(original, undo))
  for (const bad of [{ ...undo, recordId: 'media_other01' }, { ...undo, before: original.before },
    { ...undo, after: original.after }, { ...undo, after: { ...undo.after, page: 1 } }]) {
    assert.doesNotThrow(() => checkedJournal(events(bad)))
    assert.throws(() => checkedJournal(events(bad, original)), /撤销/)
    assert.throws(() => mergeJournal(events(bad), events(original)), /撤销/)
    assert.throws(() => mergeJournal(events(original), events(bad)), /撤销/)
  }
  const chained = { ...original, id: 'event_3', undoOf: undo.id }
  assert.throws(() => checkedJournal(events(original, undo, chained)), /撤销/)
  assert.throws(() => mergeJournal(events(original, undo), events(chained)), /撤销/)
})

test('真实 HTTP：v2 同 ID 不可改写进度、版本、撤销指向和实际录入时间，失败不改 rev', { timeout: 30000 }, async () => {
  await withMediaServer(async base => {
    const post = syncEndpoint(base, 'journal-event-test')
    await post('push', { baseRev: 0, data: v2(initial) })
    const stored = await post('pull')
    assert.equal(stored.rev, 1)
    const edits = [
      ['更早的版本偷改 before', { ...original, before: { ...original.before, number: 1 }, updatedAt: 29 }],
      ['日期修正夹带 before', { ...correction, before: { ...original.before, number: 1 } }],
      ['日期修正夹带 after', { ...correction, after: { ...original.after, chapter: '其他章' } }],
      ['伪装成撤销', { ...correction, undoOf: 'event_missing' }],
      ['更换版本', { ...correction, recordId: 'media_other01' }],
      ['篡改实际写入时间', { ...correction, recordedAt: 31 }],
      ['用发生时间冒充写入时间', { ...correction, recordedAt: original.occurredAt }],
      ['改日期但未保留写入时间', { ...correction, recordedAt: undefined }],
      ['同刻删除夹带修改', { ...original, deletedAt: 30, after: original.before }],
      ['更新墓碑夹带修改', { ...correction, deletedAt: 40, before: original.after }],
    ]
    for (const [label, edit] of edits) {
      await rejected(post, stored, label, { data: v2(journal({ recordEvents: [edit] })) })
    }
    // 删除与修订都不抹掉录入时间；重放未补 recordedAt 的原版也不能复活。
    const tombstone = { ...correction, deletedAt: 60, updatedAt: 60 }
    await post('push', { baseRev: 1, since: 30, data: v2(journal({ recordEvents: [tombstone] })) })
    await post('push', { baseRev: 2, data: v2(initial) })
    const after = await post('pull')
    assert.equal(after.rev, 3)
    assert.deepEqual(after.data.journal, { ...initial, recordEvents: [tombstone] })
    await rejected(post, after, '旧版本篡改原事件', { data: v2(journal({ recordEvents: [{ ...correction, after: original.before }] })) })
  })
})

test('真实 HTTP：A/B 双端 v2 四表全量、改日期、孤立撤销、重复投递与旧快照重放', { timeout: 30000 }, async () => {
  await withMediaServer(async base => {
    const a = syncEndpoint(base, 'journal-two-clients'), b = syncEndpoint(base, 'journal-two-clients')
    const empty = await a('pull')
    assert.equal(empty.snapshotVersion, 2)
    assert.equal(empty.data, null)
    assert.equal(empty.rev, 0)
    const full = { ...v2(initial), mediaShelf: [row()] }
    assert.equal((await a('push', { baseRev: 0, data: full })).rev, 1)
    const first = await b('pull')
    assert.equal(first.rev, 1)
    assert.equal(first.data.version, 2)
    assert.deepEqual(first.data.journal, initial)
    assert.deepEqual(first.data.mediaShelf, full.mediaShelf)

    const held = { ...state, intent: 'hold', updatedAt: 41 }
    const cancelled = { ...plan, updatedAt: 42, deletedAt: 42 }
    const edits = journal({ recordEvents: [correction], recordStates: [held], personalPlans: [cancelled] })
    const pushB = { baseRev: first.rev, data: v2(edits), since: 30 }
    assert.equal((await b('push', pushB)).rev, 2)
    const second = await a('pull', { since: 30, rev: 1 })
    assert.equal(second.partial, true)
    assert.equal(second.rev, 2)
    assert.deepEqual(second.data.mediaShelf, [])
    assert.deepEqual(second.data.journal, edits)
    const localA = mergeJournal(initial, second.data.journal)
    assert.deepEqual(localA, { ...edits, relations: [relation] })
    await rejected(b, await a('pull'), '丢失响应后以旧 rev 重试', pushB, 409)

    const removed = { ...relation, updatedAt: 51, deletedAt: 51 }
    const reverted = row({ position: undo.after, progressAt: 50 })
    const delta = journal({ relations: [removed], recordEvents: [undo] })
    const pushA = { baseRev: second.rev, since: 42, data: { ...v2(delta), mediaShelf: [reverted] } }
    assert.equal((await a('push', pushA)).rev, 3)
    const third = await b('pull', { since: 42 })
    assert.equal(third.partial, true)
    assert.equal(third.data.version, 2)
    assert.deepEqual(third.data.journal, delta)
    assert.deepEqual(third.data.mediaShelf, [reverted])
    const expected = { ...edits, recordEvents: [correction, undo], relations: [removed] }
    const localB = mergeJournal(mergeJournal(first.data.journal, edits), third.data.journal)
    assert.deepEqual(localB, expected)
    assert.deepEqual(mergeJournal(localA, delta), localB)
    assert.deepEqual(mergeJournal(localB, third.data.journal), localB)

    // 以最新 rev 重投是一次成功写入，记录仍各一份；全量旧副本也不能复活已删除的行。
    assert.equal((await a('push', { ...pushA, baseRev: third.rev })).rev, 4)
    assert.deepEqual((await b('pull')).data.journal, expected)
    assert.equal((await b('push', { baseRev: 4, data: full })).rev, 5)
    const final = await a('pull')
    assert.deepEqual(final.data.journal, expected)
    assert.deepEqual(final.data.mediaShelf, [reverted])
    assert.deepEqual((await b('pull', { since: 51 })).data.journal, journal())
    const unchanged = await a('pull', { rev: 5 })
    assert.equal(unchanged.unchanged, true)
    assert.equal(unchanged.data, null)
    assert.equal(unchanged.rev, 5)
  })
})

test('真实 HTTP：v1 升级后拒绝旧端覆盖、同刻冲突、跨增量无效撤销和隐私字段，逐次核对 rev 与内容', { timeout: 30000 }, async () => {
  await withMediaServer(async base => {
    const post = syncEndpoint(base, 'journal-reject-test')
    assert.equal(validJournalVersion({ ...legacy, version: undefined }), true)
    await rejected(post, await post('pull'), 'v1 顶层不继承私有字段', { data: { ...legacy, bookmarks: [] } })
    assert.equal((await post('push', { baseRev: 0, data: legacy })).rev, 1)
    assert.equal((await post('push', { baseRev: 1, since: 1, data: v2(initial) })).rev, 2)
    const stored = await post('pull')
    assert.equal(stored.data.version, 2)
    assert.deepEqual(stored.data.journal, initial)
    for (const since of [0, 30]) {
      const error = await rejected(post, stored, '旧端 v1', { data: legacy, since })
      assert.match(error, /升级/)
    }
    await rejected(post, stored, 'v1 夹带 journal', { data: { ...legacy, journal: initial } })
    await rejected(post, stored, 'v2 缺少 journal', { data: { ...legacy, version: 2 } })
    const fail = (label, patch) => rejected(post, stored, label, { since: 1, data: v2(journal(patch)) })
    await fail('同时改意愿', { recordStates: [{ ...state, intent: 'drop' }], recordEvents: [correction] })
    await fail('同时改关系', { relations: [{ ...relation, status: 'ignored' }] })
    await fail('同时改日程', { personalPlans: [{ ...plan, day: '2026-12-27' }] })
    await fail('同时改发生日期', { recordEvents: [{ ...original, occurredAt: 6 }] })
    await fail('同批事件重复', { recordEvents: [original, original] })
    await fail('同批撤销错误', { recordEvents: [original, { ...undo, after: undo.before }] })
    for (const patch of [{ recordId: 'media_other01' }, { before: original.before }, { after: original.after }]) {
      await fail('合并后才能确定的无效撤销', { recordEvents: [{ ...undo, ...patch }], relations: [{ ...relation, updatedAt: 51 }] })
    }
    await fail('不传查询缓存', { searchCache: [] })
    await fail('不传私人书签', { bookmarks: [] })
    await fail('不传 AI 对话', { recordStates: [{ ...state, context: '私有上下文' }] })
    await fail('不传计划附带链接', { personalPlans: [{ ...plan, url: 'https://private.invalid' }] })
    await fail('不传进度嵌套字段', { recordEvents: [{ ...undo, after: { ...undo.after, bookmark: '私有' } }] })
    for (const extra of [{ source: 'public' }, { evidence: 'https://private.invalid' }, { scope: 'www.private.invalid' }]) {
      await fail('不传缓存关系或私人链接', { relations: [{ ...relation, ...extra, updatedAt: 52 }] })
    }
    await rejected(post, stored, '快照顶层不传私人书签', { data: { ...v2(initial), bookmarks: ['私有'] } })

    // 所有拒绝之后，仍能从原 rev 正常提交并撤销；随后不得改变或删除 undoOf。
    await post('push', { baseRev: stored.rev, since: 30, data: v2(journal({ recordEvents: [undo] })) })
    const withUndo = await post('pull')
    assert.equal(withUndo.rev, 3)
    assert.deepEqual(withUndo.data.journal, { ...initial, recordEvents: [original, undo] })
    for (const undoOf of [undefined, 'absent']) {
      const edit = { ...undo, undoOf, recordedAt: 50, updatedAt: 60 }
      await rejected(post, withUndo, '改写撤销指向', { data: v2(journal({ recordEvents: [edit] })) })
    }
    const chained = { ...original, id: 'event_3', undoOf: undo.id, updatedAt: 61 }
    await rejected(post, withUndo, '撤销的撤销', { since: 50, data: v2(journal({ recordEvents: [chained] })) })
  })
})

test('个人事件：再次改日期与撤销日期保留实际写入时间，同刻删除优先且不能改写已补的时间', () => {
  const events = event => journal({ recordEvents: [event] })
  const restored = { ...correction, occurredAt: original.occurredAt, updatedAt: 53 }
  const deleted = { ...restored, deletedAt: 53 }
  assert.deepEqual(mergeJournal(events(correction), events(restored)), events(restored))
  assert.deepEqual(mergeJournal(events(restored), events(deleted)), events(deleted))
  assert.deepEqual(mergeJournal(events(deleted), events(restored)), events(deleted))
  for (const recordedAt of [undefined, 31]) {
    assert.throws(() => mergeJournal(events(correction), events({ ...restored, recordedAt })), /录入时间/)
  }
  assert.throws(() => mergeJournal(events(correction), events({ ...deleted, recordedAt: 31 })), /录入时间/)
})

test('真实 HTTP：同一 rev 并发推送只有一端成功，另一端重拉后合并，不覆盖对方', { timeout: 30000 }, async () => {
  await withMediaServer(async base => {
    const clients = [syncEndpoint(base, 'journal-race'), syncEndpoint(base, 'journal-race')]
    const seed = await clients[0]('push', { baseRev: 0, data: v2(initial) })
    const changes = [{ recordStates: [{ ...state, intent: 'hold', updatedAt: 43 }] },
      { personalPlans: [{ ...plan, day: '2026-12-27', updatedAt: 44 }] }]
    const pushes = changes.map(change => ({ baseRev: seed.rev, since: 30, data: v2(journal(change)) }))
    const responses = await Promise.all(clients.map((post, i) => post('push', pushes[i], [200, 409])))
    assert.equal(responses.filter(r => r.ok).length, 1)
    const winner = responses.findIndex(r => r.ok), loser = 1 - winner
    assert.equal(responses[loser].code, 'conflict')
    assert.deepEqual(responses.map(r => r.rev), [2, 2])
    const current = await clients[loser]('pull')
    assert.equal(current.rev, 2)
    assert.deepEqual(current.data.journal, { ...initial, ...changes[winner] })
    const retry = await clients[loser]('push', { ...pushes[loser], baseRev: current.rev })
    assert.equal(retry.rev, 3)
    const final = await clients[winner]('pull')
    assert.deepEqual(final.data.journal, { ...initial, ...changes[0], ...changes[1] })
  })
})
