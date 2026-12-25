import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchBgmBrowse, fetchBgmCalendarSnapshot, fetchBgmSearch, fetchBgmSubject, fetchBgmTags } from '@/lib/bgmDiscover'

afterEach(() => vi.unstubAllGlobals())

function mockFetch(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)))
}

describe('Bangumi 发现数据', () => {
  it('每日放送按星期归并，卡片取中文名、400px 封面和评分', async () => {
    mockFetch({
      ok: true,
      fetchedAt: 1765120000000,
      days: [{
        weekday: { id: 1, cn: '星期一' },
        items: [{
          id: 390200,
          name: '列女战纪：女娲石记',
          name_cn: '列女战纪：女娲石记',
          air_date: '2026-10-05',
          images: { common: 'https://bgmimg.example/c.jpg' },
          rating: { score: 3.9 },
          collection: { doing: 40, collect: 320 },
        }],
      }],
    })

    const { days, fetchedAt } = await fetchBgmCalendarSnapshot()
    expect(fetchedAt).toBe(1765120000000)
    expect(days).toHaveLength(1)
    expect(days[0].id).toBe(1)
    expect(days[0].label).toBe('星期一')
    expect(days[0].items[0]).toMatchObject({
      id: 390200,
      title: '列女战纪：女娲石记',
      cover: 'https://bgmimg.example/c.jpg',
      score: 3.9,
      date: '2026-10-05',
      watching: 40,
      collection: 360,
    })
  })

  it('高分榜保留总分和集数，空条目会被过滤', async () => {
    mockFetch({
      ok: true,
      total: 9147,
      offset: 0,
      items: [
        {
          id: 326,
          name: '攻殻機動隊 S.A.C. 2nd GIG',
          name_cn: '攻壳机动队 S.A.C. 2nd GIG',
          date: '2004-01-01',
          eps: 26,
          rating: { score: 9.2 },
          images: { common: 'https://bgmimg.example/326.jpg' },
        },
        { id: 0, name: '' },
      ],
    })

    const page = await fetchBgmBrowse('rank', 0)
    expect(page.total).toBe(9147)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      id: 326,
      title: '攻壳机动队 S.A.C. 2nd GIG',
      score: 9.2,
      totalEps: 26,
    })
  })

  it('按分类搜索保留平台、分类标签、排名和收藏数', async () => {
    mockFetch({
      ok: true,
      total: 5484,
      offset: 20,
      limit: 20,
      tags: ['剧场版', '奇幻'],
      items: [{
        id: 3150,
        name: '劇場版 魔法陣グルグル',
        name_cn: '剧场版 咕噜咕噜魔法阵',
        date: '1996-04-20',
        eps: 1,
        platform: '剧场版',
        rating: { score: 7.3, rank: 0 },
        collection: { wish: 38, collect: 66, doing: 5 },
        tags: [{ name: '剧场版' }, { name: '奇幻' }, { name: '恋爱' }, { name: '1996' }],
        images: { common: 'https://bgmimg.example/3150.jpg' },
      }],
    })

    const page = await fetchBgmTags(['剧场版', '奇幻'], 20)
    const [url] = vi.mocked(fetch).mock.calls[0]
    const params = new URL(String(url), 'http://localhost').searchParams
    expect(params.getAll('tag')).toEqual(['剧场版', '奇幻'])
    expect(params.get('offset')).toBe('20')
    expect(page.total).toBe(5484)
    expect(page.items[0]).toMatchObject({
      id: 3150,
      platform: '剧场版',
      score: 7.3,
      collection: 109,
    })
    expect(page.items[0].tags).toEqual(['剧场版', '奇幻', '恋爱'])
  })

  it.each([undefined, ['国产']])('拒绝未应用第二个标签的频道结果：%j', async (tags) => {
    mockFetch({ ok: true, total: 1, offset: 0, limit: 20, tags, items: [{ id: 244008, name_cn: '刺客伍六七' }] })
    await expect(fetchBgmTags(['国产', '仙侠'], 0)).rejects.toThrow('不支持新版目录分页')
  })

  it('全库用热度目录接口，且不会收下旧服务截断的页码', async () => {
    mockFetch({ ok: true, offset: 3020, total: 3021, limit: 20, tags: [], items: [{ id: 3150, name_cn: '最后一个作品' }] })
    const page = await fetchBgmTags([], 3020)
    expect(fetch).toHaveBeenCalledWith('/api/bgm/browse?sort=heat&offset=3020', { signal: undefined })
    expect(page.offset).toBe(3020)

    mockFetch({ ok: true, offset: 3000, total: 3021, limit: 20, tags: [], items: [] })
    await expect(fetchBgmTags([], 3020)).rejects.toThrow('不支持新版目录分页')
  })

  it('番名搜索兼容搜索接口返回的字段并编码关键词', async () => {
    mockFetch({ ok: true, items: [{ seasonId: 548156, title: '青之箱 第二季', yearSeason: '2026', sourceTypeLabel: 'TV', totalEps: 24 }] })
    const page = await fetchBgmSearch('青之箱 & TV')
    expect(fetch).toHaveBeenCalledWith('/api/bgm/search?kw=%E9%9D%92%E4%B9%8B%E7%AE%B1%20%26%20TV', { signal: undefined })
    expect(page.items[0]).toMatchObject({ id: 548156, title: '青之箱 第二季', date: '2026', platform: 'TV', totalEps: 24 })
  })

  it('条目详情保留简介、日期、评分和分集', async () => {
    mockFetch({
      ok: true,
      seasonId: 458926,
      title: '光阴之外',
      cover: 'https://bgmimg.example/458926.jpg',
      totalEps: 26,
      airedEps: 26,
      summary: '天地是万物众生的客舍。',
      score: 6.9,
      airDate: '2025-12-28',
      tags: ['国产', '玄幻'],
      episodes: [{ no: 1, title: '杀 为了活着' }],
    })

    const subject = await fetchBgmSubject(458926)
    expect(subject).toMatchObject({
      id: 458926,
      title: '光阴之外',
      score: 6.9,
      date: '2025-12-28',
      airedEps: 26,
      summary: '天地是万物众生的客舍。',
    })
    expect(subject.tags).toEqual(['国产', '玄幻'])
    expect(subject.episodes).toEqual([{ no: 1, title: '杀 为了活着' }])
  })
})
