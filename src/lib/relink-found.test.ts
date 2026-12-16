import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { absorbSeason, findMissingSeasons, itemSeasonNo, matchSeason, relinkSeries, seasonNoOf } from '@/lib/series'
import type { BiliItem, Season } from '@/types'

/**
 * 「重新检索不到《葬送的芙莉莲 第二季》，集数名也不对」这一类问题。
 *
 * 用户的原话：「为啥重新检索不到葬送的芙莉莲第 2 季，对应的集数名称也不对，
 * 记住要修好这一类问题」。
 *
 * 两个根因，都是「拿字符串当身份」：
 *
 * 1. **只搜主源就不往下问了。** 芙莉莲在 B 站只有第一季（和中配版），
 *    第二季只挂在 Bangumi 上。旧逻辑只要 B 站返回了东西，就再也不问 Bangumi。
 * 2. **靠季名子串认季。** 源给的是「第二季」，库里存的是「第 2 季」，
 *    `title.includes('第2季')` 一条都对不上，于是这一季永远匹配不上条目，
 *    集数名就一直是别季的（28 条「冒险的结束」挂在第 2 季上）。
 *
 * 这里钉死的是：**「这是第几季」比「这叫什么」更靠得住。**
 */

type Item = BiliItem

const item = (
  seasonId: number,
  title: string,
  opts: { source?: 'bili' | 'bgm'; totalEps?: number | null; standalone?: boolean } = {}
): Item => ({
  seasonId,
  source: opts.source ?? 'bgm',
  title,
  cover: null,
  indexShow: opts.totalEps ? `全${opts.totalEps}话` : '',
  totalEps: opts.totalEps ?? null,
  airedEps: null,
  type: 'tv',
  styles: '',
  yearSeason: null,
  episodes: [],
  standalone: opts.standalone,
})

const eps = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => ({ no: i + 1, title: `${prefix}第 ${i + 1} 话` }))

/** 按路径打桩；detail 按「路径?参数」精确匹配 */
function mockApi(cfg: {
  bili?: Item[]
  bgm?: Item[]
  detail?: Record<string, { no: number; title: string }[]>
}) {
  const calls: string[] = []
  vi.stubGlobal('fetch', (async (url: string) => {
    const u = String(url)
    calls.push(u)
    if (cfg.detail && u in cfg.detail) {
      return { json: async () => ({ ok: true, episodes: cfg.detail![u] }) }
    }
    const path = u.split('?')[0]
    const items = path === '/api/bili/search' ? cfg.bili : path === '/api/bgm/search' ? cfg.bgm : undefined
    if (!items) return { json: async () => ({ ok: false, error: '没这个接口' }) }
    return { json: async () => ({ ok: true, items }) }
  }) as never)
  return calls
}

let seq = 0
const season = (p: Partial<Season> & { id?: string; label: string; order: number }): Season => ({
  id: p.id ?? `s${(seq += 1)}`,
  workId: p.workId ?? 'w1',
  totalEps: p.totalEps ?? null,
  airedEps: p.airedEps ?? null,
  watchedEps: p.watchedEps ?? 0,
  status: p.status ?? 'wish',
  prevStatus: null,
  startedAt: null,
  finishedAt: null,
  lastWatchedAt: null,
  updatedAt: 1,
  biliSeasonId: null,
  sourceId: p.sourceId ?? null,
  coverUrl: null,
  source: p.source ?? 'bili',
  episodes: p.episodes ?? null,
  kind: p.kind,
  label: p.label,
  order: p.order,
})

async function seedFrieren() {
  await db.works.add({
    id: 'w1',
    title: '葬送的芙莉莲',
    titleOriginal: null,
    aliases: [],
    type: 'tv',
    coverUrl: null,
    coverSeed: '葬送的芙莉莲',
    biliSeasonId: 46089,
    bgmId: null,
    pinned: false,
    deletedAt: null,
    yearSeason: '2023',
    createdAt: 1,
    updatedAt: 1,
  })
  await db.seasons.bulkAdd([
    // 第一季：B 站收的，28 集，分集是真的
    season({
      id: 's1',
      label: '第 1 季',
      order: 1,
      source: 'bili',
      sourceId: 46089,
      totalEps: 28,
      episodes: eps(28, 'S1'),
    }),
    // 第二季：当年手动加/补进来的，**没有任何 id**，
    // 分集却是第一季的 28 条——这就是用户看到的「集数名称不对」
    season({
      id: 's2',
      label: '第 2 季',
      order: 2,
      sourceId: null,
      totalEps: 28,
      episodes: eps(28, 'S1'),
    }),
  ])
}

