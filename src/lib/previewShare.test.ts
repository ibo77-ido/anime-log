import { afterEach, expect, it, vi } from 'vitest'
import { previewSearchItem } from '@/lib/enrich'
import type { BiliItem } from '@/types'

afterEach(() => vi.unstubAllGlobals())

const row: BiliItem = {
  source: 'bili', seasonId: 12, title: '搜索标题', type: 'tv', cover: null, styles: '', yearSeason: null,
  indexShow: '', totalEps: null, airedEps: null, episodes: [{ no: 1, title: '搜索已有' }],
}
const detail = { ok: true, airedEps: 2, episodes: [{ no: 2, title: '补上的分集' }] }

it('发现直达核对要求成功响应、原来源及相同的明确编号；旧预览仍可使用不带编号的详情', async () => {
  const candidate = { ...row, source: 'bgm' as const }
  const valid = { ...detail, source: 'bgm', seasonId: row.seasonId }
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const preview = () => previewSearchItem(candidate, new AbortController().signal, true)
  for (const value of [detail, { ...valid, source: 'bili' }, { ...valid, seasonId: 13 }, { ...detail, source: 'bgm' }]) {
    fetcher.mockResolvedValueOnce(Response.json(value))
    expect(await preview()).toBe(candidate)
  }
  fetcher.mockResolvedValueOnce(Response.json(valid, { status: 502 }))
  expect(await preview()).toBe(candidate)
  fetcher.mockResolvedValueOnce(Response.json(valid))
  expect(await preview()).toMatchObject({ detailsCheckedAt: expect.any(Number), seasonId: row.seasonId, airedEps: 2 })
})

// 即使旧请求忽略取消并迟到，也不能影响下一次调用。
function pendingFetch() {
  const calls: { path: string; signal: AbortSignal; finish: (response: Response) => void }[] = []
  vi.stubGlobal('fetch', (path: string, { signal }: RequestInit) => new Promise<Response>(finish => {
    calls.push({ path, signal: signal!, finish })
  }))
  return calls
}

it.each(['bili', 'bgm'] as const)('%s 首页核对与预览共用一次详情，各自保留标题、封面、别名和旧分集', async source => {
  const calls = pendingFetch()
  const a = { ...row, source, cover: 'a', searchAliases: ['甲'] }
  const b = { ...row, source, title: '预览标题', cover: 'b', searchAliases: ['乙'], episodes: [{ no: 1, title: '预览已有' }] }
  const first = previewSearchItem(a, new AbortController().signal)
  const second = previewSearchItem(b, new AbortController().signal)
  expect(calls).toHaveLength(1)
  calls[0].finish(Response.json(detail))
  for (const [result, item] of [[await first, a], [await second, b]] as const) {
    expect(result).toMatchObject({ ...item, airedEps: 2, episodes: [...item.episodes!, ...detail.episodes], detailsCheckedAt: expect.any(Number) })
    expect(item.episodes).toHaveLength(1)
  }
  expect((await first).episodes![1]).not.toBe((await second).episodes![1])
  const again = previewSearchItem(a, new AbortController().signal)
  expect(calls).toHaveLength(2)
  calls[1].finish(Response.json({ ...detail, airedEps: 3 }))
  expect((await again).airedEps).toBe(3)
})

