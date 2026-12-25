import { describe, expect, it } from 'vitest'
import { filterByRegion, filterByType, putLibraryFirst, sortRows } from '@/lib/sort'
import type { MediaType, Season, SeasonRow, Work } from '@/types'

let seq = 0
function makeRow(opts: {
  title: string
  workId?: string
  type?: MediaType
  order?: number
  pinned?: boolean
  /** 已看集数。进度不再由 `percent` 直接喂，得从季数据算出来 */
  watched?: number
  total?: number | null
  aired?: number | null
  updatedAt?: number
  seasonUpdatedAt?: number
  lastWatchedAt?: number | null
  /** 产地；不传就是「未标注」 */
  origin?: 'cn' | 'jp' | 'other'
}): SeasonRow {
  seq += 1
  const workId = opts.workId ?? `w${seq}`
  const work = {
    id: workId,
    title: opts.title,
    titleOriginal: null,
    aliases: [],
    type: opts.type ?? 'tv',
    coverUrl: null,
    coverSeed: opts.title,
    biliSeasonId: null,
    bgmId: null,
    pinned: opts.pinned ?? false,
    deletedAt: null,
    yearSeason: null,
    origin: opts.origin ?? null,
    createdAt: seq,
    updatedAt: opts.updatedAt ?? seq,
  } as Work
  const season = {
    id: `s${seq}`,
    workId,
    label: `第 ${opts.order ?? 1} 季`,
    order: opts.order ?? 1,
    totalEps: opts.total === undefined ? 12 : opts.total,
    airedEps: opts.aired === undefined ? 12 : opts.aired,
    watchedEps: opts.watched ?? 0,
    status: 'watching',
    prevStatus: null,
    startedAt: null,
    finishedAt: null,
    lastWatchedAt: opts.lastWatchedAt ?? null,
    updatedAt: opts.seasonUpdatedAt ?? seq,
  } as Season
  return {
    work,
    season,
    multi: (opts.order ?? 1) > 1,
  } as SeasonRow
}

