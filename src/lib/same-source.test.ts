import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { diagnose } from '@/lib/doctor'
import { planAppend } from '@/lib/reviewPlan'
import { appendSeasons, findMissingSeasons, previewRelink, relinkSeries, searchSeries } from '@/lib/series'
import { homeSourceOf, mixedSourcesOf } from '@/lib/source'
import type { BiliItem } from '@/types'

/**
 * 一个系列应该共用一个源。
 *
 * 用户的原话：「一般来说同一系列的作品应该都得用同一个源，这肯定是能搜到的，
 * 对应的数据也应该不会出错；如果出现那种同一系列的作品无法在同一个源中找到，
 * 你得做好标记，以后的数据不能乱。」
 *
 * 这里钉死三件事：
 *   1. 补季先去作品自己那家找，别一上来就搜 B 站
 *   2. 那家真没有，才允许混，并且必须**报告**混了哪几条
 *   3. 混过的作品体检里看得见（只标记，不自动动数据）
 */

type Item = BiliItem

const item = (
  seasonId: number,
  title: string,
  source: 'bili' | 'bgm' = 'bgm'
): Item => ({
  seasonId,
  source,
  title,
  cover: null,
  indexShow: '',
  totalEps: 26,
  airedEps: null,
  type: 'tv',
  styles: '',
  yearSeason: null,
  episodes: [{ no: 1, title: '第一话' }],
})

/** 按路径给结果，顺便记下都问过谁 */
function mockApi(map: Record<string, Item[] | null>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', (async (url: string) => {
    const u = String(url)
    calls.push(u)
    const path = u.split('?')[0]
    if (!(path in map)) return { json: async () => ({ ok: false }) }
    const items = map[path]
    if (items === null) return { json: async () => ({ ok: false, error: '搜不到' }) }
    return { json: async () => ({ ok: true, items }) }
  }) as never)
  return calls
}

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('作品的源归属', () => {
  it('按「有条目 id 的季」投票，没 id 的季不参与', () => {
    expect(
      homeSourceOf([
        { source: 'bgm', sourceId: 1 },
        { source: 'bgm', sourceId: 2 },
        { source: 'bili', sourceId: 3 },
        // 手动加的季：既没有 sourceId 也没有 biliSeasonId
        { source: 'bili', sourceId: null },
      ])
    ).toBe('bgm')
  })

  it('一条 id 都没有时返回 null（还没定源，不是「定成了 B 站」）', () => {
    expect(homeSourceOf([{ source: 'bili', sourceId: null }])).toBeNull()
    expect(homeSourceOf([])).toBeNull()
  })

  it('老数据只有 biliSeasonId 也算数', () => {
    expect(homeSourceOf([{ biliSeasonId: 26801 }])).toBe('bili')
  })

  it('mixedSourcesOf 只数有 id 的季，>1 就是混了', () => {
    expect(mixedSourcesOf([{ source: 'bgm', sourceId: 1 }, { source: 'bili', sourceId: 2 }])).toEqual(
      ['bgm', 'bili']
    )
    expect(
      mixedSourcesOf([{ source: 'bgm', sourceId: 1 }, { source: 'bili', sourceId: null }])
    ).toEqual(['bgm'])
  })
})

