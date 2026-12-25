import { describe, expect, it } from 'vitest'
import { crossSourceDetails, distinctSources, matchSearchItems, seasonCoverage, prioritizeSeasonCoverage, verifiedEpisodeRange, unifySource, variantEps } from '@/lib/crossSource'
import type { BiliItem } from '@/types'

const episodes = [
  { no: 1, title: '冒险的开始' }, { no: 2, title: '村子的英雄' },
  { no: 3, title: '断头台阿乌拉' }, { no: 4, title: '一级魔法使选拔测验' },
]
const item = (source: BiliItem['source'], seasonId: number, patch?: Partial<BiliItem>): BiliItem => ({
  source, seasonId, title: '测试作品', cover: null, indexShow: '', type: 'tv', styles: '',
  yearSeason: null, totalEps: 4, airedEps: 4, episodes, ...patch,
})

const bili = item('bili', 100)
const bgm = item('bgm', 200)

describe('跨源搜索归拢', () => {
  it('同季同集的具体内容吻合，封面、平台年份和个别译名差别不影响归拢', () => {
    const first = { ...bili, cover: 'https://example.com/bili.jpg', yearSeason: '2025 夏' }
    const other = { ...bgm, cover: 'https://example.com/bgm.jpg', yearSeason: '2023',
      episodes: [{ no: 1, title: '旅程的开始' }, ...episodes.slice(1)] }
    const matches = matchSearchItems([first, item('bili', 1, { title: '其他作品' }), other])
    expect(matches.get(first)).toEqual([first, other])
    expect(matches.get(other)).toBe(matches.get(first))
  })

  it.each([
    { episodes: [] },
    { episodes: episodes.map(({ no }) => ({ no, title: `测试作品 第${no}集` })) },
    { episodes: episodes.map(({ no }) => ({ no, title: `Episode ${no}` })) },
    { episodes: episodes.map(({ no }) => ({ no, title: `另一部同名作品章 ${no}` })) },
    { episodes: episodes.slice(0, 2) },
    { episodes: [episodes[0], { ...episodes[0], no: 4 }] },
    { episodes: [...episodes.slice(1), { no: 3, title: '有歧义的异名' }, { no: 4, title: '有歧义的标题' }] },
    { totalEps: null },
    { totalEps: 12 },
    { episodes: episodes.map((episode) => ({ ...episode, no: episode.no + 26 })) },
    { airedEps: 6 },
  ])('证据不足或集号范围冲突时分别展示（%j）', (patch) => {
    expect(matchSearchItems([bili, { ...bgm, ...patch }]).size).toBe(0)
  })

  it('相同的占位片名或同一片名的不同编号无法提供独立证据', () => {
    for (const titles of [['第一集', '第二集', '第三集', '第四集'],
      ['正片', '片花', '上半集', '最终回'], ['测试作品', '测试作品', '测试作品', '测试作品'],
      ['追忆篇1', '追忆篇2', '追忆篇3', '追忆篇4']]) {
      const named = titles.map((title, index) => ({ title, no: index + 1 }))
      expect(matchSearchItems([{ ...bili, episodes: named }, { ...bgm, episodes: named }]).size).toBe(0)
    }
  })

  it.each(['第二季', '第2部分', '国语版', '普通话', '粤语配音', '特别编辑版', '动态漫画', 'OVA'])('保留季度和版本差异（%s）', (suffix) => {
    expect(matchSearchItems([bili, { ...bgm, title: `${bgm.title} ${suffix}` }]).size).toBe(0)
  })

  it('单独标记的番外或同一来源的重复候选分开显示', () => {
    expect(matchSearchItems([bili, { ...bgm, standalone: true }]).size).toBe(0)
    expect(matchSearchItems([bili, { ...bili, seasonId: 101 }]).size).toBe(0)
    expect(matchSearchItems([bili, bgm, { ...bili, seasonId: 101 }]).size).toBe(0)
  })

  it('跨源多条候选只能逐对核对，不做传递归拢', () => {
    const left = { ...bili, episodes: [episodes[0], episodes[2]] }
    const right = item('iqiyi', 300, { site: '爱奇艺', episodes: [episodes[1], episodes[3]] })
    expect(matchSearchItems([left, bgm, right]).size).toBe(0)
    const third = { ...right, episodes }
    expect(matchSearchItems([bili, third, bgm]).get(bgm)).toEqual([bili, third, bgm])
  })

  it('只补高相关跨源候选的详情，限制到四条，原搜索排名和资料不被覆盖', () => {
    const missing = { ...bgm, episodes: [] }
    const pairs = Array.from({ length: 4 }, (_, i) => [
      item('bili', 300 + i, { title: `另一个作品${i}` }),
      item('bgm', 400 + i, { title: `另一个作品${i}`, episodes: [] }),
    ]).flat()
    const lone = item('bgm', 201, { title: '没有其他来源', episodes: [] })
    const otherScope = item('bgm', 202, { totalEps: 78, episodes: [] })
    const external = item('iqiyi', 301, { episodes: [] })
    expect(crossSourceDetails([bili, missing, lone, otherScope, external, ...pairs])).toEqual([
      missing, pairs[1], pairs[3], pairs[5],
    ])
    expect(matchSearchItems([bili, missing]).size).toBe(0)
    const result = matchSearchItems([bili, missing], new Map([['bgm:200', bgm]]))
    expect(result.get(bili)).toEqual([bili, missing])
    expect(missing.episodes).toEqual([])
  })
})