describe('排序', () => {
  it('置顶的永远排最前，不管其他规则', () => {
    const rows = [
      makeRow({ title: '阿', updatedAt: 100 }),
      makeRow({ title: 'Z', updatedAt: 1, pinned: true }),
    ]
    for (const key of ['recent', 'title', 'progress'] as const) {
      expect(sortRows(rows, key)[0].work.title).toBe('Z')
    }
  })

  it('同一部作品的季必须相邻且按季号升序', () => {
    const rows = [
      makeRow({ title: '鬼灭之刃', workId: 'g', order: 2, updatedAt: 50 }),
      makeRow({ title: '鬼灭之刃', workId: 'g', order: 1, updatedAt: 10 }),
      makeRow({ title: '迷宫饭', updatedAt: 30 }),
    ]
    const out = sortRows(rows, 'recent')
    expect(out.map((r) => r.season.order)).toEqual([1, 2, 1])
    expect(out[0].work.id).toBe('g')
    expect(out[1].work.id).toBe('g')
  })

  it('最近：按最新活动时间倒序', () => {
    const rows = [
      makeRow({ title: 'A', updatedAt: 10 }),
      makeRow({ title: 'B', updatedAt: 90 }),
      makeRow({ title: 'C', updatedAt: 50 }),
    ]
    expect(sortRows(rows, 'recent').map((r) => r.work.title)).toEqual(['B', 'C', 'A'])
  })

  it('最近：只改了季资料（没记进度）也要往前挪', () => {
    const rows = [
      makeRow({ title: 'A', updatedAt: 1, seasonUpdatedAt: 10 }),
      makeRow({ title: 'B', updatedAt: 1, seasonUpdatedAt: 90 }),
      makeRow({ title: 'C', updatedAt: 1, seasonUpdatedAt: 50 }),
    ]
    expect(sortRows(rows, 'recent').map((r) => r.work.title)).toEqual(['B', 'C', 'A'])
  })

  it('最近：记进度和改资料取更晚的那个', () => {
    const rows = [
      makeRow({ title: '改过资料', updatedAt: 80, lastWatchedAt: 5 }),
      makeRow({ title: '刚记进度', updatedAt: 1, lastWatchedAt: 95, seasonUpdatedAt: 95 }),
    ]
    expect(sortRows(rows, 'recent').map((r) => r.work.title)).toEqual(['刚记进度', '改过资料'])
  })

  it('最近：整组按组内最新那一季排，不看第一季多旧', () => {
    // 甲的第一季一个月没动，但第二季刚看完 —— 整组应该顶到最前
    const a1 = makeRow({ title: '甲', workId: 'wa', order: 1, updatedAt: 1, lastWatchedAt: 1, seasonUpdatedAt: 1 })
    const a2 = makeRow({ title: '甲', workId: 'wa', order: 2, updatedAt: 1, lastWatchedAt: 900, seasonUpdatedAt: 900 })
    const b = makeRow({ title: '乙', workId: 'wb', updatedAt: 500, lastWatchedAt: 500, seasonUpdatedAt: 500 })
    const out = sortRows([a1, a2, b], 'recent')
    expect(out.map((r) => r.work.title)).toEqual(['甲', '甲', '乙'])
    expect(out.map((r) => r.season.order)).toEqual([1, 2, 1])
  })

  it('最近：同一组的两季不会因为时间不同被打散', () => {
    const a2 = makeRow({ title: '甲', workId: 'wa', order: 2, updatedAt: 1, lastWatchedAt: 900, seasonUpdatedAt: 900 })
    const a1 = makeRow({ title: '甲', workId: 'wa', order: 1, updatedAt: 1, lastWatchedAt: 1, seasonUpdatedAt: 1 })
    const b = makeRow({ title: '乙', workId: 'wb', updatedAt: 500, lastWatchedAt: 500, seasonUpdatedAt: 500 })
    const c = makeRow({ title: '丙', workId: 'wc', updatedAt: 2000, lastWatchedAt: 2000, seasonUpdatedAt: 2000 })
    const out = sortRows([a2, b, a1, c], 'recent')
    expect(out.map((r) => r.work.title)).toEqual(['丙', '甲', '甲', '乙'])
  })

  it('名称：中文按拼音升序', () => {
    const rows = [
      makeRow({ title: '葬送的芙莉莲' }),
      makeRow({ title: '鬼灭之刃' }),
      makeRow({ title: '冰菓' }),
      makeRow({ title: '进击的巨人' }),
    ]
    // bing < gui < jin < zang
    expect(sortRows(rows, 'title').map((r) => r.work.title)).toEqual([
      '冰菓',
      '鬼灭之刃',
      '进击的巨人',
      '葬送的芙莉莲',
    ])
  })

  it('名称：按拼音/字母序', () => {
    const rows = [
      makeRow({ title: 'C' }),
      makeRow({ title: 'A' }),
      makeRow({ title: 'B' }),
    ]
    expect(sortRows(rows, 'title').map((r) => r.work.title)).toEqual(['A', 'B', 'C'])
  })

  it('名称：符号开头跳过符号，按第一个汉字的拼音排', () => {
    const rows = [
      makeRow({ title: '【我推的孩子】' }), // 剥掉【 → 我 W
      makeRow({ title: '乙' }), // Y
      makeRow({ title: '鬼灭之刃' }), // G
    ]
    // 旧逻辑里【我推的孩子】按符号权重压在最前；现在应该落进 W 位，在乙(Y)前面
    expect(sortRows(rows, 'title').map((r) => r.work.title)).toEqual([
      '鬼灭之刃',
      '【我推的孩子】',
      '乙',
    ])
  })

  it('名称：符号开头的英文名跳到第一个字母', () => {
    const rows = [
      makeRow({ title: '×××HOLiC' }), // 剥掉 ××× → H
      makeRow({ title: '进击的巨人' }), // J
      makeRow({ title: '冰菓' }), // B
    ]
    expect(sortRows(rows, 'title').map((r) => r.work.title)).toEqual([
      '冰菓',
      '×××HOLiC',
      '进击的巨人',
    ])
  })

  it('名称：感叹号开头同样跳过', () => {
    const rows = [
      makeRow({ title: '迷宫饭' }), // M
      makeRow({ title: '!!女王之刃' }), // 剥掉!! → 女 N
      makeRow({ title: '鬼灭之刃' }), // G
    ]
    expect(sortRows(rows, 'title').map((r) => r.work.title)).toEqual([
      '鬼灭之刃',
      '迷宫饭',
      '!!女王之刃',
    ])
  })

  it('名称：数字开头跳到第一个汉字（《3月的狮子》按月排）', () => {
    const rows = [
      makeRow({ title: '3月的狮子' }), // 剥掉 3 → 月 M
      makeRow({ title: '迷宫饭' }), // M
      makeRow({ title: '鬼灭之刃' }), // G
    ]
    // 两个都落 M 位：月的拼音 m vs 迷 m，逐字符比出稳定顺序即可，只断言都在鬼灭之后
    const out = sortRows(rows, 'title').map((r) => r.work.title)
    expect(out[0]).toBe('鬼灭之刃')
    expect(new Set(out)).toEqual(new Set(['3月的狮子', '迷宫饭', '鬼灭之刃']))
  })

  it('名称：剥不出字母的（纯数字/纯符号）不崩、落在最前的桶里且顺序稳定', () => {
    const rows = [
      makeRow({ title: '86' }),
      makeRow({ title: '!!!' }),
      makeRow({ title: '鬼灭之刃' }),
    ]
    const out = sortRows(rows, 'title').map((r) => r.work.title)
    expect(out).toHaveLength(3)
    // 识别不到首字母的进 -1 桶排最前，能识别的按拼音序在后
    expect(out[2]).toBe('鬼灭之刃')
    // 跑两次结果一致（稳定）
    expect(sortRows(rows, 'title').map((r) => r.work.title)).toEqual(out)
  })

  it('名称：同键时按原标题保证确定性', () => {
    const rows = [
      makeRow({ title: '!!女王之刃' }),
      makeRow({ title: '!!女王之刃 第二季' }),
    ]
    const out = sortRows(rows, 'title')
    expect(out.map((r) => r.work.title)).toEqual(['!!女王之刃', '!!女王之刃 第二季'])
  })

  it('进度：看得多的在前，集数未知的排最后', () => {
    const rows = [
      // 两样都没有：百分比算不出来
      makeRow({ title: 'unknown', total: null, aired: null }),
      makeRow({ title: 'half', watched: 6 }),
      makeRow({ title: 'done', watched: 12 }),
    ]
    expect(sortRows(rows, 'progress').map((r) => r.work.title)).toEqual([
      'done',
      'half',
      'unknown',
    ])
  })

  it('进度：百分比相同，最近修改的在前', () => {
    const rows = [
      makeRow({ title: '旧', watched: 6, updatedAt: 10 }),
      makeRow({ title: '新', watched: 6, updatedAt: 90 }),
    ]
    expect(sortRows(rows, 'progress').map((r) => r.work.title)).toEqual(['新', '旧'])
  })

  it('进度：多季作品的几季必须挨着，不能被别的作品插进来', () => {
    /*
     * 回归用例。原来按「单季百分比」比，而组内又先比季号，
     * 比较器就不满足传递性了：A 的 s1(100%) > B(50%) > A 的 s2(0%)。
     * 结果 A2 被一路挤到所有 50% 的作品后面——同一部作品的两季拆到了列表两头。
     * 现在先按作品级整体百分比比。
     */
    const rows = [
      makeRow({ title: 'A', workId: 'A', order: 1, watched: 12 }),
      makeRow({ title: 'A', workId: 'A', order: 2, watched: 0 }),
      ...['B', 'C', 'D', 'E', 'F', 'G'].map((t) => makeRow({ title: t, workId: t, watched: 6 })),
    ]
    const idx = sortRows(rows, 'progress').map((r) => `${r.work.title}${r.season.order}`)
    expect(Math.abs(idx.indexOf('A1') - idx.indexOf('A2'))).toBe(1)
    expect(idx.indexOf('A1')).toBeLessThan(idx.indexOf('A2'))
  })

  it('平局：排序键完全相同时，同作品的季仍必须相邻（不依赖输入顺序）', () => {
    /*
     * 回归用例。rows 正常按作品分组构造（A1 A2 B1），但比较器在不同作品的
     * 排序键完全相等时返回 0，靠 Array.sort 的稳定性保留输入顺序——
     * 一旦输入被打乱成 A1 B1 A2，A 的两季就被 B 隔开，违反第一条不变式。
     * 比较器必须在末尾用 work.id 兜底，构成全序，不依赖稳定性。
     */
    const at = { updatedAt: 100, seasonUpdatedAt: 100 }
    const rows = [
      makeRow({ title: 'A', workId: 'A', order: 1, ...at }),
      makeRow({ title: 'B', workId: 'B', ...at }),
      makeRow({ title: 'A', workId: 'A', order: 2, ...at }),
    ]
    for (const key of ['recent', 'progress', 'title'] as const) {
      const out = sortRows(rows, key).map((r) => `${r.work.id}${r.season.order}`)
      expect(out, key).toEqual(['A1', 'A2', 'B1'])
    }
  })

  it('进度：剧场版没填集数也按看没看算，不落到最后', () => {
    const movie = makeRow({ title: '剧场版', type: 'movie', total: null, aired: null, watched: 1 })
    const show = makeRow({ title: '半截番', watched: 6 })
    expect(sortRows([show, movie], 'progress').map((r) => r.work.title)).toEqual([
      '剧场版',
      '半截番',
    ])
  })
})

