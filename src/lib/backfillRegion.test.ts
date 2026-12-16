import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { backfillRegion } from '@/lib/backfillRegion'

vi.mock('@/lib/query', () => ({ searchSource: vi.fn() }))
const { searchSource } = await import('@/lib/query')

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  vi.mocked(searchSource).mockReset()
})
afterEach(() => vi.unstubAllGlobals())

it('用外站作品的完整名称和出品年份补产地，不改原条目绑定；同年重名留空', async () => {
  const a = await createWork({ title: '青山列车', type: 'tv', source: 'iqiyi', sourceId: 22, yearSeason: '2025 春' })
  const b = await createWork({ title: '海边邮局', type: 'tv', source: 'iqiyi', sourceId: 23, yearSeason: '2025 春' })
  const item = { title: a.work.title, type: 'tv' as const, yearSeason: '2025', region: 'jp' as const,
    seasonId: 8, cover: null, indexShow: '', styles: '', totalEps: null, airedEps: null }
  vi.mocked(searchSource).mockImplementation(async (_, title) => ({ usedQuery: title, error: null, items: title === a.work.title
    ? [item, { ...item, seasonId: 9, yearSeason: '2020', region: 'cn' }]
    : [{ ...item, title }, { ...item, title, seasonId: 10, region: 'cn' }] }))
  expect(await backfillRegion(undefined, undefined, 'fill')).toMatchObject({ filled: 1, unknown: 1 })
  expect(await db.works.get(a.work.id)).toMatchObject({ origin: 'jp', updatedAt: a.work.updatedAt })
  expect(await db.works.get(b.work.id)).toMatchObject({ origin: null })
  expect(await db.seasons.get(a.season.id)).toMatchObject({ source: 'iqiyi', sourceId: 22 })
})

it('同作品有 B 站和 Bangumi 时，不因 B 站没给地区就漏掉 Bangumi 的证据', async () => {
  const { work, season } = await createWork({ title: '两种来源', source: 'bili', sourceId: 8 })
  await db.seasons.add({ ...season, id: 'test-other-season', order: 2, source: 'bgm', sourceId: 42 })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.startsWith('/api/bgm/')
    ? { ok: true, regions: { 42: 'cn' } } : { ok: true, region: null })))
  expect(await backfillRegion()).toMatchObject({ filled: 1, byRegion: { cn: 1 } })
  expect((await db.works.get(work.id))?.origin).toBe('cn')
})

it('复核只提出有证据的变更，写入前再次保护人工操作', async () => {
  const { planRegionReview, runPlan } = await import('@/lib/reviewPlan')
  const wrong = await createWork({ title: '被错标的国产番', origin: 'jp', source: 'bgm', sourceId: 122 })
  const changed = await createWork({ title: '复核期间手改', origin: 'jp', source: 'bgm', sourceId: 123 })
  const manual = await createWork({ title: '已手动置为未标注', source: 'bgm', sourceId: 124 })
  const conflict = await createWork({ title: '来源冲突', source: 'bili', sourceId: 126 })
  const unavailable = await createWork({ title: '查不到但已有标注', origin: 'jp', source: 'bgm', sourceId: 127 })
  await db.works.update(manual.work.id, { originManual: true, origin: null })
  await db.seasons.add({ ...conflict.season, id: 'another-source', order: 2, source: 'bgm', sourceId: 128 })
  const fetchMock = vi.fn(async (url: string) => Response.json(url.startsWith('/api/bgm/')
    ? { ok: true, regions: { 122: 'cn', 123: 'cn', 124: 'cn', 128: 'cn' }, failed: [127] }
    : { ok: true, seasonId: 126, region: 'jp' }))
  vi.stubGlobal('fetch', fetchMock)
  const out = await backfillRegion(undefined, undefined, 'review')
  expect(out).toMatchObject({ filled: 0, unknown: 1, failed: 1 })
  expect(fetchMock.mock.calls[0][0]).not.toContain('124')
  expect(out.suggestions.map(({ work }) => work.id).sort()).toEqual([wrong.work.id, changed.work.id].sort())
  expect((await db.works.get(wrong.work.id))?.origin).toBe('jp')
  await db.works.update(changed.work.id, { origin: 'other', originManual: true })
  const result = await runPlan(planRegionReview(out.suggestions)!, { region: [wrong.work.id, changed.work.id] })
  expect(result.join()).toContain('已调整 1 部，跳过 1 部')
  expect((await db.works.get(wrong.work.id))?.origin).toBe('cn')
  expect((await db.works.get(changed.work.id))?.origin).toBe('other')
  expect((await db.works.get(manual.work.id))?.origin).toBeNull()
  expect((await db.works.get(conflict.work.id))?.origin).toBeNull()
  expect((await db.works.get(unavailable.work.id))?.origin).toBe('jp')
  expect(await db.seasons.get(wrong.season.id)).toEqual(wrong.season)
})

