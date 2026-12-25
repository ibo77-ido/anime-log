import { describe, expect, it } from 'vitest'
import { canReviewFallback, classify, groupBySeries, parseImportText, scoreMatch, seasonLabel } from '@/lib/importer'
import { DEFAULT_ORDER, type SourceSlot } from '@/lib/sourcePrefs'
import type { BiliItem } from '@/types'

function mk(title: string, extra: Partial<BiliItem> = {}): BiliItem {
  return {
    seasonId: title.length,
    title,
    cover: null,
    indexShow: '全 12 话',
    totalEps: 12,
    airedEps: 12,
    type: 'tv',
    styles: '',
    yearSeason: null,
    episodes: [],
    ...extra,
  }
}

describe('导入低置信候选只用于人工确认', () => {
  it('保留来源已经返回、含两字短称或仅中间一字省略的条目，不把无关零分条目展示出来', () => {
    const input = '月灯'
    const row = classify(input, [mk('银河月灯'), mk('月之灯'), mk('月亮下的街灯')], null, DEFAULT_ORDER)
    expect(row).toMatchObject({ status: 'notfound', picked: null })
    expect(row.candidates.filter((x) => canReviewFallback(input, x)).map((x) => x.item.title))
      .toEqual(['银河月灯', '月之灯'])
  })

  it('低分但与所需季度明确冲突的条目不可手选', () => {
    const wrong = { item: mk('银河邮局 第二季'), score: 65 }
    expect(canReviewFallback('银河邮局 第三季', wrong)).toBe(false)
    expect(canReviewFallback('银河邮局 第三季', { item: mk('银河邮局 第三季 星海号'), score: 65 })).toBe(true)
  })
})

