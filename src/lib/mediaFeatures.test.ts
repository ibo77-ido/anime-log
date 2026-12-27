import { afterEach, describe, expect, it, vi } from 'vitest'
import { mediaKinds, type MediaHit } from '../../shared/media-discovery.mjs'
import { blankPosition, checkedPosition, positionLabel } from './mediaShelf'
import { availableBookBase, availableSources, searchBookBase, canRetrySource, combinedResults, retryMediaSource, searchMedia, type SourceUpdate } from './mediaSearch'
import { bookmarkUrl, isReading, searchLinks } from './mediaLaunch'

describe('media shelf categories and progress', () => {
  it('provides a distinct, valid starting progress model for all six media kinds', () => {
    expect(new Set(mediaKinds)).toEqual(new Set(['movie', 'series', 'variety', 'documentary', 'novel', 'manga']))
    expect(mediaKinds.map(k => blankPosition(k).unit)).toEqual(['部', '集', '集', '期', '章', '话'])
    for (const kind of mediaKinds) expect(checkedPosition(kind, blankPosition(kind))).toEqual(blankPosition(kind))
  })
  it('rejects progress from another medium and invalid numeric values', () => {
    expect(() => checkedPosition('novel', blankPosition('manga'))).toThrow()
    expect(() => checkedPosition('series', { ...blankPosition('series'), number: -1 })).toThrow()
    expect(positionLabel({ ...blankPosition('movie'), done: true })).toContain('已完成')
  })
})

describe('media discovery search state', () => {
  it('offers optional reference sources for reading and merges only matching kind/source results', () => {
    expect(availableSources('series')).toContain('tvmaze')
    expect(availableSources('novel')).toEqual(['bgm', 'wikidata', 'wikipedia', 'openlibrary', 'wereadNovel', 'weread'])
    expect(availableSources('manga')).toEqual(['bgm', 'wikidata', 'wikipedia', 'openlibrary', 'weread'])
    const hit: MediaHit = { kind: 'novel', source: 'bgm', sourceType: 'subject', sourceId: '1', title: '测试小说', platform: 'Bangumi', pageUrl: 'https://bgm.tv/subject/1' }
    expect(combinedResults('novel', '测试小说', [{ source: 'bgm', state: 'ok', items: [hit], partial: false, aliases: [] }])).toEqual([hit])
    expect(combinedResults('manga', '测试小说', [{ source: 'bgm', state: 'ok', items: [hit], partial: false, aliases: [] }])).toEqual([])
  })
  it('returns a timeout state when a source ignores abort and never settles', async () => {
    vi.useFakeTimers()
    try {
      const publish = vi.fn()
      const pending = searchMedia('movie', '标题', ['bgm'], new AbortController().signal, publish, () => new Promise(() => {}))
      await vi.advanceTimersByTimeAsync(5000)
      await pending
      expect(publish).toHaveBeenCalledWith(expect.objectContaining({ state: 'timeout', partial: true }))
    } finally { vi.useRealTimers() }
  })
  it('publishes per-source empty/error state and does not publish after user cancellation', async () => {
    const lookup = vi.fn(async (_kind, query) => query === '别名' ? { state: 'ok' as const, items: [] } : { state: 'empty' as const, items: [] })
    const publish = vi.fn()
    await searchMedia('movie', '标题', ['bgm'], new AbortController().signal, publish, lookup)
    expect(lookup).toHaveBeenCalled()
    expect(publish).toHaveBeenCalledOnce()
    const controller = new AbortController(); controller.abort()
    const cancelledPublish = vi.fn()
    await searchMedia('movie', '标题', ['bgm'], controller.signal, cancelledPublish, lookup)
    expect(cancelledPublish).not.toHaveBeenCalled()
  })
})

