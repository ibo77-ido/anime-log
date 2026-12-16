import { describe, expect, it, vi } from 'vitest'
import { looseQueries, rankByRelevance, searchFallback, searchSource } from '@/lib/query'
import { dedupeRemote, groupBySeries } from '@/lib/series'
import { classify } from '@/lib/importer'
import { parseSearchRelease } from '@/lib/searchScope'
import type { BiliItem } from '@/types'
import { oneTitleEdit, readCatalogAliases } from '../../shared/search-title.mjs'
import { typoProbe, typoTitleMatches } from '../../shared/search-typo.mjs'

it('只从资料表的别名字段读取来源登记名称', () => {
  expect(readCatalogAliases([
    { key: '别名', value: [{ v: ' Haikyuu!! 2nd Season ' }, { v: 'Haikyuu!! 2nd Season' }, null, { v: 2 }] },
    { key: '简称', value: '小排球第二季' },
    { key: '官方网站', value: 'https://example.org' },
    { key: '导演', value: [{ v: '示例人名' }] },
  ])).toEqual(['Haikyuu!! 2nd Season', '小排球第二季'])
})

it('按来源登记的完整别名找对季度，不压过精确原名', () => {
  const q = 'Haikyuu!! 2nd Season'
  const main = { ...mk('排球少年！！'), source: 'bili' as const }
  const season = { ...mk('排球少年 第二季'), source: 'bgm' as const, catalogAliases: [q] }
  const exact = mk(q)
  expect(rankByRelevance([main, season], q)[0]).toBe(season)
  expect(rankByRelevance([main, season, exact], q)[0]).toBe(exact)
})

it.each(['bili', 'tencent', 'iqiyi', 'bgm'] as const)('%s 无需重复登记别名也能按来源原名匹配，但不自动导入', (source) => {
  const q = 'Galactic Post'
  const stored = source === 'tencent' ? 'iqiyi' : source
  const distractor = mk('Galactic Post Weekly', 1, stored)
  const wanted = { ...mk('银河邮局', 2, stored), originalTitle: 'Galactic Post',
    ...(source === 'tencent' && { pageUrl: 'https://v.qq.com/x/cover/sample.html' }) }
  const exact = mk('Galactic Post', 3, stored)
  expect(rankByRelevance([distractor, wanted], q)[0]).toBe(wanted)
  expect(rankByRelevance([distractor, wanted, exact], q)[0]).toBe(exact)
  const result = classify(q, [distractor, wanted], null)
  expect(result.candidates[0].item).toBe(wanted)
  expect(result.picked).toBeNull()
})

it('首页与导入都把已核对的季度排在仅同前缀的人工候选之前', () => {
  const q = '银河邮局 第二季'
  const prefix = mk('银河邮局 第二季 发布会', 1, 'bili')
  const verified = mk('银河邮局 2nd Season', 2, 'bgm')
  const items = [prefix, verified]
  expect(rankByRelevance(items, q)[0]).toBe(verified)
  const row = classify(q, items, null)
  expect(row.candidates[0].item).toBe(verified)
  expect(row.picked).toBeNull()
})

it.each([
  ['银河来信', '银河封存的来信', '银河远航观测站寄出的来信'],
  ['火星日记', '火星车手的日记', '火星远征复原计划的日记'],
])('短称 %s 需要首尾两段都命中，且未指定的配音不抢首位', (q, title, longTitle) => {
  const dub = mk(`${title} 粤配版`, 1, 'bili')
  const long = mk(longTitle, 2, 'iqiyi')
  const wanted = mk(title, 3, 'bgm')
  const sequel = mk(`${title}！！`, 4, 'iqiyi')
  const exact = mk(q, 5, 'iqiyi')
  const items = [dub, long, sequel, wanted]
  expect(rankByRelevance(items, q)[0]).toBe(wanted)
  expect(rankByRelevance([dub, wanted, exact], q)[0]).toBe(exact)
  const result = classify(q, items, null)
  expect(result.candidates[0].item).toBe(wanted)
  expect(result.picked).toBeNull()
})

it.each(['bili', 'bgm', 'iqiyi'] as const)('来源 %s 的别名换写季号后可人工确认，不能触发自动收录', (source) => {
  const q = 'Galaxy Mail S2'
  const root = mk('银河邮局', 1, source)
  const correct = { ...mk('银河邮局 远星篇', 2, source), catalogAliases: ['Galaxy Mail Season 2'] }
  const wrong = { ...mk('银河邮局 第三季', 3, source), catalogAliases: ['Galaxy Mail Season 2'] }
  const part = { ...mk('银河邮局 第二季 后半', 4, source), catalogAliases: ['Galaxy Mail Season 2'] }
  const candidates = [wrong, part, root, correct]
  expect(rankByRelevance(candidates, q)[0]).toBe(correct)
  const row = classify(q, candidates, null)
  expect(row).toMatchObject({ status: 'review', picked: null })
  expect(row.candidates[0].item).toBe(correct)
})

it('经过续集核对才返回的候选优先展示，但不能当成自动收录和别的季的证据', async () => {
  const q = 'Galaxy Mail S2'
  const root = mk('银河邮局', 1, 'bgm')
  const correct = { ...mk('银河邮局！！', 2, 'bgm'), relatedSeasonQuery: q }
  expect(rankByRelevance([root, correct], q)[0]).toBe(correct)
  expect(classify(q, [root, correct], null)).toMatchObject({ status: 'review', picked: null })
  expect(classify('Galaxy Mail S3', [correct], null).status).toBe('notfound')
  const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ ok: true, items: [root, correct] })))
  vi.stubGlobal('fetch', fetcher)
  try {
    expect((await searchFallback('/api/bgm/search', q)).items).toEqual([root, correct])
    expect(fetcher).toHaveBeenCalledTimes(1)
  } finally { vi.unstubAllGlobals() }
})

it('明确标注电影时只提升主体完整相符且类型已确认的电影', () => {
  const tv = mk('白箱')
  const film = { ...mk('剧场版 白箱'), type: 'movie' as const }
  const unrelated = { ...mk('银魂剧场版 白夜叉降诞'), type: 'movie' as const }
  expect(rankByRelevance([tv, unrelated, film], '白箱电影')[0]).toBe(film)
  expect(rankByRelevance([tv, unrelated, film], '白箱')[0]).toBe(tv)
})

it.each(['bili', 'tencent', 'iqiyi', 'bgm'] as const)('%s：简称加剧场版时，已确认的电影先展示但只供人工选择', (source) => {
  const q = '邮局剧场版'
  const main = mk('银河邮局', 1)
  const sequel = mk('银河邮局 第二季', 2)
  const unrelated = { ...mk('剧场版 星河列车', 3), type: 'movie' as const }
  const film: BiliItem = {
    ...mk('剧场版 银河邮局', 4, source === 'tencent' ? 'iqiyi' : source),
    ...(source === 'tencent' && { site: '腾讯视频', pageUrl: 'https://v.qq.com/x/cover/test123.html' }),
    type: 'movie',
  }
  const candidates = [main, sequel, unrelated, film]
  expect(rankByRelevance(candidates, q)[0]).toBe(film)
  const row = classify(q, candidates, null)
  expect(row).toMatchObject({ status: 'review', picked: null })
  expect(row.candidates[0].item).toBe(film)
})

it('不凭类型或过短的主题猜电影，完整片名仍优先', () => {
  const film = { ...mk('银河邮局远航', 1), type: 'movie' as const }
  const other = { ...mk('流星邮局', 2), type: 'movie' as const }
  const exact = { ...mk('邮局剧场版', 3), type: 'movie' as const }
  const unverified = mk('银河邮局远航', 4)
  expect(rankByRelevance([film, other, exact], exact.title)[0]).toBe(exact)
  expect(classify('邮剧场版', [film], null).candidates[0].score).toBeLessThan(88)
  expect(classify('月台剧场版', [other], null).candidates[0].score).toBeLessThan(88)
  expect(classify(exact.title, [unverified], null).candidates[0].score).toBeLessThan(88)
})

function mk(title: string, id = title.length, source?: 'bili' | 'bgm' | 'iqiyi'): BiliItem {
  return {
    seasonId: id,
    source,
    title,
    cover: null,
    indexShow: '',
    totalEps: 12,
    airedEps: 12,
    type: 'tv',
    styles: '',
    yearSeason: null,
    episodes: [],
  }
}

it('主标题简称和完整副标题同时匹配才提权，不能自动收录', () => {
  const q = '银河 晴空来信'
  const correct = mk('银河邮局：晴空来信', 1, 'bgm')
  const wrong = mk('银河旅行 第三季', 2, 'bili')
  const sameSubtitle = mk('明日快递：晴空来信', 3, 'iqiyi')
  const extendedSubtitle = mk('银河邮局：晴空来信外传', 4, 'bili')
  const picks = [wrong, sameSubtitle, extendedSubtitle, correct]
  expect(rankByRelevance(picks, q)[0]).toBe(correct)
  const row = classify(q, picks, null)
  expect(row).toMatchObject({ status: 'review', picked: null })
  expect(row.candidates[0].item).toBe(correct)
  expect(row.candidates[0].score).toBeGreaterThan(row.candidates[1].score)
})

