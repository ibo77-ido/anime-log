import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { refreshAllData } from '@/lib/refreshAll'
import { shouldPollSeasonDetails } from '@/lib/seasonDetails'
import type { Source } from '@/lib/source'

afterEach(() => vi.unstubAllGlobals())

it('全库刷新用保存的来源查五个平台，补回外站链接并保留观看进度和手填总集数', async () => {
  const sources: { source: Source; id: number; route: string; pageUrl?: string }[] = [
    { source: 'bili', id: 101, route: '/api/bili/season' },
    { source: 'bgm', id: 202, route: '/api/bgm/subject' },
    { source: 'iqiyi', id: 303, route: '/api/iqiyi/show', pageUrl: 'https://www.iqiyi.com/a_abcd.html' },
    { source: 'iqiyi', id: 404, route: '/api/tencent/show', pageUrl: 'https://v.qq.com/x/cover/example04.html' },
    { source: 'iqiyi', id: 505, route: '/api/youku/show' },
  ]
  const linked = []
  for (const { source, id, pageUrl } of sources) {
    const { season } = await createWork({ title: `番剧${id}`, source, sourceId: id, pageUrl, airedEps: 9, totalEps: 9 })
    await db.seasons.update(season.id, { watchedEps: 8, status: 'watching', totalEps: 24, totalEpsManual: true, progressAt: 123 })
    linked.push(season.id)
  }
  await createWork({ title: '未关联来源' })
  const youkuPage = 'https://v.youku.com/v_show/id_XABC==.html'
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    const url = new URL(path, 'http://localhost')
    if (url.pathname === '/api/iqiyi/search') return Response.json({ ok: true, items: [
      { source: 'iqiyi', seasonId: 506, title: '番剧505', pageUrl: 'https://v.youku.com/v_show/id_XOTHER==.html' },
      { source: 'iqiyi', seasonId: 505, title: '番剧505', pageUrl: youkuPage },
    ] })
    if (url.pathname === '/api/youku/show') expect(url.searchParams.get('u')).toBe(youkuPage)
    calls.push(url.pathname)
    return Response.json({ ok: true, region: 'cn', airedEps: 10, totalEps: 30, episodes: [{ no: 10, title: '新正片' }] })
  }))
  expect(await refreshAllData()).toMatchObject({ refreshed: 5, failed: 0, skipped: 1 })
  expect(calls.sort()).toEqual(sources.map(({ route }) => route).sort())
  for (const season of await db.seasons.bulkGet(linked)) {
    expect(season).toMatchObject({ watchedEps: 8, status: 'watching', progressAt: 123, airedEps: 10,
      totalEps: 24, totalEpsManual: true, sourceTotalEps: 30, episodes: [{ no: 10, title: '新正片' }] })
  }
  expect((await db.seasons.get(linked.at(-1)!))?.pageUrl).toBe(youkuPage)
})

it('轮询不把旧集数相等当成永久完结，也允许按原 ID 补找外站链接', async () => {
  const { season } = await createWork({ title: '旧连载', source: 'iqiyi', sourceId: 606, totalEps: 9, airedEps: 9 })
  const watching = { ...season, status: 'watching' as const, syncedAt: 0 }
  expect(shouldPollSeasonDetails(watching, '旧连载')).toBe(true)
  expect(shouldPollSeasonDetails(watching)).toBe(false)
  expect(shouldPollSeasonDetails({ ...watching, syncedAt: Date.now() }, '旧连载')).toBe(false)
  expect(shouldPollSeasonDetails({ ...watching, status: 'done' }, '旧连载')).toBe(false)
})
