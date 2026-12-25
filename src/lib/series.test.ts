import { describe, expect, it } from 'vitest'
import { dedupeRemote, groupBySeries, seasonLabelOf, seriesKey, sortBySeason } from '@/lib/series'
import type { BiliItem } from '@/types'

function mk(title: string, source?: 'bili' | 'bgm' | 'iqiyi', id?: number): BiliItem {
  return {
    seasonId: id ?? title.length,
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

describe('系列归并', () => {
  it('「XX篇」归到系列名', () => {
    expect(seriesKey('鬼灭之刃 柱训练篇')).toBe('鬼灭之刃')
    expect(seriesKey('鬼灭之刃 刀匠村篇')).toBe('鬼灭之刃')
    expect(seriesKey('鬼灭之刃')).toBe('鬼灭之刃')
  })

  it('剧场版也归到系列名', () => {
    expect(seriesKey('鬼灭之刃 剧场版 无限列车篇')).toBe('鬼灭之刃')
    expect(seriesKey('葬送的芙莉莲 剧场版')).toBe('葬送的芙莉莲')
  })

  it('第 N 季 / 最终季 / S2 都剥掉', () => {
    expect(seriesKey('葬送的芙莉莲 第二季')).toBe('葬送的芙莉莲')
    expect(seriesKey('进击的巨人 最终季')).toBe('进击的巨人')
    expect(seriesKey('某番 S2')).toBe('某番')
    expect(seriesKey('某番 Season 3')).toBe('某番')
  })

  it('括号内容不影响归并', () => {
    expect(seriesKey('鬼灭之刃（中配版）')).toBe('鬼灭之刃')
  })

  it('书名号是标题本体，不能剥掉', () => {
    expect(seriesKey('【我推的孩子】')).toBe('我推的孩子')
    expect(seriesKey('【我推的孩子】第二季')).toBe('我推的孩子')
    expect(seriesKey('《葬送的芙莉莲》第二季')).toBe('葬送的芙莉莲')
  })

  it('中配版 / 粤配版归到主系列', () => {
    expect(seriesKey('鬼灭之刃 中配版')).toBe('鬼灭之刃')
    expect(seriesKey('鬼灭之刃 粤配版')).toBe('鬼灭之刃')
    expect(seriesKey('鬼灭之刃 无限列车篇 中配版')).toBe('鬼灭之刃')
  })

  it('不同作品不会被误并', () => {
    expect(seriesKey('迷宫饭')).not.toBe(seriesKey('鬼灭之刃'))
  })
})

describe('季名', () => {
  it('用去掉系列名后的剩余部分', () => {
    expect(seasonLabelOf('鬼灭之刃 柱训练篇')).toBe('柱训练篇')
    expect(seasonLabelOf('葬送的芙莉莲 第二季')).toBe('第二季')
  })

  /*
   * 这条是「不乱改」的底线。
   * 原来这里还有个 index 参数，取不到季名就返回「第 N 季」——
   * 收录时数组中第几条，就编出「第 N 季」，于是重复收录 + 合并会凭空长出
   * 「第 4 季」…「第 10 季」。标题里没有季名，就老老实实返回空串。
   */
  it('标题里没有季名就返回空串，不按序号编', () => {
    expect(seasonLabelOf('鬼灭之刃')).toBe('')
    expect(seasonLabelOf('沧元图')).toBe('')
  })

  it('标题里写了季号才用它', () => {
    expect(seasonLabelOf('某番 第2季')).toBe('第2季')
    expect(seasonLabelOf('某番 第三季')).toBe('第三季')
  })

  it('书名号不会残留在季名里', () => {
    expect(seasonLabelOf('【我推的孩子】第二季')).toBe('第二季')
    expect(seasonLabelOf('《葬送的芙莉莲》第二季')).toBe('第二季')
    expect(seasonLabelOf('【我推的孩子】')).toBe('')
  })
})

describe('分组与排序', () => {
  it('同一系列的多个篇归到一组', () => {
    const groups = groupBySeries([
      mk('鬼灭之刃 柱训练篇'),
      mk('鬼灭之刃'),
      mk('鬼灭之刃 刀匠村篇'),
      mk('迷宫饭'),
    ])
    expect(groups).toHaveLength(2)
    const kny = groups.find((g) => g.key === '鬼灭之刃')
    expect(kny?.items).toHaveLength(3)
  })

  it('没有季号的当作第一季，排最前', () => {
    const sorted = sortBySeason([mk('某番 第二季'), mk('某番'), mk('某番 第三季')])
    expect(sorted.map((x) => x.title)).toEqual(['某番', '某番 第二季', '某番 第三季'])
  })

  it('有季号的按数字排', () => {
    const sorted = sortBySeason([mk('某番 第三季'), mk('某番 第一季'), mk('某番 第二季')])
    expect(sorted.map((x) => x.title)).toEqual(['某番 第一季', '某番 第二季', '某番 第三季'])
  })
})

/**
 * 回归：用 Bangumi 搜索「沧元图」的真实返回（2026-11-30 抓取）。
 *
 * 第一/二/三季 tags 里没有 番外/OVA/剧场版；
 * 元初山番外篇 tag 含 OVA、东宁府番外篇 tag 含 番外。
 *
 * 规矩是：**番外/OVA 跟正片留在同一个分组里**（一个系列不该在列表里散成三四块），
 * 但它不占季号——组内排正片后面，收录时标 kind='extra'，显示自己的名字。
 */
describe('番外/OVA 归在同一个系列组里（沧元图真实数据）', () => {
  const main = [
    { ...mk('沧元图', 'bgm', 403607), tags: ['国产', '玄幻', 'WEB'], standalone: false },
    { ...mk('沧元图 第二季', 'bgm', 458935), tags: ['国产', '玄幻', '续集'], standalone: false },
    { ...mk('沧元图 第三季', 'bgm', 575244), tags: ['国产', '续集', 'TV'], standalone: false },
  ]
  const spinoffs = [
    { ...mk('沧元图 元初山番外篇', 'bgm', 516413), tags: ['国产', 'OVA', '番外'], standalone: true },
    { ...mk('沧元图 东宁府番外篇', 'bgm', 469416), tags: ['番外', 'OVA', '优酷'], standalone: true },
  ]

  it('正片 3 季归成一个系列', () => {
    const groups = groupBySeries(main).filter((g) => g.items.length >= 2)
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(3)
  })

  it('番外和正片在同一个组里，且排在正片后面', () => {
    const groups = groupBySeries([...main, ...spinoffs])
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('沧元图')
    expect(groups[0].items.map((x) => x.title)).toEqual([
      '沧元图',
      '沧元图 第二季',
      '沧元图 第三季',
      '沧元图 元初山番外篇',
      '沧元图 东宁府番外篇',
    ])
  })

  it('只有番外时也归在系列自己那一组，不会因为「没有正片」就散开', () => {
    const groups = groupBySeries(spinoffs)
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(2)
  })

  it('没有 tag 的老数据仍按标题归组（向后兼容）', () => {
    const groups = groupBySeries([
      mk('鬼灭之刃 柱训练篇', 'bgm', 1),
      mk('鬼灭之刃 刀匠村篇', 'bgm', 2),
      mk('鬼灭之刃', 'bgm', 3),
    ]).filter((g) => g.items.length >= 2)
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(3)
  })
})

describe('检索条目身份', () => {
  it('不同来源的同名结果保留各自身份', () => {
    const out = dedupeRemote([
      mk('Re: 从零开始的异世界生活 新编集版', 'bili', 100),
      mk('Re: 从零开始的异世界生活 新编集版', 'bgm', 200),
    ])
    expect(out.map((it) => [it.source, it.seasonId])).toEqual([['bili', 100], ['bgm', 200]])
  })

  it('同源同 ID 的重复结果只留一条', () => {
    const items = dedupeRemote([
      mk('Re: 从零开始的异世界生活 冰结之绊', 'bili', 100),
      mk('Re: 从零开始的异世界生活 冰结之绊', 'bili', 100),
    ])
    const groups = groupBySeries(items).filter((g) => g.items.length >= 2)
    expect(groups).toHaveLength(0)
  })

  it('同一数字 ID 在不同来源也不是同一条', () => {
    const out = dedupeRemote([
      mk('Re:从零开始的异世界生活', 'bili', 100),
      mk('Re：从零开始的异世界生活', 'bgm', 100),
    ])
    expect(out).toHaveLength(2)
  })

  it('真的两季不会被误并', () => {
    const out = dedupeRemote([
      mk('某番 第二季 前半', 'bili', 100),
      mk('某番 第二季 后半', 'bili', 200),
    ])
    expect(out).toHaveLength(2)
  })

  it('去重时把重复条目上有的封面补到留下的那条', () => {
    const a = { ...mk('某番', 'bili', 100), cover: null }
    const b = { ...mk('某番', 'bili', 100), cover: 'https://i0.hdslb.com/bfs/x.jpg' }
    const out = dedupeRemote([a, b])
    expect(out).toHaveLength(1)
    expect(out[0].cover).toContain('hdslb.com')
  })

  it('空标题不参与去重，一条都不丢', () => {
    const out = dedupeRemote([mk('', 'bili', 1), mk('', 'bgm', 2)])
    expect(out).toHaveLength(2)
  })
})

/*
 * 「检索出的数据是什么就收录什么」在归组这一步的样子。
 *
 * 数据源（服务端按 Bangumi tags + 标题）已经把《沧元图 元初山番外篇》
 * 标成独立作品了。归组如果还按「去掉番外篇后缀、和正片同名」去并，
 * 就等于把数据源的判定抹掉，最后长成「第 4 季」。
 * 这条用真实的七条标题守：正片三季一组，番外/前传/电影各自成部。
 */
describe('归组：数据源说它是番外，就别当季', () => {
  const real = [
    mk('沧元图', 'bgm', 403607),
    mk('沧元图 第二季', 'bgm', 458935),
    mk('沧元图 第三季', 'bgm', 575244),
    { ...mk('沧元图 元初山番外篇', 'bgm', 516413), standalone: true },
    { ...mk('沧元图 东宁府番外篇', 'bgm', 469416), standalone: true },
    { ...mk('沧元图前传 东宁府的夏天', 'bgm', 591580), standalone: true },
    { ...mk('沧元图 院线电影', 'bgm', 516422), standalone: true },
  ]

  it('正片三季 + 两条番外归一组；前传和院线电影各自的标题不同，各占一组', () => {
    const groups = groupBySeries(real)
    const main = groups.find((g) => g.key === '沧元图')
    // 番外在这组里，但排在正片后面
    expect(main?.items.map((i) => i.title)).toEqual([
      '沧元图',
      '沧元图 第二季',
      '沧元图 第三季',
      '沧元图 元初山番外篇',
      '沧元图 东宁府番外篇',
    ])
    // 「前传」「院线电影」剥不出主名（不是结尾的「XX篇」），各自留着，不能硬并
    expect(groups.filter((g) => main?.key !== g.key)).toHaveLength(2)
  })

  it('缺少来源标记时，明确的番外名称仍排在正片之后', () => {
    const unmarked = real.map(({ standalone, ...rest }) => rest)
    const groups = groupBySeries(unmarked)
    const main = groups.find((g) => g.key === '沧元图')
    expect(main?.items).toHaveLength(5)
    expect(main?.items.map(it => it.title)).toEqual(real.slice(0, 5).map(it => it.title))
  })
})