it('两字弱匹配时，平台明确标为电视剧的条目不压过同等级动画', () => {
  const drama = { ...mk('星云人生', 14, 'iqiyi'), sourceTypeLabel: '电视剧' }
  const animation = { ...mk('星云战记', 15, 'bgm'), sourceTypeLabel: 'TV' }
  const unrelated = mk('海边故事', 16, 'bili')
  expect(rankByRelevance([drama, unrelated, animation], '星云')).toEqual([animation, drama, unrelated])
  expect(rankByRelevance([animation, drama], drama.title)[0]).toBe(drama)
})

it('短称同时出现在已知正片和带完整正名的外传时优先展示正片', () => {
  const main = mk('魔法星云', 17, 'bgm')
  const spinOff = mk('魔法星云外传 第二季', 18, 'bili')
  const other = mk('星云小剧场', 19, 'iqiyi')
  const unrelatedSpinOff = mk('星云邮局外传', 20, 'iqiyi')
  expect(rankByRelevance([spinOff, other, main], '星云')).toEqual([other, main, spinOff])
  expect(rankByRelevance([main, spinOff], spinOff.title)[0]).toBe(spinOff)
  expect(rankByRelevance([main, unrelatedSpinOff], '星云')[0]).toBe(unrelatedSpinOff)
  const similarTitle = mk('新魔法星云外传', 21, 'iqiyi')
  expect(rankByRelevance([main, similarTitle], '星云')[0]).toBe(similarTitle)
})

it.each(['bili', 'bgm', 'iqiyi'] as const)('%s：中文缩写和完整代号来自同一条目才提权，不自动选', (source) => {
  const q = '银河FA'
  const old = mk('银河船站', 61, 'bili')
  const other = mk('银海FA', 62, 'bili')
  const current = { ...mk('银白之河的船站 新篇', 63, source), catalogAliases: ['银白之河的船站 FA'] }
  const wrong = { ...mk('银白之河的船站 FX', 64, source), catalogAliases: ['银白之河的船站 FAR'] }
  const together = [old, other, wrong, current]
  expect(rankByRelevance(together, q)[0]).toBe(current)
  expect(classify(q, together, null)).toMatchObject({ status: 'review', picked: null })
  expect(classify(q, together, null).candidates[0].item).toBe(current)
  expect(classify('河银FA', [current], null).candidates[0].score).toBeLessThan(91)
  expect(classify('银河F', [current], null).candidates[0].score).toBeLessThan(91)
  expect(classify('银河FX', [current], null).candidates[0].score).toBeLessThan(91)
})

it('片名代号不是通用格式标签，也不能抢在完整片名前', () => {
  const full = mk('银河M5', 71)
  const extended = mk('银白之河的船站 M5', 72)
  const extra = mk('银白之河的船站 OVA', 73)
  expect(rankByRelevance([extended, full], full.title)[0]).toBe(full)
  expect(classify(full.title, [extended, full], null).picked).toBe(full)
  expect(classify('银河M50', [extended], null).candidates[0].score).toBeLessThan(91)
  expect(classify('银河OVA', [extra], null).candidates[0].score).toBeLessThan(91)
})

it.each(['银河邮局（2003）', '银河邮局 2003年'])('按明确年份核对同名版本：%s', async (q) => {
  const title = '银河邮局'
  const wrong = { ...mk(title, 81, 'iqiyi'), yearSeason: '2018' }
  const correct = { ...mk(title, 82, 'bgm'), yearSeason: '2003 春' }
  const unknown = mk(title, 83, 'bili')
  const unrelated = { ...mk('星空旅店', 84, 'bili'), yearSeason: '2003' }
  const named = mk('银河邮局（2003）', 85, 'bili')
  expect(rankByRelevance([wrong, unrelated, unknown, correct], q).map(x => x.seasonId)).toEqual([82, 83, 81, 84])
  expect(rankByRelevance([wrong, named], q)[0]).toBe(named)
  expect(classify(q, [wrong, unknown, unrelated, correct], null)).toMatchObject({ status: 'review', picked: null })
  expect(classify(q, [wrong, unknown, unrelated, correct], null).candidates[0].item).toBe(correct)
  expect(classify(q, [wrong, unknown, unrelated], null).picked).toBeNull()
  expect(classify(q, [{ ...named, yearSeason: '2018' }], null).picked).toBeNull()

  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const term = new URL(url, 'http://localhost').searchParams.get('kw')!
    calls.push(term)
    return Response.json({ ok: true, items: term === title ? [correct] : [wrong] })
  }))
  try {
    const out = await searchFallback('/api/bgm/search', q)
    expect(calls).toEqual([q, title])
    expect(out.items.map(x => x.seasonId)).toEqual([81, 82])
  } finally { vi.unstubAllGlobals() }
})

it('片名数字和年份不明确的写法不当作上映年', () => {
  for (const keyword of ['白色相簿2', '2001太空漫游', '银河邮局 2003', '银河邮局（2003年制作）', '（2003）']) {
    expect(parseSearchRelease(keyword)).toBeNull()
  }
})

it.each([
  ['国语版', '[普通话版]', '（日语版）'],
  ['粤语版', '（粵配）', '[普通话版]'],
  ['中配', ' 中配版', '（粤配版）'],
  ['日语版', '[日配版]', '（国语版）'],
])('用来源片名核对 %s，直接命中的配音版本仍可默认选', (query, match, wrong) => {
  const title = '银河邮局 第二季'
  const q = `${title} ${query}`
  const original = mk(title, 81, 'bgm')
  const wrongDub = mk(title + wrong, 82, 'bili')
  const dub = mk(title + match, 83, 'iqiyi')
  const wrongSeason = mk('银河邮局 第一季' + match, 84, 'bili')
  const genericDub = mk(title + '（中配）', 85, 'bili')
  expect(rankByRelevance([wrongDub, wrongSeason, original, dub], q)[0]).toBe(dub)
  expect(classify(q, [wrongDub, wrongSeason, original, dub], null)).toMatchObject({ status: 'review', picked: null })
  expect(classify(q, [wrongDub, wrongSeason, original, dub], null).candidates[0].item).toBe(dub)
  expect(classify(dub.title, [dub], null).picked).toBe(dub)
  if (query === '国语版') expect(rankByRelevance([genericDub, dub], q)[0]).toBe(dub)
  expect(classify(q, [{ ...wrongDub, searchAliases: [q] }], null).picked).toBeNull()
})

it('配音别名不能让原词回退停掉，需要读到明确匹配的源站标签', async () => {
  const q = '银河邮局 国语版'
  const other = { ...mk('银河邮局（日语版）', 71, 'bgm'), searchAliases: [q] }
  const correct = mk('银河邮局（普通话版）', 72, 'iqiyi')
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [other] }))
    .mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const out = await searchFallback('/api/iqiyi/search', q)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(rankByRelevance(out.items, q)[0].seasonId).toBe(72)
  } finally { vi.unstubAllGlobals() }
})

it.each(['银河邮局 国语版（2003）', '银河邮局（2003） 国语版'])('同时核对年份和配音，不能用单个条件提前停搜：%s', async (q) => {
  const wrongAudio = { ...mk('银河邮局[日语版]', 91, 'bili'), yearSeason: '2003' }
  const wrongYear = { ...mk('银河邮局[普通话版]', 92, 'iqiyi'), yearSeason: '2018' }
  const unknownYear = mk('银河邮局[普通话版]', 93, 'bili')
  const unknownAudio = { ...mk('银河邮局（中配）', 94, 'bgm'), yearSeason: '2003' }
  const correct = { ...mk('银河邮局[普通话版]', 95, 'iqiyi'), yearSeason: '2003 冬' }
  const named = mk('银河邮局（2003）[普通话版]', 96, 'bili')
  const candidates = [wrongAudio, wrongYear, unknownYear, unknownAudio, correct]
  expect(rankByRelevance(candidates, q)[0]).toBe(correct)
  const row = classify(q, candidates, null)
  expect(row).toMatchObject({ status: 'review', picked: null })
  expect(row.candidates[0].item).toBe(correct)
  expect(rankByRelevance([wrongAudio, named], q)[0]).toBe(named)
  expect(classify(named.title, [named], null).picked).toBeNull()
  expect(classify('银河邮局（2003） 日语版', [correct], null).picked).toBeNull()
  expect(looseQueries(q).slice(0, 3)).toEqual([q, '银河邮局 国语版', '银河邮局'])

  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [wrongAudio, wrongYear] }))
    .mockResolvedValueOnce(Response.json({ ok: true, items: [unknownYear, unknownAudio] }))
    .mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const out = await searchFallback('/api/iqiyi/search', q)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(rankByRelevance(out.items, q)[0].seasonId).toBe(95)
  } finally { vi.unstubAllGlobals() }
})