beforeEach(async () => {
  seq = 0
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('季号：认出「这一条是第几季」', () => {
  it('条目：名字里写着的季号，或「名字就是系列名」= 第 1 季', () => {
    expect(itemSeasonNo(item(1, '葬送的芙莉莲 第二季'))).toBe(2)
    expect(itemSeasonNo(item(2, '葬送的芙莉莲'))).toBe(1)
    // 有篇名又没编号：认不出就不认，交给「来源 + id」
    expect(itemSeasonNo(item(3, '鬼灭之刃 刀匠村篇', { source: 'bili' }))).toBeNull()
    // 番外不占季号，也不许被当成第一季
    expect(itemSeasonNo(item(4, '沧元图 元初山番外篇', { standalone: true }))).toBeNull()
  })

  it('库里这一季：季名写着的季号，空季名按当前季号算，篇名认不出', () => {
    expect(seasonNoOf({ label: '第 2 季', order: 5 })).toBe(2)
    expect(seasonNoOf({ label: '第二季', order: 5 })).toBe(2)
    expect(seasonNoOf({ label: '', order: 3 })).toBe(3)
    expect(seasonNoOf({ label: '柱训练篇', order: 2 })).toBeNull()
  })

  it('「第 2 季」和「第二季」是同一季，跨源也是同一季', () => {
    const seasons = [
      season({ id: 'a', label: '第 1 季', order: 1, source: 'bili', sourceId: 46089 }),
      season({ id: 'b', label: '第 2 季', order: 2 }),
    ]
    expect(matchSeason(seasons, item(515759, '葬送的芙莉莲 第二季'))?.id).toBe('b')
    // 别家的第一季也算「已经有第一季了」——不然换源补季会把第一季收两遍
    expect(matchSeason(seasons, item(400602, '葬送的芙莉莲'))?.id).toBe('a')
  })

  it('番外只按名字认，绝不按季号', () => {
    const seasons = [
      season({ id: 'm', label: '第 1 季', order: 1 }),
      season({ id: 'x', label: '元初山番外篇', order: 2, kind: 'extra' }),
    ]
    expect(matchSeason(seasons, item(516413, '沧元图 元初山番外篇', { standalone: true }))?.id).toBe('x')
    expect(matchSeason(seasons, item(516414, '沧元图 东宁府番外篇', { standalone: true }))).toBeNull()
  })
})

describe('重新检索（relinkSeries）', () => {
  it('没有 id 的第二季：去别家认领，集数和分集一起换成它自己的', async () => {
    await seedFrieren()
    mockApi({
      // B 站只有第一季（和一条中配版）——第二季根本不在这里
      bili: [
        item(46089, '葬送的芙莉莲', { source: 'bili', totalEps: 28 }),
        item(102261, '葬送的芙莉莲 中配版', { source: 'bili', totalEps: 28 }),
      ],
      bgm: [
        item(400602, '葬送的芙莉莲', { totalEps: 28 }),
        item(515759, '葬送的芙莉莲 第二季', { totalEps: 10 }),
      ],
      detail: {
        '/api/bili/season?id=46089': eps(28, 'S1'),
        '/api/bgm/subject?id=515759': eps(10, 'S2'),
      },
    })

    const r = await relinkSeries('w1')
    expect(r.error).toBeNull()
    expect(r.updated).toBe(2)
    expect(r.linked).toBe(1)
    expect(r.foreign).toBe(1)
    expect(r.unmatched).toBe(0)

    const s2 = await db.seasons.get('s2')
    expect(s2?.sourceId).toBe(515759)
    expect(s2?.source).toBe('bgm')
    // 季名换成数据源原话，不再自己编「第 2 季」
    expect(s2?.label).toBe('第二季')
    expect(s2?.totalEps).toBe(10)
    // ★ 分集终于是第二季自己的了，不是那 28 条「冒险的结束」
    expect(s2?.episodes).toHaveLength(10)
    expect(s2?.episodes?.[0].title).toBe('S2第 1 话')

    // 第一季有 id，走详情直查，分集原样
    const s1 = await db.seasons.get('s1')
    expect(s1?.episodes).toHaveLength(28)
    expect(s1?.episodes?.[0].title).toBe('S1第 1 话')
  })

  it('主源一条都搜不到时才换源；换来的季如实记账', async () => {
    await seedFrieren()
    mockApi({
      bili: [],
      bgm: [item(515759, '葬送的芙莉莲 第二季', { totalEps: 10 })],
      detail: {
        // 第一季是 B 站的条目，B 站搜不到也不影响按 id 直查详情
        '/api/bili/season?id=46089': eps(28, 'S1'),
        '/api/bgm/subject?id=515759': eps(10, 'S2'),
      },
    })
    const r = await relinkSeries('w1')
    expect(r.linked).toBe(1)
    expect(r.foreign).toBe(1)
    expect(r.unmatched).toBe(0)
    expect(r.failed).toBe(0)
    expect((await db.seasons.get('s2'))?.episodes).toHaveLength(10)
    // 第一季那条 id 是 B 站的，B 站搜不到但详情还能直查
    expect(r.updated).toBe(2)
  })

  it('详情拉不到算「没拉到」，不算「没对上」——两者的处理建议不一样', async () => {
    await seedFrieren()
    mockApi({ bili: [], bgm: [] })
    const r = await relinkSeries('w1')
    expect(r.updated).toBe(0)
    expect(r.failed).toBe(1)
    expect(r.unmatched).toBe(1)
    // 一季都没对上：什么都不写
    expect((await db.seasons.get('s2'))?.sourceId).toBeNull()
  })

  it('源上没有这一季：如实说「没对上」，既不乱改也不清掉别人的数据', async () => {
    await seedFrieren()
    mockApi({
      bili: [item(46089, '葬送的芙莉莲', { source: 'bili', totalEps: 28 })],
      bgm: [item(400602, '葬送的芙莉莲', { totalEps: 28 })],
      detail: { '/api/bili/season?id=46089': eps(28, 'S1') },
    })
    const r = await relinkSeries('w1')
    expect(r.linked).toBe(0)
    expect(r.unmatched).toBe(1)
    // 没认领到就不动它：宁可不改，不能把数据改成猜的
    expect((await db.seasons.get('s2'))?.sourceId).toBeNull()
  })
})

describe('补齐缺的季度（findMissingSeasons）', () => {
  it('主源有结果但缺季时，去另一家找：第二季只在 Bangumi 上', async () => {
    await seedFrieren()
    await db.seasons.delete('s2') // 只剩第一季
    mockApi({
      bili: [
        item(46089, '葬送的芙莉莲', { source: 'bili', totalEps: 28 }),
        item(102261, '葬送的芙莉莲 中配版', { source: 'bili', totalEps: 28 }),
      ],
      bgm: [
        item(400602, '葬送的芙莉莲', { totalEps: 28 }),
        item(515759, '葬送的芙莉莲 第二季', { totalEps: 10 }),
      ],
    })

    const r = await findMissingSeasons('w1', '葬送的芙莉莲')
    expect(r.error).toBeNull()
    // 只补第二季：中配版不算季，别家的第一季也不算缺
    expect(r.items.map((it) => it.title)).toEqual(['葬送的芙莉莲 第二季'])
    expect(r.mixed).toBe(true)
  })

  it('主源自己能补齐就不去别家，也不重复报第一季', async () => {
    await db.works.add({
      id: 'w1',
      title: '葬送的芙莉莲',
      titleOriginal: null,
      aliases: [],
      type: 'tv',
      coverUrl: null,
      coverSeed: 'x',
      biliSeasonId: 46089,
      bgmId: null,
      pinned: false,
      deletedAt: null,
      yearSeason: null,
      createdAt: 1,
      updatedAt: 1,
    })
    await db.seasons.add(
      season({ id: 's1', label: '第 1 季', order: 1, source: 'bili', sourceId: 46089 })
    )
    mockApi({
      bili: [
        item(46089, '葬送的芙莉莲', { source: 'bili', totalEps: 28 }),
        item(515759, '葬送的芙莉莲 第二季', { source: 'bili', totalEps: 10 }),
      ],
      bgm: [item(515759, '葬送的芙莉莲 第二季', { totalEps: 10 })],
    })
    const r = await findMissingSeasons('w1', '葬送的芙莉莲')
    expect(r.items.map((it) => it.title)).toEqual(['葬送的芙莉莲 第二季'])
    expect(r.mixed).toBe(false)
  })
})

describe('合并两季时分集跟着身份走（absorbSeason）', () => {
  it('留下的那条没有 id：采用有 id 那份的 id 和分集', async () => {
    const keep = season({ id: 'k', label: '第 2 季', order: 2, episodes: eps(28, 'S1') })
    const lose = season({
      id: 'l',
      label: '第 2 季',
      order: 3,
      source: 'bgm',
      sourceId: 515759,
      totalEps: 10,
      episodes: eps(10, 'S2'),
    })
    await db.seasons.bulkAdd([keep, lose])
    await absorbSeason(keep, lose, Date.now())

    const got = await db.seasons.get('k')
    expect(got?.sourceId).toBe(515759)
    expect(got?.source).toBe('bgm')
    expect(got?.totalEps).toBe(10)
    // 关键：不能再留着那 28 条别季的分集
    expect(got?.episodes).toHaveLength(10)
    expect(got?.episodes?.[0].title).toBe('S2第 1 话')
  })
})