describe('解析上传文件', () => {
  it('一行一个番名', () => {
    const r = parseImportText('葬送的芙莉莲\n迷宫饭\n')
    expect(r.map((x) => x.title)).toEqual(['葬送的芙莉莲', '迷宫饭'])
  })

  it('明确标记的已看集数才从名单标题里分离', () => {
    const r = parseImportText('芙莉莲 已看 12 集\n迷宫饭 已看24集')
    expect(r[0].title).toBe('芙莉莲')
    expect(r[0].watchedEps).toBe(12)
    expect(r[1].watchedEps).toBe(24)
  })

  it('多行和单条名单保留片名中的续作数字，不会和原作合并', () => {
    const titles = ['命运石之门', '命运石之门 0', 'White Album 2', 'Haikyuu!! Season 2', '偶像星愿 7']
    for (const format of [undefined, 'list'] as const) {
      expect(parseImportText(titles.join('\n'), format).map(({ title, watchedEps }) => [title, watchedEps]))
        .toEqual(titles.map((title) => [title, null]))
    }
    expect(parseImportText('命运石之门 0')).toMatchObject([{ title: '命运石之门 0', watchedEps: null }])
    expect(parseImportText('White Album 2,6')).toMatchObject([{ title: 'White Album 2', watchedEps: 6 }])
  })

  it('CSV 第二列是数字时当进度', () => {
    const r = parseImportText('芙莉莲,12\n迷宫饭,abc')
    expect(r[0].watchedEps).toBe(12)
    expect(r[1].title).toBe('迷宫饭')
    expect(r[1].watchedEps).toBeNull()
  })

  it('空格隔开的一串番名被展开', () => {
    const r = parseImportText('鬼灭之刃 迷宫饭 间谍过家家')
    expect(r.map((x) => x.title)).toEqual(['鬼灭之刃', '迷宫饭', '间谍过家家'])
  })

  it('单行粘贴保留配音后缀，并按明确分隔符拆开其他番名', () => {
    const rows = parseImportText('银河邮局 国语版 已看 2 集、星空旅店（2003） 日语版')
    expect(rows.map(({ title, watchedEps }) => [title, watchedEps]))
      .toEqual([['银河邮局 国语版', 2], ['星空旅店(2003) 日语版', null]])
  })

  it('顿号 / 分号 / 竖线隔开的番名也展开', () => {
    const dun = parseImportText('葬送的芙莉莲、迷宫饭、鬼灭之刃')
    expect(dun.map((x) => x.title)).toEqual(['葬送的芙莉莲', '迷宫饭', '鬼灭之刃'])

    const fen = parseImportText('葬送的芙莉莲；迷宫饭;鬼灭之刃')
    expect(fen.map((x) => x.title)).toEqual(['葬送的芙莉莲', '迷宫饭', '鬼灭之刃'])

    const pipe = parseImportText('芙莉莲|迷宫饭')
    expect(pipe.map((x) => x.title)).toEqual(['芙莉莲', '迷宫饭'])
  })

  it('英文番名里的空格不会被切碎', () => {
    const r = parseImportText('Re: 从零开始的异世界生活\nBocchi the Rock')
    expect(r.map((x) => x.title)).toEqual(['Re: 从零开始的异世界生活', 'Bocchi the Rock'])
  })

  it('空格番名串末尾的数字归最后一个', () => {
    const r = parseImportText('鬼灭之刃 迷宫饭 12')
    expect(r.map((x) => x.title)).toEqual(['鬼灭之刃', '迷宫饭'])
    expect(r[1].watchedEps).toBe(12)
    expect(r[0].watchedEps).toBeNull()
  })

  it('分隔符串里末尾数字也能当进度（顿号版）', () => {
    const r = parseImportText('芙莉莲、迷宫饭、鬼灭之刃,12')
    expect(r.map((x) => x.title)).toEqual(['芙莉莲', '迷宫饭', '鬼灭之刃'])
    expect(r[2].watchedEps).toBe(12)
  })

  it('CSV 表头词不会被当成番名', () => {
    const r = parseImportText('番名,已看集数\n芙莉莲,12')
    expect(r.map((x) => x.title)).toEqual(['芙莉莲'])
    expect(r[0].watchedEps).toBe(12)
  })

  it('全角空格、全角逗号同样当分隔符', () => {
    const r = parseImportText('芙莉莲　迷宫饭，鬼灭之刃')
    expect(r.map((x) => x.title)).toEqual(['芙莉莲', '迷宫饭', '鬼灭之刃'])
  })

  it('番名本身是数字的不会被误拆', () => {
    const r = parseImportText('86')
    expect(r[0].title).toBe('86')
    expect(r[0].watchedEps).toBeNull()
  })

  it('跳过空行和注释，去掉序号前缀', () => {
    const r = parseImportText('# 我的追番\n\n1. 芙莉莲\n2、迷宫饭')
    expect(r.map((x) => x.title)).toEqual(['芙莉莲', '迷宫饭'])
  })

  it('同一批内去重', () => {
    const r = parseImportText('芙莉莲\n芙莉莲\n迷宫饭')
    expect(r).toHaveLength(2)
  })

  it('同批保留区分版本的标点，只去掉全半角等同的重复行', () => {
    const rows = parseImportText('工作细胞\n工作细胞！！\n工作细胞!!', 'list')
    expect(rows.map(x => x.title)).toEqual(['工作细胞', '工作细胞！！'])
  })

  it('名单不拆季度、逗号和特殊续作符号，CSV 仍解析进度', () => {
    const titles = ['约会大作战 第三季', '世界顶尖的暗杀者，转生为异世界贵族', '五等分的新娘', '五等分的新娘∫∫', 'K']
    expect(parseImportText(titles.join('\n')).map(({ title }) => title)).toEqual(titles)
    expect(parseImportText('"世界顶尖的暗杀者,转生为异世界贵族",8', 'csv')[0]).toMatchObject({
      title: '世界顶尖的暗杀者,转生为异世界贵族', watchedEps: 8,
    })
  })
})