it('组合条件下不能把季号或分篇未知的条目视为确认命中', async () => {
  const title = '银河邮局 Season 2 Part 2'
  const q = `${title} 国语版（2003）`
  const unknown = { ...mk('银河邮局[普通话版]', 91, 'bili'), yearSeason: '2003', searchAliases: [title] }
  const wrongSeason = { ...unknown, seasonId: 92, title: '银河邮局 第一季 Part 2[普通话版]' }
  const wrongPart = { ...unknown, seasonId: 93, title: '银河邮局 第二季 Part 1[普通话版]' }
  const conflict = { ...unknown, seasonId: 94, title: '银河邮局 第二季 Part 2[普通话版](2018)' }
  const correct = { ...unknown, seasonId: 95, title: '银河邮局 第2季 第2部分[普通话版]' }
  const first = [unknown, wrongSeason, wrongPart, conflict]
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: first }))
    .mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const out = await searchFallback('/api/bili/search', q)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(rankByRelevance(out.items, q)[0]).toEqual(correct)
    expect(classify(q, out.items, null)).toMatchObject({ status: 'review', picked: null })
  } finally { vi.unstubAllGlobals() }
})

it.each([
  ['银河邮局 第二季 (2003)', '', '2003'],
  ['银河邮局 第二季 国语版', '[普通话版]', null],
])('单版本条件也不能凭检索别名推定季度：%s', async (q, audio, yearSeason) => {
  const unverified = { ...mk(`银河邮局${audio}`, 91, 'bili'), yearSeason, searchAliases: ['银河邮局 第二季'] }
  const correct = { ...mk(`银河邮局 第二季${audio}`, 92, 'bili'), yearSeason }
  const requests = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [unverified] }))
    .mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
  vi.stubGlobal('fetch', requests)
  try {
    const result = await searchFallback('/api/bili/search', q)
    expect(requests).toHaveBeenCalledTimes(2)
    expect(rankByRelevance(result.items, q)[0]).toEqual(correct)
    expect(classify(q, result.items, null).picked).toBeNull()
  } finally { vi.unstubAllGlobals() }
})

it('后续响应核对同一条目的年份时替换未知信息，不重复列出或提前停搜', async () => {
  const item = mk('银河邮局', 81, 'bgm')
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [item] }))
    .mockResolvedValueOnce(Response.json({ ok: true, items: [{ ...item, yearSeason: '2003' }] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const out = await searchFallback('/api/bgm/search', '银河邮局 (2003)')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(out.items).toHaveLength(1)
    expect(out.items[0].yearSeason).toBe('2003')
  } finally { vi.unstubAllGlobals() }
})

it('只有副标题或版本通用词不能获得双段匹配，精确标题不受影响', () => {
  const exact = mk('银河 晴空来信', 1)
  const main = mk('银河邮局：晴空来信', 2)
  const other = mk('银河邮局：特别篇', 3)
  expect(rankByRelevance([main, exact], exact.title)[0]).toBe(exact)
  expect(classify(exact.title, [main, exact], null).picked).toBe(exact)
  expect(classify('云海 晴空来信', [main], null).candidates[0].score).toBeLessThan(91)
  expect(classify('银河 晴空', [main], null).candidates[0].score).toBeLessThan(91)
  expect(classify('银河 特别篇', [other], null).candidates[0].score).toBeLessThan(91)
  const sequel = mk('银河邮局-晴空来信！！-', 4)
  expect(classify(exact.title, [sequel], null).candidates[0].score).toBeLessThan(91)
  expect(rankByRelevance([main, sequel], `${exact.title}!!`)[0]).toBe(sequel)
})