describe('类型筛选', () => {
  it('all 不筛，具体类型只留那一种', () => {
    const rows = [
      makeRow({ title: 'TV番', type: 'tv' }),
      makeRow({ title: '剧场版', type: 'movie' }),
    ]
    expect(filterByType(rows, 'all')).toHaveLength(2)
    expect(filterByType(rows, 'movie').map((r) => r.work.title)).toEqual(['剧场版'])
  })
})

describe('产地筛选', () => {
  it("'none' 只留没标注的，'other' 只留明确是第三国的", () => {
    const rows = [
      makeRow({ title: '国产', origin: 'cn' }),
      makeRow({ title: '日本', origin: 'jp' }),
      makeRow({ title: '美国', origin: 'other' }),
      makeRow({ title: '没标注' }),
    ]
    expect(filterByRegion(rows, 'all')).toHaveLength(4)
    expect(filterByRegion(rows, 'cn').map((r) => r.work.title)).toEqual(['国产'])
    expect(filterByRegion(rows, 'none').map((r) => r.work.title)).toEqual(['没标注'])
    expect(filterByRegion(rows, 'other').map((r) => r.work.title)).toEqual(['美国'])
  })
})

describe('库内优先', () => {
  it('库内那行提到最前，其余保持原顺序', () => {
    const rows = ['a', 'b', 'c', 'd']
    const lib = new Set(['c'])
    expect(putLibraryFirst(rows, (x) => lib.has(x))).toEqual(['c', 'a', 'b', 'd'])
  })

  it('多个库内行之间不互相重排', () => {
    const rows = ['a', 'b', 'c', 'd']
    const lib = new Set(['b', 'd'])
    expect(putLibraryFirst(rows, (x) => lib.has(x))).toEqual(['b', 'd', 'a', 'c'])
  })

  it('一个都不在库里时原样返回', () => {
    const rows = ['a', 'b', 'c']
    expect(putLibraryFirst(rows, () => false)).toEqual(rows)
  })

  it('不改原数组', () => {
    const rows = ['a', 'b']
    putLibraryFirst(rows, (x) => x === 'b')
    expect(rows).toEqual(['a', 'b'])
  })
})