describe('匹配打分', () => {
  it('来源登记别名进入人工候选，但不自动勾选或覆盖原名精确匹配', () => {
    const verified = mk('排球少年 第二季', { source: 'bgm', catalogAliases: ['Haikyuu!! 2nd Season'] })
    const wrong = mk('排球少年！！', { source: 'bili' })
    const row = classify('Haikyuu!! 2nd Season', [wrong, verified], null)
    expect(row).toMatchObject({ status: 'review', picked: null, manual: true })
    expect(row.candidates[0].item).toBe(verified)
    expect(classify(verified.title, [wrong, verified], null).picked).toBe(verified)
  })
  it('完全相同拿满分', () => {
    expect(scoreMatch('迷宫饭', mk('迷宫饭'))).toBe(100)
    // 装饰符号不该压低分数：「SPY×FAMILY」里那个 × 去掉之后和手打的完全一样。
    // 归一化统一走 lib/text.ts 的 solidChars 之前，这里只有 78 分（掉进「待确认」）。
    expect(scoreMatch('SPY FAMILY', mk('SPY×FAMILY'))).toBe(100)
  })

  it('标点差异不影响', () => {
    expect(scoreMatch('孤独摇滚', mk('孤独摇滚！'))).toBeGreaterThanOrEqual(95)
  })

  it('中配版会被降权，让原版排前面', () => {
    const orig = scoreMatch('芙莉莲', mk('葬送的芙莉莲'))
    const dubbed = scoreMatch('芙莉莲', mk('葬送的芙莉莲 中配版'))
    expect(orig).toBeGreaterThan(dubbed)
  })

  it('没提剧场版时，剧场版被扣分', () => {
    const tv = scoreMatch('芙莉莲', mk('葬送的芙莉莲'))
    const movie = scoreMatch('芙莉莲', mk('葬送的芙莉莲 剧场版'))
    expect(tv).toBeGreaterThan(movie)
  })

  it('完全不相关的名字得低分', () => {
    expect(scoreMatch('迷宫饭', mk('进击的巨人'))).toBeLessThan(50)
  })

  it('数字写法一致、官方别名可用于各站匹配，但没有确认的错字不能直接入库', () => {
    expect(scoreMatch('OVERLORD III', mk('OVERLORD Ⅲ'))).toBe(100)
    for (const source of ['bili', 'bgm', 'iqiyi'] as const) {
      const item = mk('葬送的芙莉莲', { source, searchAliases: ['Frieren'] })
      expect(classify('Frieren', [item], null).picked).toBe(item)
      expect(classify('葬送的芙莲莉', [item], null)).toMatchObject({ status: 'review', manual: true, picked: null })
    }
  })

  it('找到别季、正片替代电影或不同前后篇时，不自动选', () => {
    expect(classify('约会大作战 第三季', [mk('约会大作战 第二季')], null).picked).toBeNull()
    expect(classify('破刃之剑 剧场版', [mk('破刃之剑')], null).picked).toBeNull()
    expect(classify('从零开始的异世界生活 第二季 后半', [mk('从零开始的异世界生活 第二季 前半')], null).picked).toBeNull()
  })

  it('保留区分季度的符号，并优先原名而非同源近似名', () => {
    const first = mk('五等分的新娘', { seasonId: 26283 })
    const second = mk('五等分的新娘∬', { seasonId: 36166 })
    expect(classify('五等分的新娘∫∫', [first, second], null).picked).toBe(second)
    const plain = mk('我们无法一起学习', { seasonId: 26767 })
    const sequel = mk('我们无法一起学习！', { seasonId: 28590 })
    expect(classify(plain.title, [sequel, plain], null).picked).toBe(plain)
    expect(classify(sequel.title, [plain, sequel], null).picked).toBe(sequel)
  })
})