describe('回退请求和季号证据', () => {
  it.each(['bili', 'tencent', 'iqiyi', 'bgm'] as const)('%s 不用只有搜索别名的未知季篇结束查询', async (source) => {
    const q = '银河邮局 第二季 Part 2'
    const unverified = { ...mk('银河邮局', 91), searchAliases: [q] }
    const wrong = { ...mk('银河邮局 第二季 第1部分', 92), searchAliases: [q] }
    const correct = mk('银河邮局 第2季 第2部分', 93)
    const requests = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [unverified, wrong] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
    vi.stubGlobal('fetch', requests)
    try {
      const out = await searchFallback(`/api/${source}/search`, q)
      expect(requests).toHaveBeenCalledTimes(2)
      expect(rankByRelevance(out.items, q)[0]).toEqual(correct)
      const row = classify(q, out.items, null)
      expect(row.candidates[0].item).toEqual(correct)
      expect(row.picked).toBeNull()
    } finally { vi.unstubAllGlobals() }
  })

  it('同源同 ID 后续补齐季篇时保留较强的证据', async () => {
    const q = '银河邮局 第二季 Part 2'
    const unverified = { ...mk('银河邮局', 91), searchAliases: [q] }
    const correct = mk('银河邮局 第2季 第2部分', 91)
    const requests = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [unverified] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
    vi.stubGlobal('fetch', requests)
    try {
      expect((await searchFallback('/api/bili/search', q)).items).toEqual([correct])
      expect(requests).toHaveBeenCalledTimes(2)
    } finally { vi.unstubAllGlobals() }
  })

  it('同一条目后页新增的别名仅用于人工核对，不从同 ID 的冲突版本继承', async () => {
    const q = '银河邮局 第二季'
    const first = { ...mk('银河邮局 第三季', 91, 'bili'), searchAliases: ['Galaxy Post Season 3'] }
    const same = { ...first, searchAliases: ['銀河郵便局 第三季'] }
    const conflict = { ...first, title: '银河邮局 第四季', searchAliases: ['Galaxy Post Season 4'] }
    const requests = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [first] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [same] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [conflict] }))
    vi.stubGlobal('fetch', requests)
    try {
      const { items } = await searchFallback('/api/bili/search', q)
      expect(requests).toHaveBeenCalledTimes(3)
      expect(items).toEqual([{ ...first, catalogAliases: ['銀河郵便局 第三季'] }])
      expect(classify('銀河郵便局 第三季', items, null)).toMatchObject({ status: 'review', picked: null })
    } finally { vi.unstubAllGlobals() }
  })

  it('预约专辑可检索和人工选择，但不自动勾选，也不压过已播同名条目', () => {
    const q = '银河邮局'
    const upcoming = { ...mk(q, 1, 'iqiyi'), upcoming: true as const, indexShow: '即将上线', totalEps: null, airedEps: null }
    const released = mk(q, 2, 'bgm')
    const result = classify(q, [upcoming], null)
    expect(result).toMatchObject({ status: 'review', picked: null })
    expect(result.candidates[0].item).toBe(upcoming)
    expect(rankByRelevance([upcoming, released], q)[0]).toBe(released)
    expect(classify(q, [upcoming, released], null).picked).toBe(released)
  })

  it('第2部分与 Part 2 等价，但不匹配整季、另一季或只有季号的查询', async () => {
    const q = '银河邮局 第二季 Part 2'
    const part = mk('银河邮局 第二季 第2部分', 2)
    const wrongPart = mk('银河邮局 第二季 第1部分', 1)
    const wrongSeason = mk('银河邮局 第三季 第2部分', 3)
    const whole = mk('银河邮局 第二季', 4)
    const items = [wrongPart, whole, wrongSeason, part]
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true, items }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(rankByRelevance((await searchFallback('/api/bgm/search', q)).items, q)[0]).toEqual(part)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(rankByRelevance(items, whole.title)[0]).toBe(whole)
      expect(classify(q, items, null)).toMatchObject({ status: 'review', picked: null })
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['bili', 'tencent', 'iqiyi', 'bgm'] as const)('%s：分篇的整季别名不提前结束回退，也不默认勾选', async (source) => {
    const query = '银河邮局 Season 2'
    const part = { ...mk('银河邮局 第二季 第2部分', 71), searchAliases: [query], catalogAliases: [query] }
    const whole = mk('银河邮局 第2季', 72)
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [part] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [whole] }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(classify(query, [part], null)).toMatchObject({ status: 'review', picked: null })
      expect(rankByRelevance([part, whole], query)[0]).toBe(whole)
      expect(classify(query, [part, whole], null).candidates[0].item).toBe(whole)
      const out = await searchFallback(`/api/${source}/search`, query)
      expect(out.items.map(x => x.seasonId)).toEqual([71, 72])
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(classify(part.title, [part], null).picked).toBe(part)
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['主体词', '紧凑季名', '主体词失败后的紧凑季名'] as const)('已找到分篇别名时优先查主体词，%s中的整季仍能找回', async (from) => {
    const q = '银河邮局 第二季', base = '银河邮局', compact = '银河邮局第二季'
    const part = { ...mk(`${q} 第2部分`, 71, 'bgm'), catalogAliases: [q] }
    const whole = mk(q, 72, 'bgm')
    const first = mk(base, 73, 'bgm')
    const calls: string[] = []
    const partial = vi.fn()
    const fetcher = vi.fn(async (url: string) => {
      const term = new URL(url, 'http://localhost').searchParams.get('kw')!
      calls.push(term)
      if (term === base && from === '主体词失败后的紧凑季名') throw new DOMException('timeout', 'TimeoutError')
      return Response.json({ ok: true, items: term === q ? [part] : term === base
        ? [first, ...(from === '主体词' ? [whole] : [])] : [whole] })
    })
    vi.stubGlobal('fetch', fetcher)
    try {
      const out = await searchFallback('/api/bgm/search', q, undefined, { onPartial: partial })
      expect(calls).toEqual(from === '主体词' ? [q, base] : [q, base, compact])
      expect(rankByRelevance(out.items, q).map(it => it.seasonId)).toEqual(from === '主体词失败后的紧凑季名' ? [72, 71] : [72, 71, 73])
      expect(classify(q, out.items, null).picked?.seasonId).toBe(72)
      expect(partial.mock.calls[0][0].items.map((it: BiliItem) => it.seasonId)).toEqual([71])
    } finally { vi.unstubAllGlobals() }
  })

  it('只有无关候选时维持原有换词顺序', async () => {
    const q = '银河邮局 第二季'
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const term = new URL(url, 'http://localhost').searchParams.get('kw')!
      calls.push(term)
      return Response.json({ ok: true, items: term === q ? [mk('星空邮局 第2部分', 74, 'bgm')] : [] })
    }))
    try {
      await searchFallback('/api/bgm/search', q)
      expect(calls).toEqual([q, '银河邮局第二季', '银河邮局'])
    } finally { vi.unstubAllGlobals() }
  })

  it('同一条目的原名证明 Cour 与 Part 的写法时才匹配，不自动收录', async () => {
    const query = 'Galaxy Mail S2 Cour 2'
    const correct = { ...mk('银河邮局 第二季 第2部分', 2, 'bgm'), originalTitle: 'Galaxy Mail Season 2 第2クール' }
    const whole = { ...mk('银河邮局 第二季', 1, 'bgm'), originalTitle: 'Galaxy Mail Season 2' }
    const otherPart = { ...correct, seasonId: 3, title: '银河邮局 第二季 第1部分' }
    const otherSeason = { ...correct, seasonId: 4, title: '银河邮局 第三季 第2部分' }
    const noProof = { ...correct, seasonId: 5, originalTitle: 'Different Mail Season 2 Cour 2' }
    const items = [whole, otherPart, otherSeason, noProof, correct]
    const fetcher = vi.fn(async () => Response.json({ ok: true, items }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const result = await searchFallback('/api/bgm/search', query)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(rankByRelevance(result.items, query)[0]?.seasonId).toBe(2)
      const row = classify(query, result.items, null)
      expect(row).toMatchObject({ status: 'review', picked: null })
      expect(row.candidates[0].item.seasonId).toBe(2)
      expect(classify(query, items.slice(0, 4), null).status).toBe('notfound')
      expect(rankByRelevance([correct, whole], whole.title)[0]).toBe(whole)
    } finally { vi.unstubAllGlobals() }
  })

  it('明确搜索下半部分时仍按分篇匹配，不让整季占首位', () => {
    const q = '银河邮局 第二季 下半部分'
    const whole = mk('银河邮局 第二季', 81)
    const back = mk('银河邮局 第二季 后半', 82)
    const front = mk('银河邮局 第二季 前半', 83)
    expect(rankByRelevance([whole, front, back], q)[0]).toBe(back)
    expect(classify(q, [whole, front, back], null)).toMatchObject({ status: 'review', picked: null })
  })

  it('只有同条目的原名和登记别名都证明分段时才改读第二期，完整原名仍可查', async () => {
    const q = '银河邮局 第四季 Cour 2'
    const correct = {
      ...mk('银河邮局 远星篇 第二期', 2, 'bgm'),
      originalTitle: '銀河郵便局 第2クール', catalogAliases: ['银河邮局 第四季 第二期'],
    }
    const wrongNumber = { ...mk(correct.title, 3, 'bgm'), originalTitle: '銀河郵便局 第1クール', catalogAliases: correct.catalogAliases }
    const noEvidence = { ...mk(correct.title, 4, 'bgm'), catalogAliases: correct.catalogAliases }
    const conflicting = { ...correct, seasonId: 5, catalogAliases: [...correct.catalogAliases, '银河邮局 第三季 第二期'] }
    const season2 = mk('银河邮局 第二季', 1, 'bgm')
    const items = [wrongNumber, noEvidence, conflicting, season2, correct]
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true, items }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(rankByRelevance((await searchFallback('/api/bgm/search', q)).items, q)[0]).toEqual(correct)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(rankByRelevance(items, season2.title)[0]).toBe(season2)
      expect(rankByRelevance([season2, correct], correct.title)[0]).toBe(correct)
      expect(classify(q, items, null)).toMatchObject({ status: 'review', picked: null })
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['bili', 'bgm', 'iqiyi'] as const)('来源 %s 可用显式季号核对数字别名，不自动勾选', async (source) => {
    const q = 'Galaxy Post 100 Third Season'
    const main = mk('银河邮局100', 1, source)
    const correct = { ...mk('银河邮局100 第三季', 3, source), catalogAliases: ['Galaxy Post 100 Ⅲ'] }
    const wrong = { ...mk('银河邮局100 第二季', 2, source), catalogAliases: ['Galaxy Post 100 Ⅲ'] }
    const renamed = { ...mk('银河邮局100 3', 4, source), catalogAliases: ['Galaxy Post 100 Ⅲ'] }
    const items = [main, wrong, renamed, correct]
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true, items }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect((await searchFallback('/api/bgm/search', q)).items).toEqual(items)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(rankByRelevance(items, q)[0]).toBe(correct)
      expect(classify(q, items, null)).toMatchObject({ status: 'review', picked: null })
      expect(classify(q, [wrong, renamed], null).status).toBe('notfound')
      expect(classify(`${q} Part 2`, [correct], null).status).toBe('notfound')
    } finally { vi.unstubAllGlobals() }
  })

  it('英文序数季号可回退到同季中文写法，片名本体的数字不参与季号猜测', () => {
    expect(looseQueries('银河邮局100 Third Season').slice(0, 2)).toEqual(['银河邮局100 Third Season', '银河邮局100 第3季'])
    expect(looseQueries('White Album 2')).not.toContain('White Album 第2季')
    expect(looseQueries('Mercury 2009')).not.toContain('Mercury 第9季')
  })

  it('认出前后半部分的同义写法，仍拒绝整季、前半和别季', async () => {
    const kw = '银河邮局 第二季后半'
    const back = mk('银河邮局 第二季 后半部分', 2, 'bgm')
    const front = mk('银河邮局 第二季 前半部分', 3, 'bgm')
    const whole = mk('银河邮局 第二季', 1, 'bgm')
    const other = mk('银河邮局 第三季 后半部分', 4, 'bgm')
    const items = [front, whole, other, back]
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true, items }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(rankByRelevance((await searchFallback('/api/bgm/search', kw)).items, kw)[0]).toEqual(back)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(classify(kw, items, null)).toMatchObject({ status: 'review', picked: null })
    } finally { vi.unstubAllGlobals() }
  })

  it('括号译名和英文片段须在同一条目上分别确认，不当作自动收录证据', async () => {
    const kw = '银河邮局 Winter Post（冬日来信）'
    const result = { ...mk('银河邮局 冬日来信', 1, 'bgm'), catalogAliases: ['银河邮局 Winter Post'] }
    const wrongText = { ...mk('银河邮局 夏日来信', 2, 'bgm'), catalogAliases: ['银河邮局 Winter Post'] }
    const wrongAlias = { ...mk('银河邮局 冬日来信', 3, 'bgm'), catalogAliases: ['银河邮局 Summer Post'] }
    const items = [wrongText, wrongAlias, result]
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true, items }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(rankByRelevance((await searchFallback('/api/bgm/search', kw)).items, kw)[0]).toEqual(result)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(classify(kw, items, null)).toMatchObject({ status: 'review', picked: null })
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['bili', 'tencent', 'iqiyi', 'bgm'] as const)('来源 %s 的错字探测只补符合原词的完整标题', async (source) => {
    const input = '银河邮汀日记'
    const unrelated = mk('银河旅行日记', 1)
    const correct = mk('银河邮局日记', 2)
    const wrongNumber = mk('银河邮局日记2', 3)
    const wrongSeason = mk('银河邮局日记 第二季', 4)
    const fakeExact = { ...mk('银河邮星日记', 5), searchAliases: [input] }
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [unrelated] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [correct, wrongNumber, wrongSeason, fakeExact] }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const result = await searchFallback(`/api/${source}/search`, input)
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(rankByRelevance(result.items, input)).toEqual([{ ...correct, fromTypoProbe: true }, unrelated])
      expect(classify(input, result.items, null)).toMatchObject({ status: 'review', picked: null })
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['bili', 'tencent', 'iqiyi', 'bgm'] as const)('来源 %s 的错字补查保留续作标记，不能把正片当成续作', async (source) => {
    const input = '星阖快报！！'
    const original = mk('星河快报', 1)
    const wrong = mk('星河快报？？', 2)
    const correct = mk('星河快报!!', 3)
    const fetched: URL[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const req = new URL(url, 'http://localhost')
      fetched.push(req)
      const isProbe = req.searchParams.has('typo') || req.searchParams.get('kw') === '快报!!'
      return Response.json({ ok: true, items: isProbe ? [wrong, correct] : [original] })
    }))
    try {
      const result = await searchFallback(`/api/${source}/search`, input)
      const recovered = { ...correct, fromTypoProbe: true }
      expect(fetched).toHaveLength(4)
      if (source === 'bgm') expect(fetched[1].searchParams.get('typo')).toBe('1')
      expect(result.items).toEqual([original, recovered])
      expect(rankByRelevance(result.items, input)[0]).toEqual(recovered)
      const row = classify(input, result.items, null)
      expect(row).toMatchObject({ status: 'review', picked: null })
      expect(row.candidates[0].item).toEqual(recovered)
    } finally { vi.unstubAllGlobals() }
  })

  it('错字只改片名主体，积分符号写法可等价，数字和标记本身不能猜', () => {
    expect(typoTitleMatches('星阖快报∬', '星河快报∫∫')).toBe(true)
    expect(typoTitleMatches('星阖快报∬', '星河快报∫')).toBe(false)
    expect(typoTitleMatches('星阖快报０２', '星河快报02')).toBe(true)
    expect(typoTitleMatches('星阖快报02', '星河快报2')).toBe(false)
    expect(typoTitleMatches('星阖快报2', '星河快报3')).toBe(false)
    expect(typoProbe('星阖快报02')).toBeNull()
    expect(typoTitleMatches('星阖快报！！', '星河快报！！特别篇')).toBe(false)
    expect(typoTitleMatches('星阖快报', '星河快报')).toBe(false)
    expect(typoProbe('星阖快报 第二季')).toBeNull()
    expect(typoProbe('星阖快报剧场版!!')).toBeNull()
  })

  it('编号不放宽：只给 Bangumi 未找到同编号候选的词一次可选补查', async () => {
    const q = '星际邮轴局2'
    const wrong = mk('星际邮轮局3', 7, 'bgm')
    const correct = mk('星际邮轮局2', 8, 'bgm')
    const requests = vi.fn(async (url: string) => Response.json({ ok: true,
      items: url.includes('typo=1') ? [wrong, correct] : [],
    }))
    vi.stubGlobal('fetch', requests)
    try {
      const bgm = await searchFallback('/api/bgm/search', q)
      expect(requests).toHaveBeenCalledTimes(2)
      expect(requests.mock.calls[1][0]).toContain('typo=1')
      expect(bgm.items).toEqual([{ ...correct, fromTypoProbe: true }])
      expect(classify(q, bgm.items, null).picked).toBeNull()
      requests.mockClear()
      expect((await searchFallback('/api/iqiyi/search', q)).items).toEqual([])
      expect(requests).toHaveBeenCalledTimes(1)
      requests.mockClear()
      requests.mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
      expect((await searchFallback('/api/bgm/search', q)).items).toEqual([correct])
      expect(requests).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('Bangumi 提前补查失败不挡住后续找到精确原词', async () => {
    const input = '星河快报！！'
    const correct = mk('星河快报!!', 3, 'bgm')
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [] }))
      .mockResolvedValueOnce(Response.json({ ok: false, error: '可选查询超时' }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [correct] }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const out = await searchFallback('/api/bgm/search', input)
      expect(fetcher.mock.calls[1][0]).toContain('typo=1')
      expect(out).toMatchObject({ items: [correct], error: null })
    } finally { vi.unstubAllGlobals() }
  })

  it('回退不能覆盖同 ID 的主查询条目或借平台优先抢同等相关的首位', async () => {
    const input = '银河邮汀日记'
    const original = mk('银河邮局日记', 1, 'bgm')
    const rescued = { ...mk(original.title, 2, 'bili'), fromTypoProbe: true as const }
    expect(rankByRelevance([rescued, original], input)[0]).toBe(original)
    expect(classify(input, [rescued, original], null).candidates[0].item).toBe(original)
    expect(classify(original.title, [rescued], null).picked).toBeNull()
    expect(dedupeRemote([{ ...rescued, seasonId: 1, source: 'bgm', title: '另一个片名' }, original])[0]).toMatchObject(original)
    const main = mk('银河旅行日记', 2, 'bili')
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [main] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [rescued] }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect((await searchFallback('/api/bili/search', input)).items).toEqual([main])
    } finally { vi.unstubAllGlobals() }
  })

  it('已有近似候选不追加错字探测，可选探测失败不算主搜索失败', async () => {
    const input = '银河邮汀日记'
    const normal = mk('银河邮局日记', 1)
    const weaker = mk('银河冒险日记', 2)
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [normal] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [weaker] }))
      .mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect((await searchFallback('/api/iqiyi/search', input)).items).toEqual([normal])
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(await searchFallback('/api/iqiyi/search', input)).toEqual({ items: [weaker], usedQuery: input, error: null })
      expect(fetcher).toHaveBeenCalledTimes(3)
    } finally { vi.unstubAllGlobals() }
  })

  it.each([
    ['仅接受唯一同前缀的三字标题', ['星河舟', '星河列车'], 2, ['星河舟']],
    ['两个不同条目都有可能时保留歧义', ['星河舟', '星河州'], 2, []],
    ['同前缀而末字读音不同', ['星河桥'], 2, []],
    ['原词找到精确条目时停止', ['星河洲'], 1, ['星河洲']],
  ] as const)('三字片名补查：%s', async (_label, titles, count, expected) => {
    const q = '星河洲'
    const items = titles.map((title, i) => mk(title, i + 20, 'bili'))
    const request = vi.fn(async (url: string) => {
      const keyword = new URL(url, 'http://localhost').searchParams.get('kw')
      return Response.json({ ok: true, items: keyword === '星河' || count === 1 ? items : [] })
    })
    vi.stubGlobal('fetch', request)
    try {
      const result = await searchFallback('/api/bili/search', q)
      expect(request).toHaveBeenCalledTimes(count)
      expect(result.items.map(({ title }) => title)).toEqual(expected)
      if (count === 2 && expected.length) {
        expect(result.items[0]).toMatchObject({ fromTypoProbe: true, shortTypoQuery: q })
        expect(classify(q, result.items, null)).toMatchObject({ status: 'review', picked: null })
      }
    } finally { vi.unstubAllGlobals() }
  })

  it.each([
    ['唯一同音', ['猫之茗', '猫之茗 第二季'], ['猫之茗']],
    ['两个同结构标题', ['猫之茗', '猫知茗'], []],
    ['中间字不同音', ['猫食茗'], []],
    ['四字条目和错名', ['猫之茗传', '猫知猫'], []],
  ] as const)('三字标题中间字错写：%s', async (_label, titles, expected) => {
    const input = '猫枝茗'
    const request = vi.fn(async (url: string) => {
      const keyword = new URL(url, 'http://localhost').searchParams.get('kw')
      const items = keyword === '猫茗' ? titles.map((title, i) => mk(title, 60 + i, 'bili'))
        : keyword === '猫枝' ? [mk('猫咪树枝历险记', 55, 'bili')] : []
      return Response.json({ ok: true, items })
    })
    vi.stubGlobal('fetch', request)
    try {
      const result = await searchFallback('/api/bili/search', input)
      expect(request.mock.calls.map(([url]) => new URL(url, 'http://localhost').searchParams.get('kw')))
        .toEqual([input, '猫枝', '猫茗'])
      expect(result.items.map(item => item.title)).toEqual(expected)
      if (expected.length) expect(classify(input, result.items, null)).toMatchObject({ status: 'review', picked: null })
    } finally { vi.unstubAllGlobals() }
  })

  it.each([
    ['星河邮局：夜航来信', ['星河邮局：夜航来信', '星河邮局：昼航来信', '星河邮局：夜航来信 第2季'], true],
    ['星河邮局：夜航来信', ['星河邮局：夜航来信', '星河邮局：夜航徕信'], false],
    ['星河邮局：夜航来信', ['星河车站：夜航来信', '星河邮局：晚班来信'], false],
    ['星河邮局：夜航书信', ['星河邮局：夜航书信'], false],
  ] as const)('腾讯两段片名仅补回唯一可核对的副标题 %s', async (title, results, found) => {
    const query = '星河邮局 夜航莱信'
    const fetcher = vi.fn(async (url: string) => {
      const term = new URL(url, 'http://localhost').searchParams.get('kw')
      const items = term === '星河邮局' ? results.map((name, i) => mk(name, 20 + i, 'iqiyi')) : []
      return Response.json({ ok: true, items })
    })
    vi.stubGlobal('fetch', fetcher)
    try {
      const { items } = await searchFallback('/api/tencent/search', query)
      expect(fetcher).toHaveBeenCalledTimes(3)
      expect(items.map(item => item.title)).toEqual(found ? [title] : [])
      if (found) {
        expect(items[0].fromTypoProbe).toBe(true)
        const row = classify(query, items, null)
        expect(row.status).toBe('review')
        expect(row.picked).toBeNull()
      }
    } finally { vi.unstubAllGlobals() }
  })

  it('已核验的三字同音候选排在无关条目前，导入仍要人工确认', () => {
    const input = '星河洲'
    const recovered = { ...mk('星河舟', 30, 'bili'), fromTypoProbe: true as const, shortTypoQuery: input }
    const unrelated = mk('星音故事', 31, 'bgm')
    const exact = mk(input, 32, 'bgm')
    expect(rankByRelevance([unrelated, recovered], input)).toEqual([recovered, unrelated])
    expect(rankByRelevance([unrelated, recovered, exact], input)[0]).toBe(exact)
    const row = classify(input, [unrelated, recovered], null)
    expect(row).toMatchObject({ status: 'review', manual: true, picked: null })
    expect(row.candidates.map(({ item }) => item)).toEqual([recovered])
    expect(rankByRelevance([unrelated, recovered], '星河桥')[0]).toBe(unrelated)
    expect(classify('星河桥', [recovered], null).picked).toBeNull()
  })

  it('正副标题能核对的电影错字候选进入导入待确认', () => {
    const title = '星河邮局：夜航来信'
    const candidate = { ...mk(title, 20, 'iqiyi'), type: 'movie' as const, fromTypoProbe: true as const }
    const row = classify('星河邮局 夜航莱信', [candidate], null)
    expect(row.status).toBe('review')
    expect(row.candidates[0].item).toEqual(candidate)
    expect(row.picked).toBeNull()
  })

  it('前两次没有正确季度时继续，合并结果且不重复同源 ID', async () => {
    const first = mk('示例动画 第一季', 1)
    const second = mk('示例动画 第二季', 2)
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, items: [first] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [first, second] }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const result = await searchFallback('/api/bili/search', second.title)
      expect(result).toEqual({ items: [first, second], usedQuery: '示例动画', error: null })
      expect(fetcher).toHaveBeenCalledTimes(3)
    } finally { vi.unstubAllGlobals() }
  })

  it('四次请求内为主体词留位，但不拿它替代原来的季号和分篇', async () => {
    const query = '【示例剧集】 2nd Season 后半'
    const wrong = mk('示例剧集 第二季 前半', 1)
    const correct = mk('示例剧集 第二季 后半', 2)
    const terms: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const term = new URL(url, 'http://localhost').searchParams.get('kw')!
      terms.push(term)
      return Response.json({ ok: true, items: term === '示例剧集' ? [wrong, correct] : [wrong] })
    }))
    try {
      const out = await searchFallback('/api/iqiyi/search', query)
      expect(terms[0]).toBe(query)
      expect(terms.length).toBeLessThanOrEqual(4)
      expect(out.usedQuery).toBe('示例剧集')
      expect(rankByRelevance(out.items, query)).toEqual([correct, wrong])
    } finally { vi.unstubAllGlobals() }
  })

  it('可信别名一次就停，破损或冲突的候选不能提前结束回退', async () => {
    const query = '示例动画 第二季'
    const approved = { ...mk('示例动画 S2', 2), catalogAliases: [query] }
    const wrong = { ...mk('示例动画 S3', 3), catalogAliases: [query] }
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [mk(query, 0), wrong] }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [approved] }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect((await searchFallback('/api/bgm/search', query)).items).toEqual([wrong, approved])
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally { vi.unstubAllGlobals() }
  })

  it('后续数据源异常保留前面候选，同时上报异常', async () => {
    const candidate = mk('示例动画', 4, 'bili')
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [candidate] }))
      .mockResolvedValueOnce(Response.json({ ok: false, error: '限流' }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(await searchFallback('/api/bili/search', '示例动画 第二季')).toMatchObject({ items: [candidate], error: '限流' })
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally { vi.unstubAllGlobals() }
  })

  it('同源回退还在等待时就能展示首批候选，最终精确候选仍会合并', async () => {
    const first = mk('银河邮局', 1, 'bgm')
    const correct = mk('银河邮局 第二季', 2, 'bgm')
    let finish!: (value: Response) => void
    const pending = new Promise<Response>((resolve) => { finish = resolve })
    const onPartial = vi.fn()
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, items: [first] })).mockReturnValueOnce(pending)
    vi.stubGlobal('fetch', fetcher)
    try {
      const outcome = searchFallback('/api/bgm/search', correct.title, undefined, { onPartial })
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
      expect(onPartial).toHaveBeenCalledExactlyOnceWith({ items: [first], usedQuery: correct.title, error: null })
      finish(Response.json({ ok: true, items: [correct] }))
      expect((await outcome).items).toEqual([first, correct])
      expect(onPartial).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('回退里的重复页不反复发布进度，后续报错仍保留候选', async () => {
    const first = mk('银河邮局', 1, 'bili')
    const onPartial = vi.fn()
    const page = () => Response.json({ ok: true, items: [first] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(page())
      .mockResolvedValueOnce(Response.json({ ok: false, error: '限流' })))
    try {
      const out = await searchFallback('/api/bili/search', '银河邮局 Season 2', undefined, { onPartial })
      expect(onPartial).toHaveBeenCalledTimes(1)
      expect(out).toMatchObject({ items: [first], error: '限流' })
    } finally { vi.unstubAllGlobals() }
  })

  it('已经取消的查询即便收到迟到响应也不发布候选', async () => {
    const controller = new AbortController()
    const onPartial = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => {
      controller.abort()
      return Response.json({ ok: true, items: [mk('银河邮局', 1, 'bili')] })
    }))
    try {
      await searchFallback('/api/bili/search', '银河邮局 第二季', controller.signal, { onPartial })
      expect(onPartial).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['S2', 'Season 2', '2nd Season', '第２季'])('显式季号 %s 跨写法排序', (marker) => {
    const main = mk('示例剧集', 1)
    const correct = mk('示例剧集 第二季', 2)
    const wrong = { ...mk('示例剧集 第三季', 3), catalogAliases: [`示例剧集 ${marker}`] }
    expect(rankByRelevance([wrong, main, correct], `示例剧集 ${marker}`).map(x => x.seasonId)).toEqual([2, 1, 3])
  })

  it('同季分段不相同，整季和错篇不能抢在正确分段前', () => {
    const correct = mk('示例剧集 第二季 第2クール', 2)
    const wrong = mk('示例剧集 第二季 Cour 1', 1)
    const full = mk('示例剧集 第二季', 3)
    expect(rankByRelevance([wrong, full, correct], '示例剧集 S2 Cour 2').map(x => x.seasonId)).toEqual([2, 3, 1])
    expect(rankByRelevance([correct, full], '示例剧集 S2')[0]).toBe(full)
  })

  it('重复尾符号不能覆盖同名精确结果', () => {
    const tv = mk('工作细胞', 235612)
    const sequel = mk('工作细胞！！', 278815)
    expect(rankByRelevance([sequel, tv], tv.title)[0]).toBe(tv)
    expect(rankByRelevance([tv, sequel], sequel.title)[0]).toBe(sequel)
  })

  it('拼写纠错不把数字、年份或作品编号当成错字', () => {
    expect(oneTitleEdit('白色相簿2', '白色相簿3')).toBe(false)
    expect(oneTitleEdit('钢之炼金术师2009', '钢之炼金术师2003')).toBe(false)
    expect(oneTitleEdit('白色相薄2', '白色相簿2')).toBe(true)
  })
})

