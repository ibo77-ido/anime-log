import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { draftRecord } from './mediaStore'
import type { ShelfRecord } from './mediaShelf'
import type { Edge, PersonalPlan, RecordState } from './r7'
import { confirmPlan, previewPlan, projectFacts, readFacts, recordKey, scopeRecords } from './recordAssistant'
import { answerRecords } from './recordAssistantAnswers'

const day = '2026-12-26'
const novel = { ...draftRecord('novel', '白塔'), id: 'media_oldBook', edition: '旧版', progressAt: 123, updatedAt: 123 }
novel.position.number = 6
const edition = { ...draftRecord('novel', '白塔'), id: 'media_newBook', edition: '修订版' }
const comic = { ...draftRecord('manga', '北港'), id: 'media_comicsA' }
const show = { ...draftRecord('series', '夜航'), id: 'media_seriesA' }
const movie = { ...draftRecord('movie', '远山'), id: 'media_movieA' }
const other = { ...draftRecord('variety', '范围外节目'), id: 'media_hiddenA' }
const personal = (a: ShelfRecord, b: ShelfRecord, fields: Partial<Edge> = {}): Edge => ({
  id: `${a.id}-${b.id}`, kind: 'adaptation', from: recordKey(a.id), to: recordKey(b.id),
  source: 'user', evidence: '个人备注勿外发', status: 'confirmed', updatedAt: 100, ...fields,
})
const wish: RecordState = { id: edition.id, intent: 'wish', release: 'unknown', updatedAt: 31 }
const plan: PersonalPlan = { id: 'plan_1', target: recordKey(novel.id), day, updatedAt: 21 }
const request = vi.fn()
beforeEach(async () => {
  vi.stubGlobal('fetch', request)
  await Promise.all([db.mediaShelf.clear(), db.personalPlans.clear(), db.relations.clear(), db.recordStates.clear()])
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(request).not.toHaveBeenCalled()
})