describe('补季：先去作品自己那家找', () => {
  it('从腾讯原平台补季，不让已收录条目、其他作品或 B 站版本混入', async () => {
    const pageUrl = 'https://v.qq.com/x/cover/testfirst.html'
    const { work } = await createWork({ title: '银河邮局', source: 'iqiyi', sourceId: 31, pageUrl })
    const registered = { ...item(930, work.title), source: 'iqiyi' as const, pageUrl }
    const wanted = { ...item(32, '银河邮局 第二季'), source: 'iqiyi' as const, pageUrl: 'https://v.qq.com/x/cover/testsecond.html' }
    const calls = mockApi({
      '/api/tencent/search': [registered, wanted, { ...wanted, seasonId: 34, title: '星空邮局 第二季' }],
      '/api/bili/search': [item(37, '银河邮局 第二季', 'bili')],
    })

    const preview = await findMissingSeasons(work.id, work.title)
    expect(preview).toMatchObject({ items: [wanted], mixed: false, error: null })
    expect(calls.map(url => url.split('?')[0])).toEqual(['/api/tencent/search'])
    expect(await db.seasons.where('workId').equals(work.id).count()).toBe(1)
  })

  it('爱奇艺与优酷共用聚合接口，但候选和混源记录要分平台', async () => {
    const entries = [
      { ...item(41, '银河邮局 第二季'), source: 'iqiyi' as const, pageUrl: 'https://www.iqiyi.com/v_second.html' },
      { ...item(42, '银河邮局 第二季'), source: 'iqiyi' as const, pageUrl: 'https://v.youku.com/v_show/id_SECOND.html' },
    ]
    mockApi({ '/api/iqiyi/search': entries })
    expect(await searchSeries('银河邮局', 'iqiyi')).toEqual([entries[0]])
    expect(await searchSeries('银河邮局', 'youku')).toEqual([entries[1]])
    const { work } = await createWork({ title: '银河邮局', source: 'iqiyi', sourceId: 40, pageUrl: 'https://www.iqiyi.com/v_first.html' })
    expect(planAppend(work, [entries[0]], false)[0].section.items[0].meta).toBe('26 集 · 爱奇艺 / 外站')
    expect((await appendSeasons(work.id, [entries[1]])).foreign.map(it => it.seasonId)).toEqual([42])
    const mixed = diagnose(await db.works.toArray(), await db.seasons.toArray()).issues.find(i => i.kind === 'mixedSource')
    expect(mixed?.sample).toEqual(['银河邮局（爱奇艺 / 外站 + 优酷）'])
  })

  it('聚合里别家同名不能提前结束，原平台回退结果仍可用于补季', async () => {
    const title = '星际银河邮局环球旅行日志'
    const outsider: Item = { ...item(71, title), source: 'iqiyi', pageUrl: 'https://www.iqiyi.com/v_first.html' }
    const wanted: Item = { ...item(72, `${title} 第二季`), source: 'iqiyi', pageUrl: 'https://v.youku.com/v_show/id_SECOND.html' }
    const fetcher = vi.fn(async (_url: string) => Response.json({ ok: true, items: fetcher.mock.calls.length === 1 ? [outsider] : [outsider, wanted] }))
    vi.stubGlobal('fetch', fetcher)
    expect(await searchSeries(title, 'youku')).toEqual([wanted])
    expect(fetcher.mock.calls.slice(0, 2).map(([url]) => new URL(url, 'http://localhost').searchParams.get('kw'))).toEqual([title, '星际银河邮局环球'])
  })

  it('腾讯原平台只有已收录季度时，兜底的 B 站结果会标记为换源', async () => {
    const pageUrl = 'https://v.qq.com/x/cover/testfirst.html'
    const { work } = await createWork({ title: '银河邮局', source: 'iqiyi', sourceId: 31, pageUrl })
    const home: Item = { ...item(31, work.title), source: 'iqiyi', pageUrl }
    const backup = item(37, '银河邮局 第二季', 'bili')
    const calls = mockApi({ '/api/tencent/search': [home], '/api/bili/search': [backup] })

    expect(await findMissingSeasons(work.id, work.title)).toMatchObject({ items: [backup], mixed: true, error: null })
    expect(calls.map(url => url.split('?')[0])).toEqual(['/api/tencent/search', '/api/bili/search', '/api/tencent/search'])
    expect(planAppend(work, [backup], true)[0].section.items[0].meta).toBe('26 集 · B 站')
  })

  it.each([
    ['能核对原平台第二季', 'found'],
    ['唯一缺季找到原平台后不再混源', 'only'],
    ['同季有两条不同记录', 'ambiguous'],
    ['分篇、错季、年份冲突或其他平台', 'wrong'],
    ['首次原平台异常', 'unavailable'],
    ['补查超时', 'timeout'],
  ])('用带季号的来源线索补查原平台：%s', async (_label, mode) => {
    const title = '银河邮局'
    const pageUrl = 'https://www.iqiyi.com/v_first.html'
    const { work } = await createWork({ title, source: 'iqiyi', sourceId: 31, pageUrl })
    const registered: Item = { ...item(31, title), source: 'iqiyi', pageUrl }
    const backup = { ...item(62, `${title} 第二季`, 'bili'), yearSeason: '2026' }
    const third = item(63, `${title} 第三季`, 'bili')
    const wanted: Item = { ...item(32, `${title} 第2季`), source: 'iqiyi', yearSeason: '2026 冬', pageUrl: 'https://www.iqiyi.com/v_second.html' }
    const revisions: Item[] = [
      { ...wanted, seasonId: 80, title: `${title} 第2季 后半` },
      { ...wanted, seasonId: 81, title: `${title} 第3季` },
      { ...wanted, seasonId: 82, yearSeason: '2012' },
      { ...wanted, seasonId: 83, pageUrl: 'https://v.youku.com/v_show/id_OTHER.html' },
    ]
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url, 'http://localhost')
      const q = u.searchParams.get('kw')
      calls.push(`${u.pathname}:${q}`)
      if (u.pathname === '/api/bili/search') return Response.json({ ok: true, items: [item(61, title, 'bili'), backup, ...(mode === 'only' ? [] : [third])] })
      if (q === title) return Response.json(mode === 'unavailable' ? { ok: false, error: '源暂时不可用' } : { ok: true, items: [registered] })
      if (mode === 'timeout') throw new DOMException('超时', 'TimeoutError')
      const sameSeason = mode === 'ambiguous' ? [wanted, { ...wanted, seasonId: 33 }] : mode === 'found' || mode === 'only' ? [wanted] : []
      return Response.json({ ok: true, items: [...revisions, ...sameSeason] })
    }))

    const result = await findMissingSeasons(work.id, title)
    const expected = mode === 'only' ? [wanted] : [mode === 'found' ? wanted : backup, third]
    expect(result).toEqual({ items: expected, mixed: mode !== 'only', error: null })
    expect(calls).toEqual([
      `/api/iqiyi/search:${title}`,
      `/api/bili/search:${title}`,
      ...(mode === 'unavailable' ? [] : [`/api/iqiyi/search:${title} 第2季`]),
    ])
    expect(await db.seasons.where('workId').equals(work.id).count()).toBe(1)
  })

  it('分篇和同季多个候选不足以触发补查', async () => {
    const title = '银河邮局'
    const pageUrl = 'https://www.iqiyi.com/v_first.html'
    const { work } = await createWork({ title, source: 'iqiyi', sourceId: 31, pageUrl })
    const shorter = item(62, `${title} 第2季`, 'bili')
    const candidates = [shorter, { ...shorter, seasonId: 63 }, item(64, `${title} 第三季 前篇`, 'bili')]
    const calls = mockApi({
      '/api/iqiyi/search': [{ ...item(31, title), source: 'iqiyi', pageUrl }],
      '/api/bili/search': [item(61, title, 'bili'), ...candidates],
    })
    expect((await findMissingSeasons(work.id, title)).items.map(x => x.seasonId)).toEqual([62, 63])
    expect(calls.map(url => url.split('?')[0])).toEqual(['/api/iqiyi/search', '/api/bili/search'])
  })

  it('只找到已绑定季度且兜底来源失败时，不把不完整的结果当成没有缺季', async () => {
    const { work } = await createWork({ title: '银河邮局', source: 'bgm', sourceId: 40 })
    mockApi({ '/api/bgm/search': [item(40, work.title)], '/api/bili/search': null })
    expect(await findMissingSeasons(work.id, work.title)).toMatchObject({ items: [], error: '搜不到', mixed: false })
  })

  it('已绑定季度的核对只查条目详情，未绑定才搜索并保留原平台优先', async () => {
    const { work, season } = await createWork({ title: '银河邮局', source: 'iqiyi', sourceId: 51, pageUrl: 'https://v.qq.com/x/cover/testfirst.html' })
    const candidate = { ...item(52, '银河邮局 第二季'), source: 'iqiyi' as const, pageUrl: 'https://v.qq.com/x/cover/testsecond.html' }
    const calls = mockApi({ '/api/tencent/search': [candidate], '/api/bili/search': [], '/api/bgm/search': [] })
    expect((await previewRelink(work.id)).seasons[0]).toMatchObject({ haveId: true, candidates: [] })
    expect(calls).toEqual([])
    await relinkSeries(work.id, [season.id])
    expect(calls).toEqual(['/api/tencent/show?cid=testfirst'])

    await db.seasons.add({ ...season, id: 'manual-second', order: 2, label: '第 2 季', sourceId: null, biliSeasonId: null, pageUrl: null })
    const preview = await previewRelink(work.id)
    expect(preview.seasons[1].candidates[0]).toMatchObject({ value: 'tencent:testsecond', item: candidate })
    expect((await db.seasons.get('manual-second'))?.sourceId).toBeNull()
  })

  it('bgm 源的作品，搜的也是 bgm 接口', async () => {
    const calls = mockApi({
      '/api/bgm/search': [item(403607, '沧元图'), item(458935, '沧元图 第二季')],
    })
    const got = await searchSeries('沧元图', 'bgm')
    expect(got.map((x) => x.seasonId)).toEqual([403607, 458935])
    expect(calls[0]).toContain('/api/bgm/search')
    expect(calls.some((u) => u.includes('/api/bili/search'))).toBe(false)
  })

  it('bgm 源的作品补季时，摸都不摸 B 站', async () => {
    const { work } = await createWork({ title: '沧元图', source: 'bgm', sourceId: 403607 })
    const calls = mockApi({
      '/api/bgm/search': [item(403607, '沧元图'), item(458935, '沧元图 第二季')],
      '/api/bili/search': [item(458935, '沧元图 第二季', 'bili')],
    })

    const { items: missing, error } = await findMissingSeasons(work.id, '沧元图')

    expect(error).toBeNull()
    expect(missing.map((x) => x.seasonId)).toEqual([458935])
    expect(missing.every((x) => x.source === 'bgm')).toBe(true)
    expect(calls.some((u) => u.includes('/api/bili/search'))).toBe(false)
  })


  it('两个源都连不上时说「搜不到」，不说「都收齐了」', async () => {
    const { work } = await createWork({ title: '冷门番', source: 'bgm', sourceId: 900001 })
    mockApi({ '/api/bgm/search': null, '/api/bili/search': null })

    const { items, error } = await findMissingSeasons(work.id, '冷门番')
    expect(items).toHaveLength(0)
    expect(error).toBeTruthy()
  })

  it('主源一条都没有时，才换一家；换来的季会被标成「别家的」', async () => {
    const { work } = await createWork({ title: '冷门番', source: 'bgm', sourceId: 900001 })
    const calls = mockApi({
      '/api/bgm/search': [],
      '/api/bili/search': [item(900002, '冷门番 第二季', 'bili')],
    })

    const { items: missing } = await findMissingSeasons(work.id, '冷门番')
    expect(missing.map((x) => x.seasonId)).toEqual([900002])
    expect(calls.some((u) => u.includes('/api/bgm/search'))).toBe(true)
    expect(calls.some((u) => u.includes('/api/bili/search'))).toBe(true)

    const { added, foreign } = await appendSeasons(work.id, missing)
    expect(added).toHaveLength(1)
    expect(foreign.map((x) => x.seasonId)).toEqual([900002])
  })
})