describe('检索放宽', () => {
  it('装饰符号删掉后还能搜', () => {
    const q = looseQueries('斩·赤红之瞳！')
    expect(q[0]).toBe('斩·赤红之瞳！')
    expect(q).toContain('斩赤红之瞳')
  })

  it('书名号、感叹号都当装饰处理', () => {
    const q = looseQueries('【我推的孩子】第二季')
    expect(q).toContain('我推的孩子第二季')
  })

  it('副标题太长时退到主标题', () => {
    const q = looseQueries('葬送的芙莉莲：黄金乡篇')
    expect(q).toContain('葬送的芙莉莲')
  })

  it('同样的词不重复出现', () => {
    const q = looseQueries('迷宫饭')
    expect(new Set(q).size).toBe(q.length)
  })

  it('太短的碎片不进候选（免得搜出乱七八糟的）', () => {
    const q = looseQueries('番')
    expect(q.every((s) => s.length >= 2)).toBe(true)
  })

  it('保留 K 这种合法单字母标题', () => {
    expect(looseQueries('K')[0]).toBe('K')
    expect(rankByRelevance([mk('K RETURN OF KINGS'), mk('K')], 'K')[0].title).toBe('K')
  })

  it('中文名不动：正常标题的第一个候选就是原样', () => {
    expect(looseQueries('孤独摇滚')[0]).toBe('孤独摇滚')
  })

  it('原样永远是第一个候选，不擅自改用户写的字', () => {
    expect(looseQueries('斩·赤红之瞳！')[0]).toBe('斩·赤红之瞳！')
  })

  it('剥掉「第二季」也能搜：B 站对带季名的写法常常 0 条', () => {
    const q = looseQueries('葬送的芙莉莲 第二季')
    expect(q).toContain('葬送的芙莉莲')
  })

  it('全角符号转半角后单独留一个候选', () => {
    const q = looseQueries('斩！赤红之瞳')
    expect(q).toContain('斩!赤红之瞳')
  })

  it('只改写明确的季号，保留分篇和数字片名', () => {
    expect(looseQueries('示例动画 2nd Season 后半').slice(0, 2)).toEqual(['示例动画 2nd Season 后半', '示例动画 第2季 后半'])
    expect(looseQueries('白色相簿 2')).not.toContain('白色相簿 第2季')
    expect(looseQueries('示例动画 PS2')).not.toContain('示例动画 P第2季')
  })

  it('超长标题才截前缀', () => {
    const short = looseQueries('葬送的芙莉莲 第二季')
    expect(short.every((s) => s.length !== 8 || s === '葬送的芙莉莲 第二季')).toBe(true)
    const long = looseQueries('关于我转生变成史莱姆这档事第三季')
    expect(long.some((s) => s.length === 8)).toBe(true)
  })
})