describe('指定季度时的实际分集范围', () => {
  const query = '测试作品 第二季'
  const ending = [{ no: 1, title: '遥远的来信' }, { no: 2, title: '约定之日' }]
  const bundle = item('bili', 10, { title: query, totalEps: 6, airedEps: 6,
    episodes: [...episodes, ...ending.map(ep => ({ ...ep, no: ep.no + 4 }))] })
  const single = item('bgm', 20, { title: query })
  const next = item('bgm', 21, { title: '测试作品 最终季', totalEps: 2, airedEps: 2, episodes: ending })
  const position = item('bili', 22, { title: '其他候选' })

  it('正片前后范围均核对后优先展示独立季度，不合并、不丢候选', () => {
    const rows = [bundle, position, single, next]
    const coverage = seasonCoverage(rows, query)
    expect(coverage.get(bundle)).toEqual([single])
    expect(verifiedEpisodeRange(bundle, single)).toEqual({ start: 1, end: 4 })
    expect(verifiedEpisodeRange(bundle, next)).toEqual({ start: 5, end: 6 })
    expect(prioritizeSeasonCoverage(rows, coverage)).toEqual([single, bundle, position, next])
    expect(matchSearchItems(rows).has(bundle)).toBe(false)
    expect(seasonCoverage(rows, '测试作品').size).toBe(0)
    expect(seasonCoverage(rows, `${query} 后半`).size).toBe(0)
  })

  it.each(['测试作品 第三季', '测试作品 最终季'])('仍按已有的总请求上限补齐候选资料（%s）', (title) => {
    const bareBundle = { ...bundle, episodes: [] }, bareSingle = { ...single, episodes: [] }, bareNext = { ...next, title, episodes: [] }
    const rows = [bareBundle, bareSingle, bareNext]
    expect(crossSourceDetails(rows, query)).toEqual(rows)
    expect(crossSourceDetails(rows)).toEqual([])
    expect(seasonCoverage(rows, query, new Map([['bili:10', bundle], ['bgm:20', single], ['bgm:21', { ...next, title }]])).get(bareBundle))
      .toEqual([bareSingle])
  })

  it('仅多集、番外、别的作品、重复标题或不同配音均不能证明跨季', () => {
    for (const other of [
      { ...next, episodes: ending.slice(0, 1) },
      { ...next, episodes: [{ no: 1, title: '正片' }, { no: 2, title: ending[1].title }] },
      { ...next, title: '测试作品 特别篇' },
      { ...next, title: '其他作品 最终季' },
      { ...next, title: '测试作品 第四季' },
      { ...next, title: '测试作品 最终季 国语版' },
      { ...next, source: 'bili' as const },
    ]) expect(seasonCoverage([bundle, single, other], query).size).toBe(0)
    expect(seasonCoverage([{ ...bundle, totalEps: 7 }, single, next], query).size).toBe(0)
    expect(seasonCoverage([bundle, single, next, { ...next, seasonId: 23 }], query).size).toBe(0)
  })
})