it('按真实详情地址区分同号来源，腾讯同一专辑的不同搜索条目共享请求', async () => {
  const qq = { ...row, source: 'iqiyi' as const, pageUrl: 'https://v.qq.com/x/cover/abc123/one.html' }
  const alias = { ...qq, seasonId: 45, title: '另一标题', pageUrl: 'https://v.qq.com/x/cover/abc123/two.html' }
  const iqiyi = { ...qq, site: '爱奇艺', pageUrl: null }
  const youku = { ...qq, pageUrl: 'https://v.youku.com/v_show/id_XABC==.html' }
  const items: BiliItem[] = [row, { ...row, source: 'bgm' }, qq, alias, { ...qq, pageUrl: 'https://v.qq.com/x/cover/xyz789.html' },
    youku, { ...youku, pageUrl: 'https://v.youku.com/v_show/id_XDEF==.html' }, iqiyi, { ...iqiyi, title: '另一关键词' }]
  const fetcher = vi.fn(async (path: string) => Response.json({ ...detail, episodes: [{ no: 2, title: path }] }))
  vi.stubGlobal('fetch', fetcher)
  const results = await Promise.all(items.map(item => previewSearchItem(item, new AbortController().signal)))
  expect(fetcher).toHaveBeenCalledTimes(items.length - 1)
  expect(results[3]).toMatchObject({ seasonId: 45, title: alias.title, pageUrl: alias.pageUrl, externalVerified: true })
  const paths = results.map(item => item.episodes?.[1].title)
  expect(paths[2]).toBe('/api/tencent/show?cid=abc123')
  expect(paths[3]).toBe(paths[2])
  expect(new Set(paths).size).toBe(items.length - 1)
})

it('先发者退出后立即返回原条目，另一方仍能拿到分集', async () => {
  const calls = pendingFetch()
  const a = new AbortController(), b = new AbortController()
  const first = previewSearchItem(row, a.signal)
  const second = previewSearchItem(row, b.signal)
  a.abort()
  expect(calls[0].signal.aborted).toBe(false)
  expect(await first).toBe(row)
  calls[0].finish(Response.json(detail))
  expect((await second).airedEps).toBe(2)
  expect(calls).toHaveLength(1)
})

it('最后一个等待者退出时终止，并允许立即重试，迟到的旧响应不能清掉新请求', async () => {
  const calls = pendingFetch()
  const a = new AbortController(), b = new AbortController(), c = new AbortController()
  const first = previewSearchItem(row, a.signal)
  const second = previewSearchItem(row, b.signal)
  b.abort()
  expect(calls[0].signal.aborted).toBe(false)
  a.abort()
  expect(calls[0].signal.aborted).toBe(true)
  const retry = previewSearchItem(row, c.signal)
  expect(calls).toHaveLength(2)
  expect(await first).toBe(row)
  expect(await second).toBe(row)
  calls[0].finish(Response.json({ ...detail, airedEps: 99 }))
  await new Promise(resolve => setTimeout(resolve, 0))
  const joined = previewSearchItem(row, c.signal)
  expect(calls).toHaveLength(2)
  calls[1].finish(Response.json(detail))
  expect((await retry).airedEps).toBe(2)
  expect((await joined).airedEps).toBe(2)
})

it('已取消或已核对的条目不发请求，失败后释放共享记录并允许重试', async () => {
  const fetcher = vi.fn(async () => Response.json(detail)).mockRejectedValueOnce(new Error('断网'))
  vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  const checked = { ...row, detailsCheckedAt: 1 }
  expect(await previewSearchItem(row, AbortSignal.abort())).toBe(row)
  expect(await previewSearchItem(checked, signal)).toBe(checked)
  expect(fetcher).not.toHaveBeenCalled()
  const other = { ...row, title: '预览' }
  const [a, b] = await Promise.all([previewSearchItem(row, signal), previewSearchItem(other, signal)])
  expect(a).toBe(row)
  expect(b).toBe(other)
  expect((await previewSearchItem(row, signal)).airedEps).toBe(2)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it.each([{ title: '搜索标题 第二季' }, { yearSeason: '2025-04' }, { type: 'movie' }])('发现核对不能接受回读同编号但身份变动 %j', async patch => {
  const candidate: BiliItem = { ...row, yearSeason: '2024', source: 'bgm' }
  vi.stubGlobal('fetch', async () => Response.json({ ...candidate, ...detail, ...patch }))
  expect(await previewSearchItem(candidate, new AbortController().signal, true)).toBe(candidate)
})