describe('检索结果按相关度排', () => {
  it.each([
    ['銀河郵局EX', '银河邮局 EX'],
    ['银河邮局EX', '銀河郵局 EX'],
  ])('只用来源登记的完整简繁别名改善排序：%s', async (q, alias) => {
    const old = mk(q.slice(0, -2), 1, 'bgm')
    const wanted = { ...mk('远星来信 Extended Edition', 2, 'bgm'), catalogAliases: [alias] }
    const exact = mk(q, 3)
    const literalAlias = { ...mk('银河邮局 新编版', 4, 'bgm'), catalogAliases: [q] }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, items: [old, wanted] })))
    try {
      const { items } = await searchSource('bgm', q, new AbortController().signal)
      expect(rankByRelevance(items, q)[0]).toEqual(wanted)
    } finally { vi.unstubAllGlobals() }
    expect(rankByRelevance([old, wanted], q)[0]).toBe(wanted)
    expect(rankByRelevance([old, wanted, literalAlias, exact], q).slice(0, 3)).toEqual([exact, literalAlias, wanted])
    expect(rankByRelevance([old, { ...wanted, catalogAliases: [], searchAliases: [alias] }], q)[0]).toBe(old)
    expect(rankByRelevance([old, { ...wanted, catalogAliases: [`${alias}2`, `${alias}!!`] }], q)[0]).toBe(old)
    expect(classify(q, [old, wanted], null).picked).toBeNull()
  })

  it('简繁别名不绕过季号和分篇限制，也不对含假名的标题折叠', async () => {
    const q = '銀河郵局 第2季'
    const alias = '银河邮局 第2季'
    const wanted = { ...mk('远星来信 第2季', 2, 'bgm'), catalogAliases: [alias] }
    const wrongSeason = { ...mk('銀河郵局 第3季', 3, 'bgm'), catalogAliases: [alias] }
    const wrongPart = { ...mk('銀河郵局 第2季 后半', 4, 'bgm'), catalogAliases: [alias] }
    const unknownSeason = { ...mk('遠星來信', 5, 'bgm'), catalogAliases: [alias] }
    const candidates = [wrongSeason, wrongPart, unknownSeason, wanted]
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, items: candidates })))
    try {
      const { items } = await searchSource('bgm', q, new AbortController().signal)
      expect(rankByRelevance(items, q)[0]).toEqual(wanted)
    } finally { vi.unstubAllGlobals() }
    const prefix = mk('銀河の郵便局 外传', 6)
    const mixed = { ...mk('远星来信', 7, 'bgm'), catalogAliases: ['银河の邮便局'] }
    expect(rankByRelevance([prefix, mixed], '銀河の郵便局')[0]).toBe(prefix)
  })

  it.each([
    ['星河邮汇！！', '星河邮汇', '星河邮局！！'],
    ['朔风夜航？？', '朔风夜航', '朔风夜行？？'],
    ['雾星探现录 2', '雾星探现录', '雾星探险录 2'],
  ])('仅一处错字且保留完整版本标记时，排在丢失标记的近似结果之前：%s', (q, wrongTitle, matchTitle) => {
    const wrong = mk(wrongTitle, 91, 'bili')
    const related = mk(`${wrongTitle} 访谈`, 92, 'iqiyi')
    const match = mk(matchTitle, 93, 'bgm')
    const exact = mk(q, 94, 'bili')
    expect(rankByRelevance([wrong, related, match], q)[0]).toBe(match)
    expect(rankByRelevance([match, exact], q)[0]).toBe(exact)
    const row = classify(q, [wrong, related, match], null)
    expect(row.candidates[0].item).toBe(match)
    expect(row.picked).toBeNull()
  })

  it('标题以关键词开头的排在前面', () => {
    const out = rankByRelevance(
      [mk('高达创形者再起'), mk('Re: 从零开始的异世界生活 第二季 后半')],
      'Re 从零开始的异世界生活'
    )
    expect(out[0].title).toContain('Re')
  })

  it('完全同名的排最前', () => {
    const out = rankByRelevance([mk('鬼灭之刃 柱训练篇'), mk('鬼灭之刃')], '鬼灭之刃')
    expect(out[0].title).toBe('鬼灭之刃')
  })

  it('精确命中的正片没有集数时，也不会被直连的 OVA 挤到后面', () => {
    const ova = mk('日在校园OVA 情人节', 54764, 'iqiyi')
    const main = { ...mk('日在校园', 827, 'bgm'), totalEps: null, airedEps: null }
    expect(rankByRelevance([ova, main], '日在校园').map((x) => x.seasonId)).toEqual([827, 54764])
  })

  it('同等相关时，真实平台排在 Bangumi 镜像前，镜像排在官方前', () => {
    const official = mk('某番 甲', 1, 'bgm')
    const mirror = { ...mk('某番 乙', 2, 'bgm'), directSearch: true }
    const domestic = mk('某番 丙', 3, 'bili')
    expect(rankByRelevance([official, mirror, domestic], '某番').map((x) => x.seasonId)).toEqual([3, 2, 1])
  })

  it('同系列的其他季排在「完全无关」的前面', () => {
    const out = rankByRelevance([mk('迷宫饭'), mk('鬼灭之刃 柱训练篇')], '鬼灭之刃')
    expect(out[0].title).toContain('鬼灭')
  })

  it('同分时保持原来的先后顺序（稳定）', () => {
    const out = rankByRelevance([mk('某番 甲', 1), mk('某番 乙', 2)], '某番')
    expect(out.map((x) => x.title)).toEqual(['某番 甲', '某番 乙'])
  })

  it('空关键词不乱动顺序', () => {
    const items = [mk('甲', 1), mk('乙', 2)]
    expect(rankByRelevance(items, '   ')).toEqual(items)
  })

  it('只有「已播集数」的正片不算残缺，排在集数齐全的动态漫画前面', () => {
    /*
     * 线上真实数据：搜《沧元图》，优酷那条是「更新至60集」（total 为空、aired 60），
     * 爱奇艺那条「动态漫画」是 52 集全。原来只看 totalEps，把正片判成残缺降到后面，
     * 用户第一眼看到的是动态漫画。
     */
    const youku: BiliItem = { ...mk('沧元图 动画版', 1, 'iqiyi'), totalEps: null, airedEps: 60 }
    const manhua: BiliItem = { ...mk('沧元图 动态漫画', 2, 'iqiyi'), totalEps: 52, airedEps: 52 }
    const out = rankByRelevance([manhua, youku], '沧元图')
    expect(out.map((x) => x.title)).toEqual(['沧元图 动画版', '沧元图 动态漫画'])
  })

  it('动态漫画不会被丢掉，只是排在正片后面', () => {
    const manhua: BiliItem = { ...mk('沧元图 动态漫画', 1, 'iqiyi'), totalEps: 52, airedEps: 52 }
    const out = rankByRelevance([manhua], '沧元图')
    expect(out).toHaveLength(1)
  })

  it('优酷《沧元图 动画版》的版本后缀不降低相关度，且真实平台排在 Bangumi 前', () => {
    const youku: BiliItem = { ...mk('沧元图 动画版', 1, 'iqiyi'), totalEps: 129, airedEps: 105 }
    const bgm: BiliItem = { ...mk('沧元图', 2, 'bgm'), totalEps: 26 }
    const bgm2: BiliItem = { ...mk('沧元图 第二季', 3, 'bgm'), totalEps: 29 }
    const out = rankByRelevance([bgm, bgm2, youku], '沧元图')
    expect(out.map((x) => x.title)).toEqual(['沧元图 动画版', '沧元图', '沧元图 第二季'])
  })
})

