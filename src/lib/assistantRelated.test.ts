import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bgmCache } from '@/lib/bgmCache'
import { relatedSeries } from './assistantRelated'
import { emptyRelatedCatalog, fetchRelatedPage, readRelatedCatalog, type RelatedLink } from './assistantRelatedCatalog'
import type { SeasonRow } from '@/types'

const now = Date.parse('2026-12-23T11:00:00+08:00')
const day = 86_400_000
const work: SeasonRow['work'] = { id: 'w', title: '星河之旅', titleOriginal: null, aliases: [], type: 'tv', coverUrl: null, coverSeed: 'a',
  biliSeasonId: null, bgmId: null, pinned: false, deletedAt: null, yearSeason: null, createdAt: now, updatedAt: now }
function record(id: number, title: string, n = 1, patch: Partial<SeasonRow['season']> = {}): SeasonRow {
  return { work, multi: true, season: { id: `s${id}`, workId: work.id, order: n, label: `第 ${n} 季`, sourceTitle: title,
    source: 'bgm', sourceId: id, kind: 'main', totalEps: null, airedEps: null, watchedEps: 0, status: 'wish', prevStatus: null,
    startedAt: null, finishedAt: null, lastWatchedAt: null, updatedAt: now, ...patch } }
}
const first = record(10, '星河之旅 第一季', 1, { status: 'done', watchedEps: 12 })
const second = record(20, '星河之旅 第二季', 2)
const sequel: RelatedLink = { id: 20, title: second.season.sourceTitle!, relation: '续集' }
function fixtures(links = [sequel], fetchedAt = now) {
  const catalog = emptyRelatedCatalog()
  catalog.pages.set(10, { id: 10, fetchedAt, links, incomplete: false })
  return catalog
}
const saved = new Map<string, string>()
beforeEach(() => {
  saved.clear()
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all([bgmCache.subjects.clear(), bgmCache.browse.clear(), bgmCache.calendars.clear()])
})

describe('F05 系列与建议顺序', () => {
  it('同名的番外、总集篇、剧场版不占季号，不把第三季直接接到第一季', () => {
    const reports = relatedSeries([first, record(21, '星河之旅 第二季', 2, { kind: 'extra' }),
      record(22, '星河之旅 第二季 总集篇', 2), record(23, '星河之旅 第二季 剧场版', 2), record(30, '星河之旅 第三季', 3)],
    '正传和番外按什么顺序看？', emptyRelatedCatalog(), now)
    expect(reports[0].entries.map(e => e.kind).sort()).toEqual(['正传', '番外', '总集篇', '独立作品', '正传'].sort())
    expect(reports[0].steps).toEqual([])
  })
  it('分篇只按同季分篇编号相连，不能代替整个季度', () => {
    const a = record(21, '星河之旅 第二季 Part 1', 2)
    const b = record(22, '星河之旅 第二季 Part 2', 2)
    const report = relatedSeries([b, first, a], '《星河之旅》顺序', emptyRelatedCatalog(), now)[0]
    expect(report.steps.map(s => [s.from.bgm, s.to.bgm, s.reason])).toEqual([[21, 22, '同季明确分篇编号']])
    expect(report.entries.filter(e => e.kind === '分篇')).toHaveLength(2)
  })
  it('真实日期顺序与建议前置顺序分列。过期日期不用，只有实播证据才称已开播', () => {
    const catalog = fixtures([{ id: 8, title: '星河起点', relation: '前传' }, sequel])
    const card = { title: '星河之旅', platform: 'TV', aired: true, fetchedAt: now, expiresAt: now + day }
    catalog.cards.set(8, { ...card, id: 8, date: '2025-10-01' })
    catalog.cards.set(10, { ...card, id: 10, date: '2023-01-03' })
    catalog.cards.set(20, { ...card, id: 20, date: '2027-01-03', aired: false })
    const report = relatedSeries([first], '顺序', catalog, now)[0]
    expect(report.entries.map(e => [e.bgm, e.status])).toEqual([[10, '已开播'], [8, '已开播'], [20, '已公布排期']])
    expect(report.steps.map(s => [s.from.bgm, s.to.bgm])).toEqual([[8, 10], [10, 20]])
    const old = relatedSeries([first], '顺序', catalog, now + day)[0]
    expect(old.entries.every(e => !e.date && !e.searchTitle)).toBe(true)
    expect(old.steps).toEqual([])
    expect(old.gaps).toEqual([])
    expect(old.warnings.join('')).toContain('已过期')
  })
  it('循环、同一条目冲突关系均不强行给出顺序', () => {
    const catalog = fixtures([{ ...sequel, relation: '前传' }])
    const cyclic = relatedSeries([first, second], '顺序', catalog, now)[0]
    expect(cyclic.steps).toEqual([])
    expect(cyclic.warnings.join('')).toContain('冲突')
    const conflicting = relatedSeries([first], '顺序', fixtures([sequel, { ...sequel, relation: '番外篇' }]), now)[0]
    expect(conflicting.gaps).toEqual([])
    expect(conflicting.entries.find(e => e.bgm === 20)?.searchTitle).toBeUndefined()
  })
})