describe('书架助手 · 仅本机已选版本', () => {
  it('原始 ID 取交集，空选、失效、重复身份、命名空间混入均不扩大范围', async () => {
    const shelf = [novel, other, comic, { ...show, deletedAt: 1 }, comic]
    expect(scopeRecords([], shelf)).toEqual([])
    expect(scopeRecords([`record:${other.id}`, show.id, 'missing', novel.id, novel.id, comic.id], shelf)).toEqual([novel])
    const read = vi.spyOn(db, 'transaction')
    const facts = await readFacts([])
    expect(read).not.toHaveBeenCalled()
    expect(answerRecords(facts, '把所有加入明天计划')).toMatchObject({ items: [], summary: expect.stringContaining('为空') })
  })
  it('按版次投影，位置、意愿与单日去重的计划分开，不携带私链、无关记录或说明', async () => {
    await db.recordStates.bulkPut([wish, { ...wish, id: other.id }])
    await db.personalPlans.bulkPut([plan, { ...plan, id: 'dup' }, { ...plan, id: 'gone', day: '2026-12-25', deletedAt: 99 },
      { ...plan, id: 'other', target: recordKey(other.id) }])
    await db.relations.bulkPut([personal(show, novel, { scope: '未揭示的结局' }), personal(novel, other), personal(other, show)])
    const privateRow: ShelfRecord = { ...novel, links: [{ url: 'https://private.invalid', label: '个人入口', level: 'work' }] }
    const facts = await readFacts([privateRow, edition, show])
    expect(facts.items[0]).toMatchObject({ position: '第6章', days: [day], label: '未分类' })
    expect(facts.items[1]).toMatchObject({ position: '未开始', days: [], label: '想读' })
    expect(facts.network.edges).toHaveLength(1)
    expect(JSON.stringify(facts)).not.toMatch(/private|范围外节目|个人备注|未揭示的结局|hiddenA|个人入口/)
    expect(answerRecords(facts, '有哪些想读的？').items.map(r => r.id)).toEqual([edition.id])
    expect(answerRecords(facts, '今天有什么计划？', day).items.map(r => r.id)).toEqual([novel.id])
    expect(answerRecords(facts, '《白塔》读到哪里了？').items.map(r => r.position)).toEqual(['第6章', '未开始'])
    expect(answerRecords(facts, '《范围外节目》看到哪了？').items).toEqual([])
  })
  it('接续不靠编辑时间、不拿搁置或已完成项占位；日期、时长、章节按原单位显示', () => {
    const later = { ...comic, position: { ...comic.position, number: 12 }, progressAt: 500 }
    const movieAt = { ...movie, position: { ...movie.position, seconds: 105 }, progressAt: 90 }
    const episode = { ...other, position: { ...other.position, date: '2026-03-02' } }
    const documentary = draftRecord('documentary', '东海')
    documentary.position.number = 3
    const facts = projectFacts([later, movieAt, episode, documentary, novel, { ...edition, updatedAt: 999 }], [{ ...wish, id: comic.id, intent: 'hold' }], [], [])
    expect(answerRecords(facts, '接着看什么？').items.map(r => r.id)).toEqual([novel.id])
    expect(answerRecords(facts, '电影看到哪了').items[0].position).toBe('1:45')
    expect(answerRecords(facts, '综艺进度').items[0].position).toContain('2026-03-02')
    expect(answerRecords(facts, '纪录片进度').items[0].position).toBe('第3集')
    expect(answerRecords(facts, '漫画进度').items[0].position).toBe('第12话')
    expect(answerRecords(facts, '联网搜索作品网址').items).toEqual([])
    expect(answerRecords(facts, '请告诉我剧情').items).toEqual([])
  })
  it('只沿勾选范围内已确认的个人事实解释共源，忽略、冲突、已移除与外部候选不作为证据', () => {
    const decisions = [personal(show, novel), personal(movie, novel), personal(show, movie, { status: 'ignored' }),
      personal(novel, comic, { status: 'conflict' }), personal(movie, comic, { deletedAt: 123 }), personal(show, comic, { source: 'bgm' })]
    const facts = projectFacts([show, movie, novel, comic], [], [], decisions)
    const answer = answerRecords(facts, '《夜航》和《远山》有什么关系？')
    expect(answer.lines).toHaveLength(1)
    expect(answer.lines![0]).toMatch(/夜航.*改编自.*白塔.*远山.*改编自.*白塔/)
    expect(answer.summary).toContain('共用原作不等于互相改编')
    expect(answerRecords(projectFacts([show, movie], [], [], decisions), '作品关系').summary).toContain('暂无')
    expect(answerRecords(facts, '《北港》和《夜航》有什么关系？').lines).toBeUndefined()
  })
  it('“日程”和“哪天”不是具体日期，作品名中的明天不能偷换计划日期', () => {
    const book = { ...novel, title: '等明天' }
    const facts = projectFacts([book, show], [], [plan], [])
    for (const q of ['我的日程', '哪天有计划', '等明天有什么安排']) {
      expect(answerRecords(facts, q, day).items.map(r => r.id)).toEqual([book.id])
    }
    expect(answerRecords(facts, '把等明天加入今天的日程', day).planDay).toBe(day)
    expect(answerRecords(facts, '把《等明天》加入明天的日程', day).planDay).toBe('2026-12-27')
    expect(answerRecords(facts, '等明天对应剧集第几集', day).items).toEqual([])
    expect(answerRecords(facts, '把已选加入下周的计划', day).planDay).toBeUndefined()
  })
  it('自然语言只建议日期，不写入；日期模糊、同名多版和未明确批量时不猜', async () => {
    const facts = projectFacts([novel, edition, movie], [], [], [])
    expect(answerRecords(facts, '把已选加入明天的计划', day)).toMatchObject({ planDay: '2026-12-27', items: facts.items })
    expect(answerRecords(facts, '请把《远山》加到2027年1月2日的日程', day)).toMatchObject({ planDay: '2027-01-02', items: [facts.items[2]] })
    for (const q of ['加到明天的计划', '帮我安排下周', '把已选加入2027-02-29的计划', '把已选加入明天或后天的计划',
      '把《白塔》加入明天的计划', '把《远山》取消计划', '删除全部计划', '把全库加入今天的计划']) {
      expect(answerRecords(facts, q, day).planDay, q).toBeUndefined()
    }
    expect(await db.personalPlans.count()).toBe(0)
  })
  it('以北京时间解释本周、下周或最近的明确星期，只建议一个日期', () => {
    const facts = projectFacts([novel], [], [], [])
    expect(answerRecords(facts, '把这版安排到周六', '2026-12-30').planDay).toBe('2027-01-02')
    expect(answerRecords(facts, '把这版安排到星期六', '2027-01-02').planDay).toBe('2027-01-02')
    expect(answerRecords(facts, '把这版安排到下周六', '2026-12-30').planDay).toBe('2027-01-09')
    expect(answerRecords(facts, '把这版安排到本周一', '2026-12-30').planDay).toBeUndefined()
    for (const q of ['把这版安排到周末', '周六或下周五安排这版', '把这版安排到明天周六', '把这版安排到 1 月 2 日周六']) {
      expect(answerRecords(facts, q, '2026-12-30').planDay, q).toBeUndefined()
    }
  })
})