it('首季缺产地继续核对同源后续正片；正片之间冲突时不要自动归类', async () => {
  const a = await createWork({ title: '首季没有地区', source: 'bgm', sourceId: 201 })
  const b = await createWork({ title: '各季地区冲突', source: 'bgm', sourceId: 204, origin: 'jp' })
  const c = await createWork({ title: '只有番外有地区', source: 'bgm', sourceId: 206 })
  await db.seasons.bulkAdd([
    { ...a.season, id: 'next', order: 2, sourceId: 202 },
    { ...a.season, id: 'extra', order: 3, kind: 'extra', sourceId: 203 },
    { ...b.season, id: 'conflict', order: 2, sourceId: 205 },
    { ...c.season, id: 'extra-only-region', order: 2, kind: 'extra', sourceId: 207 },
  ])
  const fetchMock = vi.fn(async () => Response.json({ ok: true, regions: {
    201: null, 202: 'cn', 203: 'jp', 204: 'cn', 205: 'jp', 206: null, 207: 'jp',
  } }))
  vi.stubGlobal('fetch', fetchMock)
  const result = await backfillRegion(undefined, undefined, 'review')
  expect(result.unknown).toBe(2)
  expect(result.suggestions.map(({ work, region }) => [work.title, region])).toEqual([[a.work.title, 'cn']])
  expect(result.suggestions[0]?.evidence).toBe('Bangumi 原条目')
})

it('来源部分查询失败时，不用一条证据更改已有的产地', async () => {
  const { season } = await createWork({ title: '已有标注的作品', origin: 'jp', source: 'bgm', sourceId: 311 })
  await db.seasons.add({ ...season, id: 'failed-second', order: 2, sourceId: 312 })
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, regions: { 311: 'cn' }, failed: [312] })))
  expect(await backfillRegion(undefined, undefined, 'review')).toMatchObject({ failed: 1, suggestions: [] })
})

it('刷新全部资料也要检查同一作品各正片季的产地冲突', async () => {
  const { refreshAllData } = await import('@/lib/refreshAll')
  const a = await createWork({ title: '多季冲突', source: 'bgm', sourceId: 401 })
  const b = await createWork({ title: '正片优先', source: 'bgm', sourceId: 403 })
  await db.seasons.bulkAdd([
    { ...a.season, id: 'conflict-refresh', order: 2, sourceId: 402 },
    { ...b.season, id: 'extra-refresh', order: 2, sourceId: 404, kind: 'extra' },
  ])
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const id = Number(new URL(url, 'http://localhost').searchParams.get('id'))
    return Response.json(url.startsWith('/api/bgm/tags')
      ? { ok: true, regions: { 402: 'jp' } }
      : { ok: true, seasonId: id, region: id === 402 ? null : id === 404 ? 'jp' : 'cn' })
  }))
  expect(await refreshAllData()).toMatchObject({ refreshed: 4, regionFilled: 1 })
  expect((await db.works.get(a.work.id))?.origin).toBeNull()
  expect((await db.works.get(b.work.id))?.origin).toBe('cn')
})


it('爱奇艺动态漫按原专辑编号核对产地，不借用同名动画或聚合平台的地区', async () => {
  const pageUrl = 'https://www.iqiyi.com/v_abcd.html?playertype=comic'
  const { work, season } = await createWork({ title: '神武天尊 动态漫画', type: 'tv', source: 'iqiyi', sourceId: 730001, pageUrl })
  const item = { seasonId: 730001, title: work.title, type: 'tv' as const, yearSeason: '2020', pageUrl,
    source: 'iqiyi' as const, region: 'cn' as const, cover: null, indexShow: '', styles: '', totalEps: 253, airedEps: 253 }
  vi.mocked(searchSource).mockResolvedValue({ usedQuery: work.title, error: null, items: [
    { ...item, seasonId: 730002, region: 'jp' },
    { ...item, pageUrl: 'https://v.qq.com/x/cover/zc555.html', region: 'jp' },
    item,
  ] })
  const result = await backfillRegion(undefined, undefined, 'review')
  expect(result.suggestions).toMatchObject([{ work: { id: work.id }, region: 'cn', evidence: '爱奇艺 原条目' }])
  expect(await db.seasons.get(season.id)).toEqual(season)
  expect((await db.works.get(work.id))?.origin).toBeNull()
})


it('腾讯原专辑用平台 CID 识别，不把同名电视动画的产地写到电影', async () => {
  const pageUrl = 'https://v.qq.com/x/cover/movie555.html'
  const { work } = await createWork({ title: '邻座的怪同学', type: 'movie', source: 'iqiyi', sourceId: 11, pageUrl })
  const item = { seasonId: 22, title: work.title, type: 'movie' as const, pageUrl, yearSeason: '2018',
    region: 'jp' as const, cover: null, indexShow: '', styles: '', totalEps: null, airedEps: null }
  vi.mocked(searchSource).mockResolvedValue({ usedQuery: work.title, error: null, items: [
    { ...item, seasonId: 11, pageUrl: 'https://v.qq.com/x/cover/other999.html', type: 'tv', region: 'cn' }, item,
  ] })
  const result = await backfillRegion(undefined, undefined, 'review')
  expect(result.suggestions).toMatchObject([{ work: { id: work.id }, region: 'jp', evidence: '腾讯视频 原条目' }])
})