describe('F06 续作查漏和来源身份', () => {
  it('按第一季看过筛选，只有明确关系才是候选，按传入范围复核，收录后不再提示缺项', () => {
    const prompt = '第一季看过，哪些还有下一季没收录？'
    const other = record(70, '星空 第一季')
    other.work = { ...work, id: 'x', title: '星空' }; other.season.workId = 'x'
    const result = relatedSeries([first, other], prompt, fixtures(), now)
    expect(result).toHaveLength(1)
    expect(result[0].gaps.map(e => e.searchTitle)).toEqual([sequel.title])
    const owned = relatedSeries([first, second], prompt, fixtures(), now)[0]
    expect(owned.gaps).toEqual([])
    expect(owned.entries.filter(e => e.row)).toHaveLength(2)
    expect(relatedSeries([first], '《别的作品》续作', fixtures(), now)).toEqual([])
    expect(relatedSeries([{ ...first, work: { ...work, deletedAt: now } }], prompt, fixtures(), now)).toEqual([])
  })
  it('整季已关联、部分区间、重复 ID、异平台同数字与仅作品级 ID 分开处理', () => {
    const linked = record(31, '另一译名', 2, { source: 'bili', sourceId: 20, sourceLinks: [{ key: 'bgm:20', title: '目录标题' }] })
    const report = relatedSeries([first, linked], '查漏', fixtures(), now)[0]
    expect(report.gaps).toEqual([])
    expect(report.anchors.map(a => a.id)).toEqual([10, 20])
    const duplicate = relatedSeries([first, second, linked], '查漏', fixtures(), now)[0]
    expect(duplicate.anchors.map(a => a.id)).toEqual([10])
    expect(duplicate.gaps).toEqual([])
    linked.season.sourceLinks![0].start = 1; linked.season.sourceLinks![0].end = 4
    const partial = relatedSeries([first, linked], '查漏', fixtures(), now)[0]
    expect(partial.gaps).toEqual([])
    expect(partial.entries.find(e => e.bgm === 20)?.match).toBe('待核实')
    linked.season.sourceLinks = []; linked.work = { ...work, bgmId: 10 }
    expect(relatedSeries([linked], '查漏', fixtures(), now)[0].anchors).toEqual([])
    expect(relatedSeries([first, linked], '查漏', fixtures(), now)[0].gaps[0].bgm).toBe(20)
  })
  it('只借现有发现页目录和本机停更缓存，不外查；同名仅列为待核实，不传简介与分集标题', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    const card = { id: 20, title: sequel.title, date: '2026-12-12', cover: null, score: null, totalEps: null, platform: 'TV',
      tags: [], rank: null, collection: null, summary: '隐藏的剧情' }
    await bgmCache.browse.put({ key: 'browse', total: 1, fetchedAt: now, items: [card] })
    await bgmCache.subjects.put({ id: 10, fetchedAt: now, subject: { ...card, id: 10, title: '星河之旅', airedEps: 1,
      episodes: [{ no: 9, title: '未看集标题' }] } })
    const base = record(10, first.season.sourceTitle!, 1, { sourceLinks: [{ key: 'tencent:aaa', title: '第一季' }] })
    saved.set('anime-log-schedule-tencent', JSON.stringify({ fetchedAt: now, items: [], notices: [
      { id: 'aaa', source: 'tencent', nextDate: '2026-12-26', note: '不应引用文案' }] }))
    const cache = await readRelatedCatalog([base], now)
    const report = relatedSeries([base], '查漏', cache, now)[0]
    expect(fetch).not.toHaveBeenCalled()
    expect(report.entries.find(e => e.bgm === 10)?.status).toContain('计划复播')
    expect(report.entries.find(e => e.bgm === 20)?.match).toBe('待核实')
    expect(report.gaps).toHaveLength(0)
    expect(report.steps).toHaveLength(0)
    expect(JSON.stringify([...cache.cards.values()])).not.toMatch(/隐藏的剧情|未看集标题|不应引用文案/)
    expect((await readRelatedCatalog([base], now + day)).interrupted.size).toBe(0)
  })
})