describe('无季号的合集和独立篇章', () => {
  const title = '雾山五行'
  const chapter = '犀川幻紫林'
  const listed = (names: string[]) => names.map((title, i) => ({ no: i + 1, title }))
  const head = ['焕离神火', '嗔兽孔雀', '幻指结界']
  const tail = ['蛊毒惑乱', '崅炎羁绊', '穷源溯流', '紫林魄殇']
  const combined = listed([...head, ...tail.map((name, i) => `${chapter}篇0${i + 1} ${name}`)])
  const bundle = { ...item('bili', 10, { title, totalEps: 7, airedEps: 7, episodes: combined }), seriesTitle: title }
  const first = item('bgm', 20, { title, yearSeason: '2020', sourceTypeLabel: 'WEB', tags: ['WEB', 'OVA'],
    totalEps: 3, airedEps: null, episodes: listed(head) })
  const second = item('bgm', 21, { title: `${title} ${chapter}`, yearSeason: '2023', episodes: listed(tail) })
  const short = item('bgm', 22, { title, yearSeason: '2016', totalEps: 1, airedEps: 1, episodes: listed([head[0]]) })
  const ova = { ...second, seasonId: 23, sourceTypeLabel: 'OVA' }

  it('单独核对首尾两段，返回从 1 开始的闭区间，不依赖分集数组顺序', () => {
    expect(verifiedEpisodeRange(bundle, first)).toEqual({ start: 1, end: 3 })
    expect(verifiedEpisodeRange({ ...bundle, seriesTitle: undefined }, second)).toEqual({ start: 4, end: 7 })
    expect(verifiedEpisodeRange(bundle, bundle)).toBeNull()
    expect(verifiedEpisodeRange(bundle, second)).toEqual({ start: 4, end: 7 })
    expect(verifiedEpisodeRange(bundle, { ...second, title: `${title}·${chapter}篇`, episodes: listed(tail).reverse() }))
      .toEqual({ start: 4, end: 7 })
    const named = { ...second, title: chapter, seriesTitle: title }
    expect(verifiedEpisodeRange(bundle, named)).toEqual({ start: 4, end: 7 })
    expect(verifiedEpisodeRange({ ...bundle, episodes: listed([...head, ...tail]) }, second)).toEqual({ start: 4, end: 7 })
    expect(verifiedEpisodeRange(bundle, { ...second, episodes: listed(tail.slice(0, 3)) })).toBeNull()
  })

  it('裸片名搜索整段验证后标记两篇，保留原条目和同名短片，不能直接归拢', () => {
    const rows = [bundle, short, ova, second, first]
    const coverage = seasonCoverage(rows, title)
    expect([...coverage]).toEqual([[bundle, [first, second]]])
    expect(prioritizeSeasonCoverage(rows, coverage)).toEqual([first, second, bundle, short, ova])
    expect(matchSearchItems(rows).size).toBe(0)
    expect(seasonCoverage([bundle, first], title).size).toBe(0)
    expect(seasonCoverage(rows, '雾山').size).toBe(0)
    expect(seasonCoverage(rows, '雾山五行 (2016)').size).toBe(0)
    expect(seasonCoverage([bundle, first, second, { ...second, seasonId: 24 }], title).size).toBe(0)
    expect(seasonCoverage([bundle, first, second, { ...first, seasonId: 25 }], title).size).toBe(0)
  })

  it('缺中间集也要补，优先补足整组，和同名核对共用四条预算，详情不能覆盖原行', () => {
    const bare = [bundle, first, second].map(row => ({ ...row, episodes: row.episodes!.filter(ep => ep.no !== 2) }))
    const extras = [bili, bgm].map(row => ({ ...row, episodes: [] }))
    const empty = [bundle, first, second].map(row => ({ ...row, episodes: [] }))
    expect(crossSourceDetails([short, ova, ...empty], title)).toEqual(empty)
    expect(crossSourceDetails([{ ...empty[0], detailsCheckedAt: 1 }, ...empty.slice(1)], title)).toEqual(empty.slice(1))
    const placeholder = { ...bundle, episodes: combined.map(ep => ep.no === 5 ? { ...ep, title: `${chapter}篇02 第2集` } : ep) }
    expect(crossSourceDetails([placeholder, first, second], title)).toEqual([placeholder])
    const rows = [...extras, short, ova, ...bare]
    expect(crossSourceDetails(rows, title)).toEqual([...bare, extras[0]])
    expect(crossSourceDetails([bundle, ...bare.slice(1), short, ova], title)).toEqual(bare.slice(1))
    expect(seasonCoverage(rows, title).size).toBe(0)
    const details = new Map([['bili:10', bundle], ['bgm:20', first], ['bgm:21', second]])
    expect(seasonCoverage(rows, title, details).get(bare[0])).toEqual(bare.slice(1))
    expect(bare[0].episodes).toHaveLength(6)
    details.set('bgm:21', { ...second, type: 'ova' })
    expect(seasonCoverage(rows, title, details).size).toBe(0)
  })

  it('同名短片、独立作品、来源或版本冲突都不能用作篇章', () => {
    const wrongSeries = { ...second, seriesTitle: '其他系列' }
    for (const bad of [short, ova, wrongSeries, { ...second, type: 'short' as const }, { ...second, standalone: true },
      { ...second, title: `${title} OVA` }, { ...second, title: `${title} ${chapter} 国语版` },
      { ...second, title: `其他作品 ${chapter}` }, { ...second, source: 'bili' as const },
      { ...second, airedEps: 3 }, { ...second, totalEps: null }, { ...second, episodes: [] },
    ]) {
      expect(verifiedEpisodeRange(bundle, bad)).toBeNull()
      expect(seasonCoverage([bundle, first, bad], title).size).toBe(0)
    }
  })

  it('逐集核实篇名、篇内编号与正文，不能只对得上首尾或总数', () => {
    for (const replacement of ['其他篇02 崅炎羁绊', `${chapter}篇03 崅炎羁绊`, `${chapter}篇02 另一集名`, `${chapter}篇02`]) {
      const bad = { ...bundle, episodes: combined.map(ep => ep.no === 5 ? { ...ep, title: replacement } : ep) }
      expect(verifiedEpisodeRange(bad, second)).toBeNull()
      expect(seasonCoverage([bad, first, second], title).size).toBe(0)
    }
    for (const episodes of [[...combined, { no: 5, title: '冲突集名' }], [...combined, { no: 8, title: '越界集名' }],
      listed([...head, ...head, '额外一集'])]) {
      expect(verifiedEpisodeRange({ ...bundle, episodes }, first)).toBeNull()
    }
  })

  it('双方即使完全相同，篇号、占位名或同一片名的不同编号也不能证明范围', () => {
    for (const names of [tail.map((_, i) => `${chapter}篇0${i + 1}`), tail.map((_, i) => `追忆篇${i + 1}`),
      tail.map((_, i) => `${chapter} 第${'一二三四'[i]}话`), tail.map((_, i) => `${title} 第${i + 1}集`),
      ['第一集', '第2话', 'Episode 03', '最终回'], ['正片', '片花', '预告', '大结局']]) {
      const bad = { ...bundle, episodes: listed([...head, ...names]) }
      expect(verifiedEpisodeRange(bad, { ...second, episodes: listed(names) })).toBeNull()
    }
  })
})

it('整组尽量用同一家收：覆盖得最全的那家优先', () => {
  const second = item('bili', 101, { title: '测试作品 第二季' })
  const variants = [bili, bgm]
  expect(distinctSources(variants)).toEqual(['bili', 'bgm'])
  const unified = unifySource([bili, second], new Map([['bili:100', variants]]), null)
  expect(unified).toEqual([bili, second])
})

it('集数未知的变体说清楚是「更新至 N 集」，不假装知道总数', () => {
  expect(variantEps(item('iqiyi', 1, { totalEps: null, airedEps: 60 }))).toBe('更新至 60 集')
  expect(variantEps(item('bili', 2, { totalEps: 26 }))).toBe('26 集')
  expect(variantEps(item('bili', 3, { totalEps: null, airedEps: null }))).toBe('集数未知')
})
