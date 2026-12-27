import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { discoveryKinds } from './discovery'
import { lookupPlan, lookupSource } from './discoverySearch'
import { combinedResults } from './mediaSearch'

const parse = (url: string) => new URL(url, 'http://localhost').searchParams
const signal = () => new AbortController().signal
afterEach(() => { vi.unstubAllGlobals() })

it('只查点选的七类来源，年份留在本机；动画卡去重并排除非法身份', async () => {
  const request = vi.fn(async (url: string) => {
    const params = parse(url)
    const kind = params.get('kind')
    if (!kind) return Response.json({ ok: true, items: [1, 1, 0, 2.5, 3].map(seasonId => ({
      seasonId, source: 'bgm', title: '晴空', yearSeason: seasonId === 3 ? '2023' : '2024',
    })) })
    return Response.json({ state: 'ok', items: ['2023', '2024'].map(year => ({
      kind, year, source: 'bgm', sourceType: 'subject', sourceId: year, title: '晴空',
    })) })
  })
  vi.stubGlobal('fetch', request)
  const tasks = discoveryKinds('all', true).flatMap(k => lookupPlan(k, ['bgm']))
  expect(tasks).toHaveLength(7)
  expect(request).not.toHaveBeenCalled()
  const results = await Promise.all(tasks.map(t => lookupSource(t, '晴空 2024', signal())))
  expect(request).toHaveBeenCalledTimes(7)
  for (const [url] of request.mock.calls) {
    expect(parse(url).get('kw') ?? parse(url).get('q')).toBe('晴空')
    if (parse(url).has('kind')) expect(parse(url).get('source')).toBe('bgm')
  }
  expect(results[0]?.cards).toMatchObject([{ id: 1, title: '晴空' }])
  for (const result of results.slice(1)) {
    if (!result?.update || result.kind === 'anime') throw Error('缺少媒体结果')
    expect(combinedResults(result.kind, '晴空 2024', [result.update])).toMatchObject([{ kind: result.kind, year: '2024' }])
  }
})

it('范围不符、未选来源、已停止、路径或私人网址均不发请求', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  expect(lookupPlan('anime', [])).toEqual([])
  expect(lookupPlan('movie', ['weread'])).toEqual([])
  const [anime] = lookupPlan('anime')
  for (const term of ['晴空 作者：甲', 'https://example.org/', 'D:\\未公开']) {
    expect(await lookupSource(anime, term, signal())).toBeUndefined()
  }
  expect(await lookupSource(anime, '晴空', AbortSignal.abort())).toBeUndefined()
  expect(request).not.toHaveBeenCalled()
})

it('取消后即使接口忽略 abort 仍不交付过期结果', async () => {
  for (const kind of ['anime', 'series'] as const) {
    const controller = new AbortController()
    let finish!: (r: Response) => void
    const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', request)
    const pending = lookupSource(lookupPlan(kind, ['bgm'])[0], '旧词', controller.signal)
    expect(request).toHaveBeenCalledOnce()
    controller.abort()
    finish(Response.json({ ok: true, state: 'ok', items: [{ id: 1, title: '旧词' }] }))
    expect(await pending).toBeUndefined()
  }
})

it('主书名补查必须主动触发；重试同一镜像、原书名，不发送作者', async () => {
  const routes: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    const params = parse(url)
    routes.push(`${params.get('source')}:${params.get('q')}`)
    return Response.json(routes.length === 1 ? { state: 'timeout', items: [] } : { state: 'ok', items: ['甲', '乙'].map(author => ({
      kind: 'manga', author, source: 'bgm', sourceType: 'subject', sourceId: '1', title: '晴空 (2)',
    })) })
  })
  const term = '晴空 第２卷 作者：甲'
  const task = { ...lookupPlan('manga', ['bgm'])[0], mirror: true,
    update: { source: 'bgm' as const, state: 'empty' as const, partial: false, items: [], aliases: [] } }
  expect(routes).toEqual([])
  const timed = await lookupSource(task, term, signal())
  expect(timed?.update).toMatchObject({ state: 'timeout', firstState: 'empty', bookBase: '晴空' })
  const done = await lookupSource(timed!, term, signal())
  expect(done?.update?.items.map(i => i.author)).toEqual(['甲'])
  expect(await lookupSource(done!, term, signal())).toBeUndefined()
  expect(routes).toEqual(['bgmMirrorBook:晴空 第２卷', 'bgmMirrorBook:晴空 第２卷'])
})

it('只重试失败来源，不扩大范围，不对受限站点自动重试', async () => {
  const request = vi.fn(async (url: string) => Response.json({ state: parse(url).get('source') === 'wikidata' ? 'blocked' : 'network', items: [] }))
  vi.stubGlobal('fetch', request)
  const [fail, blocked] = await Promise.all(lookupPlan('movie', ['bgm', 'wikidata']).map(task => lookupSource(task, '晴空', signal())))
  expect(await lookupSource(blocked!, '晴空', signal())).toBeUndefined()
  expect((await lookupSource(fail!, '晴空', signal()))?.update).toMatchObject({ state: 'network', firstState: 'network' })
  expect(request.mock.calls.map(([url]) => parse(url).get('source'))).toEqual(['bgm', 'wikidata', 'bgm'])
})