describe('多源检索后的单源重试', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  const failed: SourceUpdate = { source: 'bgm', state: 'timeout', items: [], aliases: [], partial: true }
  const hit: MediaHit = { kind: 'manga', source: 'bgm', sourceType: 'subject', sourceId: '1', title: '一人之下', author: '甲' }

  it('首查独立结束，不自动重发；点选超时来源只走原镜像，不外发作者，保留正常结果', async () => {
    const query = '一人之下 作者：甲'
    const wiki = { ...hit, source: 'wikidata', sourceType: 'item', sourceId: 'Q2' }
    const requests: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams
      requests.push(`${params.get('source')}:${params.get('q')}`)
      if (params.get('source') === 'wikidataAuthor') return Response.json({ state: 'ok', items: [wiki] })
      return Response.json(requests.length === 1 ? { state: 'timeout', items: [] } : { state: 'ok', items: [hit] })
    })
    const first: SourceUpdate[] = []
    const signal = new AbortController().signal
    await searchMedia('manga', query, ['bgm', 'wikidata'], signal, u => first.push(u), undefined, true)
    expect(requests).toEqual(['bgmMirror:一人之下', 'wikidataAuthor:一人之下'])
    expect(first).toHaveLength(2)
    const bgm = first.find(u => u.source === 'bgm')!
    expect(bgm).toEqual(failed)
    const retried: SourceUpdate[] = []
    await retryMediaSource('manga', query, bgm, signal, u => retried.push(u), true)
    expect(requests.slice(2)).toEqual(['bgmMirror:一人之下'])
    expect(retried).toEqual([{ ...failed, state: 'ok', firstState: 'timeout', partial: false, items: [hit] }])
    expect(combinedResults('manga', query, first)).toEqual([wiki])
    expect(combinedResults('manga', query, [retried[0], first.find(u => u.source === 'wikidata')!])).toEqual([hit, wiki])
  })

  it('主书名补查仅接受空响应，保留首次状态，超时后沿用原线路且不发送作者', async () => {
    const query = '晴空 第２卷 作者：甲'
    const empty: SourceUpdate = { ...failed, state: 'empty', partial: false }
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams
      calls.push(`${params.get('source')}:${params.get('q')}`)
      return Response.json(calls.length === 1 ? { state: 'timeout', items: [] } : { state: 'ok', items: [
        { ...hit, title: '晴空 (2)' }, { ...hit, sourceId: '2', title: '晴空 (2)', author: '乙' },
      ] })
    })
    const signal = new AbortController().signal
    const updates: SourceUpdate[] = []
    for (const invalid of [failed, { ...empty, source: 'wikidata' as const }, { ...empty, items: [hit] }, { ...empty, state: 'blocked' as const }]) {
      expect(availableBookBase('manga', query, invalid)).toBe('')
      await searchBookBase('manga', query, invalid, signal, u => updates.push(u))
    }
    expect(calls).toEqual([])
    await searchBookBase('manga', query, empty, signal, u => updates.push(u), true)
    expect(updates[0]).toMatchObject({ state: 'timeout', firstState: 'empty', bookBase: '晴空' })
    await retryMediaSource('manga', query, updates[0], signal, u => updates.push(u), true)
    expect(updates[1]).toMatchObject({ state: 'ok', firstState: 'empty', bookBase: '晴空' })
    expect(updates[1].items.map(item => item.sourceId)).toEqual(['1'])
    expect(calls).toEqual(['bgmMirrorBook:晴空 第２卷', 'bgmMirrorBook:晴空 第２卷'])
    expect(availableBookBase('manga', query, { ...empty, bookBase: '晴空' })).toBe('')
  })

  it('无匹配、受限、响应异常、未授权及仅补查不完整都不重发', async () => {
    const request = vi.fn(), publish = vi.fn()
    vi.stubGlobal('fetch', request)
    for (const state of ['ok', 'empty', 'blocked', 'invalid', 'unconfigured'] as const) {
      const previous = { ...failed, state, supplementFailed: state === 'ok' || state === 'empty' }
      expect(canRetrySource(previous)).toBe(false)
      await retryMediaSource('manga', hit.title, previous, new AbortController().signal, publish)
    }
    expect(request).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  it('再次失败或无匹配仍保留部分候选和首次状态，不追加平台核对或重复条目', async () => {
    const item: MediaHit = { kind: 'movie', source: 'wikidata', sourceType: 'item', sourceId: 'Q1', title: '晴空', year: '2021' }
    const request = vi.fn(async (_url: string) => Response.json({ state: 'empty', items: [] }))
      .mockResolvedValueOnce(Response.json({ state: 'http', items: [item] }))
    vi.stubGlobal('fetch', request)
    let last: SourceUpdate = { ...failed, source: 'wikidata', state: 'network', items: [item] }
    const retry = () => retryMediaSource('movie', '晴空 2021', last, new AbortController().signal, u => { last = u })
    await retry()
    expect(last).toMatchObject({ firstState: 'network', state: 'http', items: [item], partial: true })
    await retry()
    expect(last).toMatchObject({ firstState: 'network', state: 'empty', items: [item], partial: false })
    expect(request.mock.calls.map(([url]) => new URL(url, 'http://localhost').searchParams.get('source'))).toEqual(['wikidataYear', 'wikidataYear'])
  })

  it('取消立即结束等待，忽略迟到的空响应且不再查公开别名', async () => {
    vi.useFakeTimers()
    let respond!: (response: Response) => void
    const request = vi.fn(() => new Promise<Response>(resolve => { respond = resolve }))
    vi.stubGlobal('fetch', request)
    const ctrl = new AbortController(), publish = vi.fn()
    const pending = retryMediaSource('manga', '海贼王', failed, ctrl.signal, publish)
    ctrl.abort()
    await pending
    expect(vi.getTimerCount()).toBe(0)
    respond(Response.json({ state: 'empty', items: [] }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(request).toHaveBeenCalledOnce()
    expect(publish).not.toHaveBeenCalled()
  })
})

describe('media launch links', () => {
  it('offers search destinations for the selected medium family', () => {
    expect(isReading('novel')).toBe(true)
    expect(searchLinks('novel', '书名').map(x => x.name)).toContain('微信读书')
    expect(searchLinks('manga', '漫画').map(x => x.name)).toContain('哔哩哔哩漫画')
    expect(searchLinks('movie', '电影').map(x => x.name)).toContain('腾讯视频')
    expect(searchLinks('movie', 'https://example.com')).toEqual([])
  })
  it('accepts ordinary public HTTPS work links and rejects tracking, private and redirect URLs', () => {
    expect(bookmarkUrl('https://example.com/work/123')).not.toBeNull()
    for (const value of ['http://example.com/work', 'https://localhost/work', 'https://127.0.0.1/work', 'https://example.com/login', 'https://example.com/work?token=secret', 'https://user:pass@example.com/work']) {
      expect(bookmarkUrl(value), value).toBeNull()
    }
  })
})

it('同屏排序：本机近似标题不挤走联网精确标题；同源对象和其他媒介不重复展示',()=>{
  const online: MediaHit = {kind:'novel',source:'bgm',sourceType:'subject',sourceId:'567',title:'晴空'}
  const local = Array.from({length:10},(_,i)=>({...online,title:`晴空番外${i}`,sourceId:String(i+1)}))
  const merged=combinedResults('novel','晴空',[{source:'bgm',state:'ok',items:[online,local[0]],partial:false,aliases:[]}],local)
  expect(merged[0]).toEqual(online)
  expect(merged).toHaveLength(11)
  expect(combinedResults('manga','晴空',[],local)).toEqual([])
})