describe('T09 单个公开 ID 的隔离查询', () => {
  it('未确认、列表、非正整数、ID 已变化、取消均不会发请求', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    for (const id of [0, -2, 3.5, NaN, '10', [10, 20], '10/subjects?private=1']) {
      await expect(fetchRelatedPage(id as number, id as number, new AbortController().signal)).rejects.toThrow('确认')
    }
    await expect(fetchRelatedPage(10, 20, new AbortController().signal)).rejects.toThrow('确认')
    const controller = new AbortController(); controller.abort()
    await expect(fetchRelatedPage(10, 10, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('仅一次 GET，不查二级关系与详情；过滤其他媒介及不明字段，复用本机公开关系需零额外请求', async () => {
    const fetch = vi.fn(async () => Response.json([
      { type: 2, id: 20, name_cn: sequel.title, relation: '续集', summary: '剧透', images: { cover: '不展示封面' } },
      { type: 2, id: 20, name: '译名', relation: '续集' }, { type: 1, id: 30, name: '漫画', relation: '续集' },
      { type: 2, id: 10, name: '自引用', relation: '续集' }, { type: 2, id: 21, name: '无关', relation: '衍生' },
      { type: 2, id: -3, relation: '续集' }, { type: 2, id: 22, name: '附篇', relation: '番外篇' },
    ]))
    vi.stubGlobal('fetch', fetch)
    const { page, saved: stored } = await fetchRelatedPage(10, 10, new AbortController().signal)
    expect(stored).toBe(true)
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://api.bgm.tv/v0/subjects/10/subjects', {
      method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: expect.any(AbortSignal),
    })
    expect(page.links.map(link => link.relation)).toEqual(['续集', '其他关联', '番外篇'])
    expect([...saved.values()].join('')).not.toMatch(/剧透|封面|自引用|漫画|watched|workId|seasonId/)
    const restored = await readRelatedCatalog([first])
    expect(restored.pages.get(10)).toEqual(page)
    expect(relatedSeries([first], '查漏', restored)[0].gaps[0].searchTitle).toBe(sequel.title)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('中途停止、网络失败、无效响应不保存，不静默回退其他服务', async () => {
    const controller = new AbortController()
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(Response.json({ ok: true }))
      .mockImplementationOnce(async () => { controller.abort(); return Response.json([]) })
    vi.stubGlobal('fetch', fetch)
    for (let i = 0; i < 3; ++i) await expect(fetchRelatedPage(10, 10, controller.signal)).rejects.toThrow()
    expect(saved.size).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})