describe('appendSeasons 报告混源', () => {
  it('同源的季不报', async () => {
    const { work } = await createWork({ title: '沧元图', source: 'bgm', sourceId: 403607 })
    const { added, foreign } = await appendSeasons(work.id, [item(458935, '沧元图 第二季')])
    expect(added).toHaveLength(1)
    expect(foreign).toHaveLength(0)
  })

  it('别家的季既收下也报出来（收下是因为它确实存在，报是因为混了）', async () => {
    const { work } = await createWork({ title: '沧元图', source: 'bgm', sourceId: 403607 })
    const { added, foreign } = await appendSeasons(work.id, [
      item(458935, '沧元图 第二季', 'bili'),
    ])
    expect(added).toHaveLength(1)
    expect(foreign.map((x) => x.title)).toEqual(['沧元图 第二季'])
  })

  it('还没定源的作品（全是手动加的季）补什么都不算混', async () => {
    const { work } = await createWork({ title: '手动加的番', totalEps: 12 })
    const { foreign } = await appendSeasons(work.id, [item(458935, '手动加的番 第二季')])
    expect(foreign).toHaveLength(0)
  })
})

describe('体检里看得见混源', () => {
  it('一部作品两个源 → 报一条「同一部作品混了数据源」', async () => {
    const { work } = await createWork({ title: '沧元图', source: 'bgm', sourceId: 403607 })
    await appendSeasons(work.id, [item(458935, '沧元图 第二季', 'bili')])

    const issues = diagnose(await db.works.toArray(), await db.seasons.toArray()).issues
    const mixed = issues.find((i) => i.kind === 'mixedSource')

    expect(mixed).toBeTruthy()
    expect(mixed?.label).toContain('1 部')
    // 只标记，不提供「一键修」——丢掉别家那季会连进度一起丢
    expect(mixed?.fixable).toBe(false)
    expect(mixed?.sample[0]).toContain('沧元图')
    expect(mixed?.sample[0]).toContain('Bangumi')
    expect(mixed?.sample[0]).toContain('B 站')
  })

  it('全是同一个源就不报', async () => {
    const { work } = await createWork({ title: '沧元图', source: 'bgm', sourceId: 403607 })
    await appendSeasons(work.id, [item(458935, '沧元图 第二季')])

    const issues = diagnose(await db.works.toArray(), await db.seasons.toArray()).issues
    expect(issues.some((i) => i.kind === 'mixedSource')).toBe(false)
  })
})