describe('多季归组', () => {
  it('同一部作品的第二季归到一组', () => {
    const groups = groupBySeries([
      { item: mk('葬送的芙莉莲'), watchedEps: null },
      { item: mk('葬送的芙莉莲 第二季'), watchedEps: null },
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(2)
    expect(groups[0].items[0].item.title).toBe('葬送的芙莉莲')
  })

  it('不同作品不会被归到一起', () => {
    const groups = groupBySeries([
      { item: mk('葬送的芙莉莲'), watchedEps: null },
      { item: mk('迷宫饭'), watchedEps: null },
    ])
    expect(groups).toHaveLength(2)
  })

  it('剧场版单独成季，不并进正片', () => {
    const groups = groupBySeries([
      { item: mk('葬送的芙莉莲'), watchedEps: null },
      { item: mk('葬送的芙莉莲 剧场版'), watchedEps: null },
    ])
    // 剧场版标记被剥离后同名，归到一起；标签要能区分出来
    expect(groups).toHaveLength(1)
    const labels = groups[0].items.map((x, i) => seasonLabel(x.item.title, i))
    expect(labels).toContain('剧场版')
  })
})

describe('导入时同一季不会变成两季', () => {
  it('收藏里同一条目出现两次：只留一条，进度取大的', () => {
    const groups = groupBySeries([
      { item: mk('沧元图', { seasonId: 403607, source: 'bgm' }), watchedEps: 3 },
      { item: mk('沧元图', { seasonId: 403607, source: 'bgm' }), watchedEps: 9 },
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(1)
    expect(groups[0].items[0].watchedEps).toBe(9)
  })

  it('不同季照旧各算一季', () => {
    const groups = groupBySeries([
      { item: mk('沧元图', { seasonId: 403607, source: 'bgm' }), watchedEps: 3 },
      { item: mk('沧元图 第二季', { seasonId: 458935, source: 'bgm' }), watchedEps: 0 },
    ])
    expect(groups[0].items).toHaveLength(2)
  })
})

/*
 * 同一部作品在多个站上都有条目，是最常见的情况：
 * 搜「沧元图」，B 站一条、Bangumi 一条，标题一样、分数都是 100，
 * 但 id 属于两个编号空间。以前一律判「有歧义、picked=null」，
 * 于是批量导入时每一行都要手动选一次源——这是用户报的那个问题。
 *
 * 现在只对「同标题 + 多源」给默认值，真歧义（同源两条）仍然留空。
 */
describe('批量导入：同一作品多源不再要求逐条选', () => {
  const bili = mk('沧元图', { seasonId: 100, source: 'bili' })
  const bgm = mk('沧元图', { seasonId: 200, source: 'bgm' })
  const youku = mk('沧元图', { seasonId: 300, source: 'iqiyi', site: '优酷' })

  it('B 站 + Bangumi：默认选 B 站，这行直接进导入名单', () => {
    const row = classify('沧元图', [bili, bgm], null)
    expect(row.ambiguous).toBe(true)
    expect(row.picked).toBe(bili)
  })

  it('没有 B 站时按默认顺序选：外站排在 Bangumi 前面', () => {
    const row = classify('沧元图', [bgm, youku], null, DEFAULT_ORDER)
    expect(row.picked).toBe(youku)
  })

  it('把 Bangumi 挪到第一位，同样的候选就选 Bangumi', () => {
    const order: SourceSlot[] = ['bgm', 'bili', 'iqiyi', 'tencent', 'youku']
    const row = classify('沧元图', [youku, bgm], null, order)
    expect(row.picked).toBe(bgm)
  })

  it('三个源都进下拉，换源时不会切到一个没列出来的条目', () => {
    const row = classify('沧元图', [bili, bgm, youku], null)
    expect(row.candidates.map((c) => c.item)).toEqual([bili, bgm, youku])
  })

  it('同一个源的两条仍然是真歧义，必须手选', () => {
    const a = mk('沧元图', { seasonId: 101, source: 'bili' })
    const b = mk('沧元图', { seasonId: 102, source: 'bili' })
    const row = classify('沧元图', [a, b], null)
    expect(row.ambiguous).toBe(true)
    expect(row.picked).toBeNull()
  })

  it('只有一条匹配时行为不变', () => {
    const row = classify('沧元图', [bili], null)
    expect(row.status).toBe('auto')
    expect(row.picked).toBe(bili)
    expect(row.ambiguous).toBeUndefined()
  })

  it('标题不一样的不会被当成多源（否则会把续作默认成同一部）', () => {
    const s1 = mk('沧元图', { seasonId: 401, source: 'bili' })
    const s2 = mk('沧元图 第二季', { seasonId: 402, source: 'bgm' })
    const row = classify('沧元图', [s1, s2], null)
    // 100 分那条直接命中，不会因为另一条是别的季就变成待选
    expect(row.picked).toBe(s1)
  })

  it('外站年份是上架年份时不拦着选源（2013 的番外站写 2022）', () => {
    const b = mk('狗与剪刀的正确用法', { seasonId: 501, source: 'bili' })
    const w = mk('狗与剪刀的正确用法', { seasonId: 502, source: 'iqiyi', site: '爱奇艺', yearSeason: '2022' })
    const g = mk('狗与剪刀的正确用法', { seasonId: 503, source: 'bgm', yearSeason: '2013' })
    expect(classify('狗与剪刀的正确用法', [b, w, g], null).picked).toBe(b)
  })

  it('同名的合集和分季不能按来源顺序选', () => {
    const b = mk('革命机Valvrave', { seasonId: 511, source: 'bili', totalEps: 24, airedEps: 24 })
    const g = mk('革命机Valvrave', { seasonId: 512, source: 'bgm', totalEps: 12, airedEps: null })
    const row = classify('革命机Valvrave', [b, g], null)
    expect(row).toMatchObject({ picked: null, manual: true, ambiguous: true })
    // 两个源仍然都列在候选里，想换随时能换
    expect(row.candidates.map((c) => c.item)).toEqual([b, g])
  })

  it('目录来源之间年份真的对不上（重拍版）仍然留手选', () => {
    const b = mk('示例重拍', { seasonId: 521, source: 'bili', yearSeason: '2024 冬' })
    const g = mk('示例重拍', { seasonId: 522, source: 'bgm', yearSeason: '2014' })
    expect(classify('示例重拍', [b, g], null).picked).toBeNull()
  })

  it('「XX 第一季」能命中源里就叫「XX」的第一季，不用手选', () => {
    const b = mk('关于我转生变成史莱姆这档事', { seasonId: 531, source: 'bili', totalEps: 28 })
    const g = mk('关于我转生变成史莱姆这档事', { seasonId: 532, source: 'bgm', totalEps: 24 })
    const row = classify('关于我转生变成史莱姆这档事 第一季', [b, g], null)
    expect(row.picked).toBe(b)
    expect(row.manual).toBeFalsy()
  })

  it('「第一季」不会把「第二季」的条目顶成同分候选', () => {
    const s1 = mk('示例动画', { seasonId: 541, source: 'bili' })
    const s2 = mk('示例动画 第二季', { seasonId: 542, source: 'bili' })
    const row = classify('示例动画 第一季', [s2, s1], null)
    expect(row.picked).toBe(s1)
    expect(row.status).toBe('auto')
    // 第二季可以作为备选列出来，但分数必须低于第一季，不能并列
    expect(row.candidates.find((c) => c.item === s2)?.score ?? 0).toBeLessThan(100)
  })
})

describe('自动收录精度验收：固定候选，区分正确选择与留待确认', () => {
  const bili = (title: string, seasonId: number, extra: Partial<BiliItem> = {}) => mk(title, { seasonId, source: 'bili', ...extra })
  const bgm = (title: string, seasonId: number, extra: Partial<BiliItem> = {}) => mk(title, { seasonId, source: 'bgm', ...extra })
  const cases: Array<[string, string, BiliItem[], number | null]> = [
    ['原名正片', 'K', [bili('K RETURN OF KINGS', 2725), bili('K', 685)], 685],
    ['特殊续作符号', '五等分的新娘∫∫', [bili('五等分的新娘', 26283), bili('五等分的新娘∬', 36166)], 36166],
    ['罗马数字兼容', 'OVERLORD III', [bili('OVERLORD Ⅲ', 24596)], 24596],
    ['唯一官方别名', 'School Days', [bgm('日在校园', 827, { searchAliases: ['School Days'] })], 827],
    ['别名与季度一致', 'The Asterisk War Season 2', [bili('学战都市Asterisk 第二季', 3464, { searchAliases: ['The Asterisk War Season 2'] })], 3464],
    ['电影原名和正片同时存在', '破刃之剑 剧场版', [bili('破刃之剑', 3807), bili('破刃之剑 剧场版', 3364, { type: 'movie' })], 3364],
    ['腾讯正片而非合集', '完美世界', [mk('完美世界合集篇', { seasonId: 101, source: 'iqiyi' }), mk('完美世界', { seasonId: 102, source: 'iqiyi', site: '腾讯视频' })], 102],
    ['同名同年份跨源', '迷宫饭', [bgm('迷宫饭', 110, { yearSeason: '2024' }), bili('迷宫饭', 111, { yearSeason: '2024 冬' })], 111],
    ['只有续作前缀相同', '记录的地平线', [bili('记录的地平线 圆桌崩坏', 36101)], null],
    ['只有分篇前缀相同', '刀剑神域', [bili('刀剑神域 Alicization', 25510)], null],
    ['别名写第二季但条目不明', '示例动画 第二季', [bili('示例动画', 200, { searchAliases: ['示例动画 第二季'] })], null],
    ['别名写剧场版但条目是电视版', '示例动画 剧场版', [bili('示例动画', 201, { searchAliases: ['示例动画 剧场版'] })], null],
    ['同名不同年份', '示例重拍', [bili('示例重拍', 202, { yearSeason: '2024 冬' }), bgm('示例重拍', 203, { yearSeason: '2014' })], null],
    ['同名不同媒介', '示例同名', [bili('示例同名', 204, { type: 'movie' }), bgm('示例同名', 205)], null],
    ['不同正名只有别名相同', '边境故事', [bili('边境旅行日记', 206, { searchAliases: ['边境故事'] }), bgm('边境旧闻录', 207, { searchAliases: ['边境故事'] })], null],
    ['同季前后篇对不上', '示例动画 第二季 后半', [bili('示例动画 第二季 前半', 208)], null],
    ['同名同年但分集范围不同', '示例动画', [bili('示例动画', 209, { totalEps: 24 }), bgm('示例动画', 210)], null],
    ['两源同名但其中一源没有任何分集范围', '示例动画', [bili('示例动画', 212, { totalEps: null, airedEps: null }), bgm('示例动画', 213)], 212],
    ['连载总数未知但有已播信息不与资料为空混淆', '示例动画', [bili('示例动画', 214, { totalEps: null }), bgm('示例动画', 215)], 214],
    ['别名与显式季号冲突', '示例动画 S2', [bili('示例动画 S3', 211, { searchAliases: ['示例动画 S2'] })], null],
    ['同名正传的重复尾符号不是自动匹配依据', '工作细胞', [bgm('工作细胞！！', 278815, { searchAliases: ['工作细胞!!'] })], null],
  ]

  it.each(cases)('%s', (_name, input, candidates, expected) => {
    const result = classify(input, candidates, null, DEFAULT_ORDER)
    expect(result.picked?.seasonId ?? null).toBe(expected)
    if (expected == null) expect(result).toMatchObject({ status: 'review', manual: true })
  })

  it('完整登记别名与另一个版本的正名冲突时，两者都保留但不自动选', () => {
    const input = '银河邮局'
    const official = bgm(input, 301, { yearSeason: '2025' })
    const stream = bili(input, 302, { yearSeason: '2025' })
    const old = bgm('银河的信箱', 303, { type: 'ova', yearSeason: '2012', catalogAliases: [input] })
    const irrelevant = bili('银河邮局 第二季', 304)
    const row = classify(input, [official, stream, irrelevant, old], null, DEFAULT_ORDER)
    expect(row).toMatchObject({ status: 'review', picked: null, ambiguous: true, manual: true })
    expect(row.candidates.map((c) => c.item)).toEqual([official, stream, old])
  })

  it('跨源异名有确定的版本冲突才阻止自动收录，普通别名副本不阻止', () => {
    const input = '银河邮局'
    const exact = bili(input, 305, { yearSeason: '2025' })
    const other = bgm('Galaxy Post', 306, { catalogAliases: [input], yearSeason: '2025' })
    expect(classify(input, [exact, other], null).picked).toBe(exact)
    expect(classify(input, [exact, { ...other, type: 'movie' }], null).picked).toBeNull()
    expect(classify(input, [exact, { ...other, yearSeason: '2010' }], null).picked).toBeNull()
    expect(classify(input, [exact, { ...other, fromTypoProbe: true, type: 'movie' }], null).picked).toBe(exact)
  })

  it('候选与用户指明的季度冲突时，登记别名不盖过正确季度', () => {
    const input = '银河邮局 第二季'
    const exact = bgm(input, 307)
    const wrong = bgm('银河邮局 第三季', 308, { catalogAliases: [input] })
    expect(classify(input, [exact, wrong], null).picked).toBe(exact)
  })

  it('无可用 ID 的精确同名条目不得进入导入候选', () => {
    const result = classify('示例动画', [mk('示例动画', { seasonId: 0 })], null)
    expect(result).toMatchObject({ status: 'notfound', picked: null, candidates: [] })
  })
})

describe('已在库的条目', () => {
  const bili = mk('沧元图', { seasonId: 100, source: 'bili' })
  const bgm = mk('沧元图', { seasonId: 200, source: 'bgm' })

  it('候选里有已入库的，整行标 library，不给默认值', () => {
    const row = classify('沧元图', [bili, bgm], null, undefined, (it) => it.seasonId === 100)
    expect(row.status).toBe('library')
    expect(row.picked).toBeNull()
    expect(row.inLibraryItem).toBe(bili)
  })

  it('同一部作品换了源也不算「没收录」——不给第二次收录的机会', () => {
    // 库里是 B 站那条，搜索结果里有 B 站和 Bangumi
    const row = classify('沧元图', [bili, bgm], null, undefined, (it) => it.seasonId === 100)
    expect(row.picked).toBeNull()
  })

  it('低分候选里夹着已入库条目，不影响判定', () => {
    const other = mk('完全不相干的作品', { seasonId: 300, source: 'bili' })
    const exact = mk('沧元图', { seasonId: 101, source: 'bili' })
    const row = classify('沧元图', [exact, other], null, undefined, (it) => it.seasonId === 300)
    expect(row.status).not.toBe('library')
    expect(row.picked).toBe(exact)
  })

  it('不传 inLibrary 时行为不变', () => {
    const row = classify('沧元图', [bili], null)
    expect(row.status).toBe('auto')
    expect(row.picked).toBe(bili)
  })
})

describe('先确定导入目标，再检查是否在库', () => {
  it('在库的前缀、错季和错字探测不能截走正名，也不能单独标已在库', () => {
    const exact = mk('银河邮局 第二季', { seasonId: 1 })
    for (const weak of [
      mk('银河邮局 第二季 发布会'),
      mk('银河邮局 第三季', { catalogAliases: [exact.title] }),
      mk(exact.title, { fromTypoProbe: true }),
    ]) {
      const owned = (item: BiliItem) => item === weak
      expect(classify(exact.title, [weak], null, undefined, owned).status).not.toBe('library')
      expect(classify(exact.title, [weak, exact], null, undefined, owned).picked).toBe(exact)
    }
  })

  it('正片别名不能让 OVA 冒充正片入库', () => {
    const exact = mk('银河邮局', { seasonId: 1 })
    const ova = mk('晴空来信', { source: 'bgm', type: 'ova', searchAliases: [exact.title] })
    expect(classify(exact.title, [ova], null, undefined, () => true).picked).toBeNull()
    expect(classify(exact.title, [ova], null, undefined, () => true).status).not.toBe('library')
    expect(classify(exact.title, [ova, exact], null, undefined, it => it === ova).picked).toBe(exact)
  })

  it('同源、同名归一和跨源比较均保留冲突版本，即使其中一条已入库', () => {
    const exact = mk('银河邮局', { seasonId: 1, yearSeason: '2024' })
    for (const other of [
      mk(exact.title, { yearSeason: '2001' }), mk('银河·邮局', { yearSeason: '2001' }),
      mk(exact.title, { source: 'bgm', totalEps: 24 }),
      mk(exact.title, { source: 'bgm', sourceTypeLabel: '合集' }),
      mk(exact.title, { source: 'bgm', sourceTypeLabel: 'SP' }),
    ]) {
      for (const items of [[other, exact], [exact, other]]) {
        const row = classify(exact.title, items, null, DEFAULT_ORDER, it => it === other)
        expect(row).toMatchObject({ status: 'review', picked: null, manual: true, ambiguous: true })
        expect(row.candidates).toHaveLength(2)
      }
    }
  })
})

it('只有唯一已登记的完整别名能复用在库正片，重名、错季和番外别名都不能', () => {
  const input = '星际邮差'
  const main = mk('银河邮局', { catalogAliases: [input], source: 'bgm' })
  const owned = (item: BiliItem) => item === main
  expect(classify(input, [main], null, undefined, owned).status).toBe('library')
  expect(classify(input, [main], null).picked).toBeNull()
  expect(classify(input, [main, { ...main, seasonId: 77 }], null, undefined, owned).status).toBe('review')
  for (const other of [{ ...main, type: 'ova' as const }, { ...main, title: '银河邮局 第二季' }]) {
    expect(classify(input, [other], null, undefined, () => true).status).not.toBe('library')
  }
})

it('配音版本的同义写法有明确年份和集数证据，跨源优先复用已在库的版本', () => {
  const input = '银河邮局 粤语版'
  const owned = mk('银河邮局 粤配版', { yearSeason: '2024', source: 'bili' })
  const other = mk(input, { yearSeason: '2024', source: 'iqiyi' })
  const check = (item: BiliItem) => classify(input, [other, item], null, undefined, x => x === item)
  expect(check(owned)).toMatchObject({ status: 'library', inLibraryItem: owned })
  expect(check({ ...owned, totalEps: 33 }).status).not.toBe('library')
  expect(check({ ...owned, title: '银河邮局 国语版' }).status).not.toBe('library')
})
