import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendSeasons, collectSearchItem, dedupeRemote } from '@/lib/series'
import {
  bangumiHomeUrl,
  bangumiSubjectUrl,
  detailPath,
  externalPage,
  iqiyiPageUrl,
  sameSourceItem,
  sourceIdOf,
  sourceItemKey,
  tencentCidOf,
} from '@/lib/source'
import { createWork, db } from '@/db'
import type { BiliItem } from '@/types'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
})

afterEach(() => vi.unstubAllEnvs())

describe('Bangumi 网页入口', () => {
  it('默认打开网页镜像，不把 API 镜像当网页', () => {
    expect(bangumiHomeUrl()).toBe('https://bgm.lat/')
    expect(bangumiSubjectUrl(458926)).toBe('https://bgm.lat/subject/458926')
  })

  it('可以用 VITE_BANGUMI_WEB_BASE 换镜像，并收掉末尾斜杠', () => {
    vi.stubEnv('VITE_BANGUMI_WEB_BASE', ' https://mirror.example/bgm/ ')
    expect(bangumiHomeUrl()).toBe('https://mirror.example/bgm/')
    expect(bangumiSubjectUrl(1)).toBe('https://mirror.example/bgm/subject/1')
  })

  it('没有 subject id 时不生成假链接', () => {
    expect(bangumiSubjectUrl(null)).toBeNull()
    expect(bangumiSubjectUrl(0)).toBeNull()
  })
})

function item(id: number, source?: BiliItem['source'], title = '庆余年'): BiliItem {
  return {
    seasonId: id,
    source,
    title,
    cover: null,
    indexShow: '更新至30集',
    totalEps: null,
    airedEps: 30,
    type: 'tv',
    styles: '',
    yearSeason: '2019',
    episodes: [],
  }
}

describe('外站条目的身份判断', () => {
  it('外站季的 sourceId 为 qipuId，不再靠 null 的 biliSeasonId', () => {
    expect(sourceIdOf({ sourceId: 217508814, biliSeasonId: null })).toBe(217508814)
  })

  it('老数据没有 sourceId 时回退到 biliSeasonId', () => {
    expect(sourceIdOf({ biliSeasonId: 12345 })).toBe(12345)
  })

  it('同一 qipuId + 同一来源才算同一条', () => {
    const it = item(217508814, 'iqiyi')
    expect(sameSourceItem({ sourceId: 217508814, biliSeasonId: null, source: 'iqiyi' }, it)).toBe(true)
    expect(sameSourceItem({ sourceId: 217508814, biliSeasonId: null, source: 'bgm' }, it)).toBe(false)
  })

  it('B 站与外站 id 撞号时不会误判为同一条', () => {
    const it = item(999, 'iqiyi')
    expect(sameSourceItem({ sourceId: 999, source: 'bili' }, it)).toBe(false)
  })

  it('id 为 null 的条目永远不算已在库', () => {
    expect(sameSourceItem({ sourceId: null, biliSeasonId: null }, item(1))).toBe(false)
  })
})

it('腾讯直搜与旧聚合按专辑 CID 去重，原版与合集仍是独立条目', async () => {
  const original = { ...item(12, 'iqiyi', '完美世界'), pageUrl: 'https://v.qq.com/x/cover/mcv8hkc8zk8lnov.html',
    totalEps: 338, airedEps: 288, directSearch: true }
  const aggregate = { ...item(13, 'iqiyi', '完美世界'),
    pageUrl: 'https://www.iqiyi.com/common/redirect.html?url=' + encodeURIComponent('https://v.qq.com/x/cover/mcv8hkc8zk8lnov/episode.html') }
  const compilation = { ...original, title: '完美世界合集篇', pageUrl: 'https://v.qq.com/x/cover/mzc00200a826n7i.html' }
  expect(sourceItemKey(original)).toBe(sourceItemKey(aggregate))
  expect(tencentCidOf('https://v.qq.com/x/cover/mcv8hkc8zk8lnov-clip.html')).toBeNull()
  expect(dedupeRemote([original, aggregate, compilation]).map((it) => it.airedEps)).toEqual([288, 288])
  expect(dedupeRemote([{ ...original, totalEps: null, airedEps: null }, aggregate])[0].airedEps).toBeNull()
  await collectSearchItem(aggregate)
  expect(sameSourceItem((await db.seasons.toArray())[0], original)).toBe(true)
  expect(await collectSearchItem(original)).toBe(false)
  expect(await collectSearchItem(compilation)).toBe(true)
  expect(await db.seasons.count()).toBe(2)
})