/**
 * 复刻线上那次真实翻车：搜「Re 从零开始的异世界生活」，
 * 结果顶部是四个「系列」块，真正要的第二季前半后半被压到最下面。
 *
 * 现在的规则：列表**平铺**，一条一行按相关度排，不按「可能是同一系列」合并；
 * 一键收录只是每行旁边的额外按钮，不改变列表结构。
 */
describe('检索面板平铺排序（回归）', () => {
  const raw = [
    // 同一季被两个源各回一条：标题一字不差，只是集数写法不同
    { ...mk('Re: 从零开始的异世界生活 新编集版', 100, 'bili'), indexShow: '全13话' },
    { ...mk('Re: 从零开始的异世界生活 新编集版', 200, 'iqiyi'), indexShow: '13集全' },
    { ...mk('Re: 从零开始的异世界生活 冰结之绊', 101, 'bili'), indexShow: '全1话' },
    { ...mk('Re: 从零开始的异世界生活 冰结之绊', 201, 'bgm'), indexShow: '全 1 话' },
    { ...mk('高达创形者再起', 300, 'bili'), indexShow: '全13话' },
    { ...mk('高达创形者再起 第二季', 301, 'bili'), indexShow: '全13话' },
    // 用户真正要的那两季
    { ...mk('Re: 从零开始的异世界生活 第二季 前半', 400, 'bili'), indexShow: '全13话' },
    { ...mk('Re: 从零开始的异世界生活 第二季 后半', 401, 'bili'), indexShow: '全12话' },
  ]

  const kw = 'Re 从零开始的异世界生活'
  const list = rankByRelevance(dedupeRemote(raw), kw)
  const groups = groupBySeries(list).filter((g) => g.items.length >= 2)

  it('同名但不同来源的条目保留', () => {
    const dup = list.filter((x) => x.title.includes('新编集版'))
    expect(dup.map((it) => it.source)).toEqual(['bili', 'iqiyi'])
  })

  it('不会用标题替代冰结之绊的来源和 ID', () => {
    expect(list.filter((x) => x.title.includes('冰结之绊')).map((it) => it.seasonId)).toEqual([101, 201])
  })

  it('列表是平铺的：每一条都单独占一行，不因同系列被合并掉', () => {
    expect(list).toHaveLength(8)
  })

  it('「收全 N 季」只对真多季系列出现，且不影响列表条数', () => {
    const g = groups.find((x) => x.key.includes('高达'))
    expect(g?.items).toHaveLength(2)
    // 系列成员仍然各自在列表里
    expect(list.filter((x) => x.title.includes('高达'))).toHaveLength(2)
  })

  it('毫不相干的高达排在正主后面', () => {
    const firstGundam = list.findIndex((x) => x.title.includes('高达'))
    const lastRe = list.reduce((acc, x, i) => (x.title.includes('Re') ? i : acc), -1)
    expect(firstGundam).toBeGreaterThan(lastRe)
  })

  it('第一条就是用户要的 Re 系列，不是别的', () => {
    expect(list[0].title.startsWith('Re')).toBe(true)
  })
})