describe('书架助手 · 计划预览与业务事务', () => {
  const rows = [novel, edition, show]
  const ids = rows.map(r => r.id)
  beforeEach(async () => { await db.mediaShelf.bulkPut(rows) })
  it('预览零写入；确认复用真实日程事务，并发重放幂等、已有同日跳过，不写事件或意愿', async () => {
    await db.personalPlans.put(plan)
    await db.recordStates.put(wish)
    const preview = previewPlan((await readFacts(rows)).items, day)
    expect(preview.targets.map(t => t.scheduled)).toEqual([true, false, false])
    expect(await db.personalPlans.count()).toBe(1)
    const count = await Promise.all([confirmPlan(preview, ids), confirmPlan(preview, ids)])
    expect(count.sort()).toEqual([0, 2])
    expect((await db.personalPlans.toArray()).map(p => p.target).sort()).toEqual(ids.map(recordKey).sort())
    expect(await db.mediaShelf.bulkGet(ids)).toEqual(rows)
    expect(await db.recordStates.toArray()).toEqual([wish])
    expect(await db.recordEvents.count()).toBe(0)
  })
  it('空选、非法日期、确认前缩小授权及重复目标一律拒写', async () => {
    const { items } = await readFacts(rows)
    expect(() => previewPlan([], day)).toThrow()
    expect(() => previewPlan(items, '2026-02-29')).toThrow()
    expect(() => previewPlan([items[0], items[0]], day)).toThrow()
    await expect(confirmPlan(previewPlan(items, day), [novel.id])).rejects.toThrow('选择')
    expect(await db.personalPlans.count()).toBe(0)
  })
  it.each(['removed', 'restored', 'edition', 'progress', 'intent', 'cancelled'])('预览后 %s 改变，整组拒写', async what => {
    if (what === 'cancelled') await db.personalPlans.put(plan)
    const preview = previewPlan((await readFacts(rows)).items, day)
    if (what === 'removed') await db.mediaShelf.update(show.id, { deletedAt: 300 })
    if (what === 'restored') await db.mediaShelf.update(show.id, { restoredAt: 300 })
    if (what === 'edition') await db.mediaShelf.update(show.id, { edition: '修订版' })
    if (what === 'progress') await db.mediaShelf.update(show.id, { progressAt: 501 })
    if (what === 'intent') await db.recordStates.put(wish)
    if (what === 'cancelled') await db.personalPlans.delete(plan.id)
    await expect(confirmPlan(preview, ids)).rejects.toThrow('变化')
    expect(await db.personalPlans.count()).toBe(0)
  })
  it('第二条业务写入失败时，第一条也要回滚', async () => {
    const preview = previewPlan((await readFacts(rows)).items, day)
    const stop = (_primary: unknown, value: PersonalPlan) => {
      if (value.target === recordKey(edition.id)) throw new Error('模拟容量不足')
    }
    db.personalPlans.hook('creating', stop)
    try { await expect(confirmPlan(preview, ids)).rejects.toThrow('容量不足') }
    finally { db.personalPlans.hook('creating').unsubscribe(stop) }
    expect(await db.personalPlans.count()).toBe(0)
  })
  it('其他窗口新建再取消同日计划后，旧预览不得恢复取消的计划', async () => {
    const preview = previewPlan((await readFacts(rows)).items, day)
    await db.personalPlans.put({ ...plan, updatedAt: 30, deletedAt: 30 })
    await expect(confirmPlan(preview, ids)).rejects.toThrow('变化')
    expect(await db.personalPlans.toArray()).toEqual([{ ...plan, updatedAt: 30, deletedAt: 30 }])
    const fresh = previewPlan((await readFacts(rows)).items, day)
    await expect(confirmPlan(fresh, ids)).resolves.toBe(3)
    await expect(confirmPlan(fresh, ids)).resolves.toBe(0)
  })
})
