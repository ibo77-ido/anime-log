import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { adoptSourceTotal, needsSeasonDetails, refreshLinkedSeason } from '@/lib/seasonDetails'
import { setTotalEps } from '@/lib/progress'
import type { Season } from '@/types'

afterEach(() => vi.unstubAllGlobals())

const pageUrl = 'https://v.youku.com/v_show/id_XABC==.html'
const data = { totalEps: 78, airedEps: 50, episodes: [{ no: 1, title: '序章' }] }

it('老优酷条目只按原 id 找链接，保留无来源标记的集数和进度', async () => {
  const { season } = await createWork({ title: '示例', source: 'iqiyi', sourceId: 12, totalEps: 55 })
  await db.seasons.update(season.id, { totalEpsManual: undefined, watchedEps: 8, status: 'watching' })
  const fetcher = vi.fn(async (path: string) => {
    if (path.startsWith('/api/iqiyi/search?')) return Response.json({ ok: true, items: [
      { source: 'iqiyi', seasonId: 13, title: '同名条目', pageUrl: 'https://v.youku.com/v_show/id_XYZ==.html' },
      { source: 'iqiyi', seasonId: 12, title: '示例', pageUrl },
    ] })
    expect(path).toBe(`/api/youku/show?u=${encodeURIComponent(pageUrl)}`)
    return Response.json({ ok: true, ...data })
  })
  vi.stubGlobal('fetch', fetcher)
  await refreshLinkedSeason(season, '示例')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(await db.seasons.get(season.id)).toMatchObject({
    pageUrl, sourceTotalEps: 78, totalEps: 55, airedEps: 50, watchedEps: 8, status: 'watching', episodes: data.episodes,
    progressAt: season.updatedAt,
  })
})

it('来源维护的集数可纠正，手填后再次刷新不覆盖', async () => {
  const { season } = await createWork({ title: '示例', source: 'iqiyi', sourceId: 12, totalEps: 55, pageUrl })
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, ...data }))
  await refreshLinkedSeason(season)
  expect((await db.seasons.get(season.id))?.totalEps).toBe(78)
  await setTotalEps(season.id, 80)
  await refreshLinkedSeason(season)
  expect(await db.seasons.get(season.id)).toMatchObject({ totalEps: 80, totalEpsManual: true, sourceTotalEps: 78 })
})

it('同名不同 id 不换源、不写资料', async () => {
  const { season } = await createWork({ title: '示例', source: 'iqiyi', sourceId: 12 })
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, items: [{ source: 'iqiyi', seasonId: 13, pageUrl }] }))
  expect(await refreshLinkedSeason(season, '示例')).toBeNull()
  expect((await db.seasons.get(season.id))?.pageUrl).toBeUndefined()
})

it('明确采用来源集数时不截断已看进度', async () => {
  const { season } = await createWork({ title: '示例', totalEps: 55 })
  await db.seasons.update(season.id, { totalEpsManual: true, sourceTotalEps: 26, watchedEps: 30, status: 'watching' })
  expect(await adoptSourceTotal(season.id)).toBeNull()
  expect((await db.seasons.get(season.id))?.totalEps).toBe(55)
  await db.seasons.update(season.id, { sourceTotalEps: 52 })
  expect(await adoptSourceTotal(season.id)).toBe(52)
  expect(await db.seasons.get(season.id)).toMatchObject({ totalEps: 52, totalEpsManual: false, watchedEps: 30, status: 'watching' })
})

it('爱奇艺连载刷新保留已看与手填集数，未核实的总数不遮盖已有来源记录', async () => {
  const title = '银河邮局年番'
  const { season } = await createWork({ title, source: 'iqiyi', sourceId: 70100,
    totalEps: 20, pageUrl: 'https://www.iqiyi.com/a_galaxy.html' })
  await db.seasons.update(season.id, { watchedEps: 8, sourceTotalEps: 20 })
  const fetcher = vi.fn(async (url: string) => {
    expect(new URL(url, 'http://localhost').searchParams.get('kw')).toBe(title)
    return Response.json({ ok: true, airedEps: 25, episodes: [] })
  })
  vi.stubGlobal('fetch', fetcher)
  await refreshLinkedSeason(season, title)
  expect(await db.seasons.get(season.id)).toMatchObject({ totalEps: 20, sourceTotalEps: 20, airedEps: 25, watchedEps: 8 })
  fetcher.mockImplementation(async () => Response.json({ ok: true, totalEps: null, finished: false, airedEps: 26, episodes: [] }))
  await refreshLinkedSeason(season, title)
  expect(await db.seasons.get(season.id)).toMatchObject({ totalEps: null, sourceTotalEps: null, airedEps: 26, watchedEps: 8 })
  await setTotalEps(season.id, 50)
  await refreshLinkedSeason(season, title)
  expect(await db.seasons.get(season.id)).toMatchObject({ totalEps: 50, sourceTotalEps: null, airedEps: 26, watchedEps: 8 })
})

it('在追的季 10 分钟就过期，完结的季 6 小时才过期', () => {
  const now = Date.now()
  const at = (patch: Partial<Season>) => ({
    status: 'watching', sourceId: 1, syncedAt: now, ...patch,
  }) as unknown as Season

  expect(needsSeasonDetails(at({ syncedAt: now - 9 * 60_000 }))).toBe(false)
  expect(needsSeasonDetails(at({ syncedAt: now - 11 * 60_000 }))).toBe(true)
  expect(needsSeasonDetails(at({ status: 'done', syncedAt: now - 60 * 60_000 }))).toBe(false)
  expect(needsSeasonDetails(at({ status: 'done', syncedAt: now - 7 * 3600_000 }))).toBe(true)
  expect(needsSeasonDetails(at({ sourceId: null, syncedAt: null }))).toBe(false)
})