describe('显式的季、篇章和特别篇意图', () => {
  it('按同主体的编号篇章找季，不用同系列名称猜季，也不跨季或跨分段', () => {
    const q = '雾山五行 第二季'
    const aliases = ['雾山五行 第二篇章']
    const correct = { ...mk('雾山五行 犀川幻紫林', 2, 'bgm'), catalogAliases: aliases }
    const first = { ...mk('雾山五行', 1), seriesTitle: '雾山五行' }
    const wrong = { ...mk('雾山五行 第三季', 3), catalogAliases: aliases }
    const part = { ...mk('雾山五行 第一季 第二篇章', 4), catalogAliases: aliases }
    const items = [wrong, part, first, correct]
    expect(rankByRelevance(items, q)[0]).toBe(correct)
    const row = classify(q, items, null, undefined, item => item === first)
    expect(row).toMatchObject({ status: 'review', picked: null, manual: true })
    expect(row.candidates[0].item).toBe(correct)
    expect(rankByRelevance([first, mk(q, 5)], aliases[0])[0].seasonId).toBe(5)
    expect(classify(q, [part, wrong], null).picked).toBeNull()
  })

  it('系列名可以补全条目中明确的季号，系列名本身不能作为命中依据', () => {
    const q = '银河邮局 第二季'
    const seriesTitle = '银河邮局'
    const second = { ...mk('第二季', 1, 'bgm'), seriesTitle }
    const first = { ...mk('第一季', 2), seriesTitle }
    const other = { ...mk('星际来信', 3), seriesTitle }
    const row = classify(q, [other, first, second], null)
    expect(row).toMatchObject({ status: 'review', picked: null })
    expect(row.candidates[0].item).toBe(second)
    expect(rankByRelevance([other, first, second], q)[0]).toBe(second)
  })

  it('WEB 正片的次要 OVA 标签不能改变类型或压过结构化 OVA', () => {
    const title = '雾山五行'
    const web = { ...mk(title, 305515, 'bgm'), sourceTypeLabel: 'WEB', tags: ['国创', 'WEB', 'OVA'] }
    const ova = { ...mk(`${title} 前传`, 2, 'bgm'), type: 'ova' as const, totalEps: 1 }
    expect(classify(`${title} 第一季`, [web, ova], null).picked).toBe(web)
    expect(rankByRelevance([web, ova], `${title} OVA`)[0]).toBe(ova)
    expect(classify(`${title} OVA`, [web, ova], null).candidates[0].item).toBe(ova)
  })

  it('OVA 按类型和片名核对，正片的检索别名不能结束回退或触发已在库', async () => {
    const q = '罪恶王冠 OVA'
    const tv = { ...mk('罪恶王冠', 1), totalEps: 22, searchAliases: [q] }
    const ova = { ...mk('罪恶王冠 失落的圣诞节', 2, 'bgm'), totalEps: 1, type: 'ova' as const }
    const fetcher = vi.fn(async (url: string) => Response.json({ ok: true,
      items: new URL(url, 'http://test').searchParams.get('kw') === tv.title ? [ova] : [tv] }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const result = await searchFallback('/api/bgm/search', q)
      expect(rankByRelevance(result.items, q)[0]).toEqual(ova)
      const row = classify(q, result.items, null, undefined, item => item.seasonId === tv.seasonId)
      expect(row).toMatchObject({ status: 'review', picked: null, manual: true })
      expect(row.candidates[0].item).toEqual(ova)
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['SP', '特别篇', 'ＯＶＡ'])('%s 用系列名加结构化类型核对，不能凭集数或同名抢选', marker => {
    const q = `银河邮局 ${marker}`
    const kind = marker === 'ＯＶＡ' ? 'OVA' : 'SP'
    const correct = { ...mk('晴空来信', 2, 'bgm'), seriesTitle: '银河邮局', type: 'other' as const, sourceTypeLabel: kind }
    const wrong = { ...mk(q, 1), type: 'movie' as const, totalEps: 1 }
    const items = [wrong, mk('银河邮局', 3), { ...correct, seasonId: 4, seriesTitle: '银河邮差' }, correct]
    expect(rankByRelevance(items, q)[0]).toBe(correct)
    const row = classify(q, items, null, undefined, it => it === wrong)
    expect(row).toMatchObject({ status: 'review', picked: null })
    expect(row.candidates[0].item).toBe(correct)
  })

  it('显式 SP 编号需要一致，未指明编号时不能替用户挑一部', () => {
    const first = { ...mk('雨天', 1), seriesTitle: '银河邮局', sourceTypeLabel: 'SP1' }
    const second = { ...mk('晴天', 2), seriesTitle: '银河邮局', sourceTypeLabel: 'SP2' }
    const items = [first, second]
    expect(classify('银河邮局 SP', items, null)).toMatchObject({ picked: null, ambiguous: true })
    expect(classify('银河邮局 SP2', items, null).candidates[0].item).toBe(second)
    expect(rankByRelevance(items, '银河邮局 SP 2')[0]).toBe(second)
  })

  it('正片季号不能被同名 OVA 或其别名抢走，第一季也不例外', () => {
    const q = '银河邮局 第二季'
    const wrong = { ...mk(q, 1), type: 'ova' as const }
    const right = mk('银河邮局 Season 2', 2, 'bgm')
    expect(rankByRelevance([wrong, right], q)[0]).toBe(right)
    const row = classify(q, [wrong, right], null, undefined, it => it === wrong)
    expect(row.picked).toBeNull()
    expect(row.candidates[0].item).toBe(right)
    expect(classify('银河邮局 第一季', [{ ...wrong, title: '银河邮局' }], null).picked).toBeNull()
  })
})