describe('详情刷新路径', () => {
  it('外站季不查 B 站详情（qipuId 不是 B 站 season id）', () => {
    expect(detailPath({ source: 'iqiyi', biliSeasonId: 217508814 })).toBeNull()
    expect(detailPath({ source: 'iqiyi', biliSeasonId: null })).toBeNull()
  })

  it('B 站与 Bangumi 各走各的路径', () => {
    expect(detailPath({ source: 'bili', biliSeasonId: 123 })).toBe('/api/bili/season?id=123')
    expect(detailPath({ source: 'bgm', biliSeasonId: 456 })).toBe('/api/bgm/subject?id=456')
  })

  it('只有 sourceId 没有 biliSeasonId 时照样找得到详情', () => {
    // 新数据以 sourceId 为准；这条曾经因为只读 biliSeasonId 而拿不到路径，详情永远不刷新
    expect(detailPath({ source: 'bili', sourceId: 789, biliSeasonId: null })).toBe(
      '/api/bili/season?id=789'
    )
    expect(detailPath({ source: 'bgm', sourceId: 790, biliSeasonId: null })).toBe(
      '/api/bgm/subject?id=790'
    )
  })

  it('腾讯跳转链能认出来，走腾讯详情而不是爱奇艺', () => {
    const pageUrl = 'https://www.iqiyi.com/common/redirect.html?url=https%3A%2F%2Fv.qq.com%2Fx%2Fcover%2Fmzc00200aaogpgh%2Fr0047gdjpw6.html'
    expect(tencentCidOf(pageUrl)).toBe('mzc00200aaogpgh')
    expect(detailPath({ source: 'iqiyi', sourceId: 6944851097306914, pageUrl }))
      .toBe('/api/tencent/show?cid=mzc00200aaogpgh')
    expect(externalPage(pageUrl)).toBe(true)
  })

  it('爱奇艺自己的页面走爱奇艺详情', () => {
    const pageUrl = 'https://www.iqiyi.com/v_1d74ab0t9ug.html'
    expect(iqiyiPageUrl(pageUrl)).toBe(true)
    expect(detailPath({ source: 'iqiyi', sourceId: 5305224104606401, pageUrl }))
      .toBe('/api/iqiyi/show?aid=5305224104606401')
  })

  it('不认识的链接不生成详情路径，避免把任意 URL 当代理', () => {
    const pageUrl = 'https://example.com/x/cover/abc.html'
    expect(tencentCidOf(pageUrl)).toBeNull()
    expect(externalPage(pageUrl)).toBe(false)
    expect(detailPath({ source: 'iqiyi', sourceId: 1, pageUrl })).toBeNull()
  })
})

describe('外站季落库（回归：两条路径行为不一致）', () => {
  it('单条收录外站番：sourceId 存 qipuId，biliSeasonId 保持 null', async () => {
    const { season } = await createWork({
      title: '庆余年', source: 'iqiyi', sourceId: 217508814, biliSeasonId: null,
    })
    expect(season.sourceId).toBe(217508814)
    expect(season.biliSeasonId).toBeNull()
    expect(sameSourceItem(season, item(217508814, 'iqiyi'))).toBe(true)
  })

  it('批量补季时：qipuId 不能写进 biliSeasonId，否则详情页会查错', async () => {
    const { work } = await createWork({ title: '庆余年' })
    /*
     * 补的必须是**另一季**：库里已经有第 1 季了，
     * 再补一条同名的「庆余年」会被判成同一季跳过（跨源也要判重），
     * 那样这条断言就变成空跑。这里显式补「第二季」。
     */
    await appendSeasons(work.id, [item(217508814, 'iqiyi', '庆余年 第二季')])
    const [added] = await db.seasons.where('workId').equals(work.id).toArray()
    const extra = await db.seasons.where('workId').equals(work.id).toArray()

    // createWork 自带第 1 季，appendSeasons 补进第 2 季
    const batch = extra.find((s) => s.id !== added.id) ?? added
    expect(extra).toHaveLength(2)
    expect(batch.sourceId).toBe(217508814)
    expect(batch.biliSeasonId).toBeNull()
  })

  it('同一 qipuId 的外站季不会被重复补进同一个作品', async () => {
    const { work } = await createWork({ title: '庆余年', source: 'iqiyi', sourceId: 217508814 })
    await appendSeasons(work.id, [item(217508814, 'iqiyi')])
    const before = await db.seasons.where('workId').equals(work.id).count()

    const { added } = await appendSeasons(work.id, [item(217508814, 'iqiyi')])
    const after = await db.seasons.where('workId').equals(work.id).count()

    expect(added).toHaveLength(0)
    expect(after).toBe(before)
  })
})
