import { afterEach, describe, expect, it, vi } from 'vitest'
import { enrichExternalItem, enrichYoukuItem, keepKnownEpisodes, previewSearchItem } from '@/lib/enrich'
import type { BiliItem } from '@/types'

afterEach(() => vi.unstubAllGlobals())

describe('分集补全', () => {
  const saved = [{ no: 1, title: '告白' }, { no: 2, title: '两人的距离' }]

  it('空回包或更短的分集表不覆盖已有资料', () => {
    expect(keepKnownEpisodes(saved, [])).toEqual(saved)
    expect(keepKnownEpisodes(saved, [{ no: 1, title: '告白' }])).toEqual(saved)
  })

  it('保留旧标题，并接受补全的新分集', () => {
    const incoming = [{ no: 1, title: '' }, { no: 2, title: '' }, { no: 3, title: '新的资料' }]
    expect(keepKnownEpisodes(saved, incoming)).toEqual([...saved, incoming[2]])
  })

  it('较短的选集仍可补上旧条目缺失的标题', () => {
    const current = [{ no: 1, title: '' }, saved[1]]
    expect(keepKnownEpisodes(current, [saved[0]])).toEqual(saved)
  })
})

const youku: BiliItem = {
  source: 'iqiyi', site: '优酷', seasonId: 12, title: '示例', type: 'tv', styles: '', cover: null,
  pageUrl: 'https://v.youku.com/v_show/id_XABC==.html', yearSeason: null,
  indexShow: '12集全', totalEps: 12, airedEps: 12, episodes: [],
}

it('预约搜索不拉分集，打开预览也不把占位集数当成正片', async () => {
  const upcoming: BiliItem = {
    ...youku, site: '爱奇艺', pageUrl: 'https://www.iqiyi.com/a_abc.html',
    upcoming: true, indexShow: '即将上线', totalEps: null, airedEps: null,
  }
  const fetcher = vi.fn(async () => Response.json({ ok: true, totalEps: 1, airedEps: null, episodes: [] }))
  vi.stubGlobal('fetch', fetcher)
  expect(await enrichExternalItem(upcoming, undefined, true)).toBe(upcoming)
  expect(fetcher).not.toHaveBeenCalled()
  expect(await previewSearchItem(upcoming, new AbortController().signal)).toBe(upcoming)
  fetcher.mockImplementation(async () => Response.json({ ok: true, totalEps: 12, airedEps: 1, episodes: [{ no: 1, title: '正片' }] }))
  const airing = await previewSearchItem(upcoming, new AbortController().signal)
  expect(airing).toMatchObject({ totalEps: 12, airedEps: 1, indexShow: '更新至 1 集 · 共 12 集' })
  expect(airing.upcoming).toBeUndefined()
})

it('日期型进度补全资料时保留来源日期，不改写成分集列表的数量', async () => {
  const dated: BiliItem = {
    ...youku, site: '爱奇艺', pageUrl: 'https://www.iqiyi.com/v_a123.html',
    indexShow: '2026-12-02期', totalEps: null, airedEps: null,
  }
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, totalEps: 920, airedEps: null, episodes: [{ no: 200, title: '旧分集' }] }))
  expect(await previewSearchItem(dated, new AbortController().signal)).toMatchObject({
    indexShow: '2026-12-02期', totalEps: 920, airedEps: null, episodes: [{ no: 200, title: '旧分集' }],
  })
})

it('即使聚合搜索标了全 N 集也到源站核对，未知总数不沿用旧数', async () => {
  const fetcher = vi.fn(async () => Response.json({ ok: true, episodes: [{ no: 1, title: '序章' }], totalEps: null, airedEps: 20 }))
  vi.stubGlobal('fetch', fetcher)
  const item = await enrichYoukuItem(youku)
  expect(item).toMatchObject({ totalEps: null, airedEps: 20, episodes: [{ no: 1, title: '序章' }], youkuVerified: true })
  expect(await enrichYoukuItem(item)).toBe(item)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('优酷原页面不可用时，不把聚合数字当成已核对的总集数', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ ok: false }, { status: 502 }))
  expect(await enrichYoukuItem(youku)).toMatchObject({ totalEps: null, episodes: [] })
})

it('预览读取 B 站原条目，并复用已经核对过的材料', async () => {
  const raw = { ...youku, source: 'bili' as const, site: undefined, pageUrl: null }
  const fetcher = vi.fn(async () => Response.json({
    ok: true, totalEps: null, airedEps: 20, episodes: [{ no: 20, title: '第二十集' }],
  }))
  vi.stubGlobal('fetch', fetcher)
  const previewed = await previewSearchItem(raw, new AbortController().signal)
  expect(previewed).toMatchObject({ ...raw, totalEps: null, airedEps: 20,
    episodes: [{ no: 20, title: '第二十集' }], detailsCheckedAt: expect.any(Number) })
  expect(fetcher.mock.calls).toHaveLength(1)
  expect(await previewSearchItem(previewed, new AbortController().signal)).toBe(previewed)
  expect(fetcher).toHaveBeenCalledWith('/api/bili/season?id=12', expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(fetcher.mock.calls).toHaveLength(1)
})

it('预览详情返回不同条目时仍保留搜索资料，且不标成已核对', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, seasonId: 21, totalEps: 26 }))
  const raw = { ...youku, source: 'bgm' as const, episodes: [] }
  expect(await previewSearchItem(raw, new AbortController().signal)).toBe(raw)
})
