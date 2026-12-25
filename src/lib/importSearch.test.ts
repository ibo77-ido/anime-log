import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classify } from '@/lib/importer'
import { SEARCH_SOURCES, searchImport, searchSource, type SearchOutcome } from '@/lib/query'
import { dedupeRemote } from '@/lib/series'
import { coolingLeft, resetAllSources } from '@/lib/sourceHealth'
import type { BiliItem } from '@/types'

type Provider = typeof SEARCH_SOURCES[number]
const titles = Array.from({ length: 151 }, (_, i) => `样本作品${i + 1}`)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function mockSources(respond: (source: Provider, title: string) => { delay: number; items?: BiliItem[]; error?: string }) {
  const calls: Array<{ source: Provider; title: string; started: number; signal: AbortSignal; account: string | null }> = []
  const active = new Map<Provider, number>()
  const peaks = new Map<Provider, number>()
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://localhost')
    const source = path.pathname.split('/')[2] as Provider
    const title = path.searchParams.get('kw')!
    const signal = init.signal!
    calls.push({ source, title, started: performance.now(), signal, account: new Headers(init.headers).get('X-Bili-Session') })
    const count = (active.get(source) ?? 0) + 1
    active.set(source, count)
    peaks.set(source, Math.max(count, peaks.get(source) ?? 0))
    try {
      const { delay, items = [], error } = respond(source, title)
      await sleep(delay)
      signal.throwIfAborted()
      return { json: async () => ({ ok: !error, items, error }) }
    } finally {
      active.set(source, active.get(source)! - 1)
    }
  })
  return { calls, peaks }
}

describe('批量导入检索调度', () => {
  beforeEach(() => {
    resetAllSources()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    resetAllSources()
  })

  it('151 条取消串行等待，保留所有候选和默认选择', async () => {
    const { calls, peaks } = mockSources((source, title) => {
      const index = titles.indexOf(title)
      const slot = SEARCH_SOURCES.indexOf(source)
      const delay = [550, 450, 650, index % 4 === 0 ? 4200 : 1800][slot]
      const item: BiliItem = {
        seasonId: index * 10 + slot + 1, title, source: source === 'tencent' ? 'iqiyi' : source,
        ...(source === 'tencent' && { pageUrl: 'https://v.qq.com/x/cover/album123.html' }),
        cover: null, indexShow: '全12集', totalEps: 12, airedEps: 12, type: 'tv', styles: '', yearSeason: '2024',
      }
      return { delay, items: source !== 'bgm' && index % 5 === 0 ? [] : [item] }
    })
    const signal = new AbortController().signal
    const classifyRow = (index: number, results: SearchOutcome[]) =>
      classify(titles[index], dedupeRemote(results.flatMap((result) => result.items)), index % 12)
    const expected: ReturnType<typeof classify>[] = []
    const baseline = (async () => {
      for (const [index, title] of titles.entries()) {
        expected[index] = classifyRow(index, await Promise.all(SEARCH_SOURCES.map((source) => searchSource(source, title, signal))))
        await sleep(500)
      }
    })()
    await vi.runAllTimersAsync()
    await baseline
    const before = performance.now()
    calls.length = 0
    peaks.clear()

    const actual: ReturnType<typeof classify>[] = []
    const finished: number[] = []
    const run = searchImport(titles, signal, (index, results) => {
      actual[index] = classifyRow(index, results)
      finished.push(index)
    })
    await vi.runAllTimersAsync()
    await run
    const after = performance.now() - before

    expect(actual).toEqual(expected)
    expect(finished).toHaveLength(titles.length)
    expect(finished[0]).not.toBe(0)
    expect(calls).toHaveLength(titles.length * SEARCH_SOURCES.length)
    expect(Object.fromEntries(peaks)).toEqual({ bili: 1, tencent: 2, iqiyi: 2, bgm: 4 })
    expect(after).toBeLessThan(before / 3)
    console.info(`151 条受控匹配耗时：${before / 1000} 秒 → ${after / 1000} 秒`)
  })

  it('B 站的候选词回退也限速，试用版的请求不会集中发出', async () => {
    vi.stubEnv('MODE', 'trial')
    const { calls } = mockSources(() => ({ delay: 10 }))
    const run = searchImport(['斩·赤红之瞳', '迷宫饭'], new AbortController().signal, () => {})
    await vi.runAllTimersAsync()
    await run

    const bili = calls.filter((x) => x.source === 'bili')
    expect(bili.map((x) => x.title)).toEqual(['斩·赤红之瞳', '斩赤红之瞳', '迷宫饭', '迷宫', '迷饭'])
    expect(bili.slice(1).every((call, i) => call.started - bili[i].started >= 500)).toBe(true)
    expect(calls.slice(1).every((call, i) => call.started - calls[i].started >= 200)).toBe(true)
  })

  it('取消后不再发出排队中的请求或回传结果', async () => {
    const { calls } = mockSources((source) => ({ delay: source === 'bili' ? 50 : 1000 }))
    const controller = new AbortController()
    const onRow = vi.fn()
    const run = searchImport(titles, controller.signal, onRow)
    await vi.advanceTimersByTimeAsync(100)
    expect(calls.filter((x) => x.source === 'bili')).toHaveLength(1)
    const sent = calls.length
    controller.abort()
    await vi.runAllTimersAsync()
    await run

    expect(calls).toHaveLength(sent)
    expect(calls.every((call) => call.signal.aborted)).toBe(true)
    expect(onRow).not.toHaveBeenCalled()
  })

  it('同批不同季回退到同一词时复用同源成功的响应', async () => {
    const shared: BiliItem = {
      seasonId: 1, title: '测试动画', cover: null, indexShow: '', totalEps: null,
      airedEps: null, type: 'tv', styles: '', yearSeason: null,
    }
    const { calls } = mockSources((_source, title) => ({ delay: 20, items: title === shared.title ? [shared] : [] }))
    const onRow = vi.fn()
    const run = searchImport(['测试动画 第一季', '测试动画 第二季'], new AbortController().signal, onRow)
    await vi.runAllTimersAsync()
    await run
    for (const source of SEARCH_SOURCES) {
      expect(calls.filter(x => x.source === source && x.title === shared.title)).toHaveLength(1)
    }
    expect(onRow).toHaveBeenCalledTimes(2)
    expect(onRow.mock.calls.map(([, results]) => results.map((result: SearchOutcome) => result.items)))
      .toEqual(Array.from({ length: 2 }, () => SEARCH_SOURCES.map(() => [shared])))
  })

  it.each(['recover', 'alias-on-retry', 'no-corroboration', 'wrong-season', 'two-editions', 'already-found'] as const)(
    '跨源系列别名补查保留明确季号并限定请求（%s）', async (mode) => {
      const make = (seasonId: number, title: string, source: 'bgm' | 'bili'): BiliItem => ({
        seasonId, title, source, cover: null, indexShow: '', totalEps: 12, airedEps: null,
        type: 'tv', styles: '', yearSeason: null,
      })
      const name = '星河邮局', alt = '星河', input = '小星河第二季', retry = '星河邮局 第二季'
      const previous = { ...make(101, name, 'bgm'), catalogAliases: [alt], originalTitle: 'Star Post' }
      const corroboration = { ...make(301, name, 'bili'), searchAliases: [mode === 'no-corroboration' ? 'Another Work' : 'Star Post'] }
      const correct = { ...make(102, '星河邮局 第二季', 'bgm'),
        ...(mode === 'alias-on-retry' && { searchAliases: [input] }) }
      const wrong = make(103, '星河邮局 第三季', 'bgm')
      const { calls } = mockSources((source, title) => ({ delay: 20, items: source === 'bili' && title === '小星河' ? [corroboration]
        : source === 'bgm' && title === '小星河' ? [previous]
        : source === 'bgm' && title === input && mode === 'already-found' ? [{ ...correct, catalogAliases: [input] }]
        : source === 'bgm' && title === retry ? mode === 'wrong-season' ? [wrong]
          : mode === 'two-editions' ? [correct, { ...correct, seasonId: 104 }] : [correct, wrong]
        : [] }))
      const onRow = vi.fn()
      const run = searchImport([input], new AbortController().signal, onRow)
      await vi.runAllTimersAsync()
      await run
      expect(calls.filter(x => x.title === retry).map(x => x.source))
        .toEqual(mode === 'no-corroboration' || mode === 'already-found' ? [] : ['bgm'])
      expect(onRow).toHaveBeenCalledTimes(1)
      const results = onRow.mock.calls[0][1] as SearchOutcome[]
      const entries = results.flatMap(result => result.items)
      if (mode === 'recover' || mode === 'alias-on-retry') {
        expect(entries.find(x => x.seasonId === 102)).toMatchObject({ relatedSeasonQuery: input })
        expect(classify(input, entries, null)).toMatchObject({ status: 'review', picked: null })
      } else {
        expect(entries.map(x => x.seasonId)).not.toContain(103)
        expect(entries.map(x => x.seasonId)).not.toContain(104)
        if (mode !== 'already-found') expect(entries.map(x => x.seasonId)).not.toContain(102)
      }
    },
  )

  it.each(['original-title', 'full-title-and-episodes', 'ambiguous', 'contradictory-year', 'unproven-edition', 'already-found'] as const)(
    '三字同音候选可用正名补确认另一来源（%s）', async mode => {
      await import('pinyin-pro')
      const input = '星禾舟', title = '星河舟'
      const base = { title, cover: null, indexShow: '', totalEps: 12, airedEps: null,
        type: 'tv' as const, styles: '', yearSeason: '2020' }
      const witness: BiliItem = { ...base, seasonId: 1, source: 'bili', searchAliases: ['Star Boat'] }
      const target: BiliItem = { ...base, seasonId: 2, source: 'bgm',
        totalEps: mode === 'full-title-and-episodes' ? 12 : 13,
        originalTitle: mode === 'unproven-edition' || mode === 'full-title-and-episodes' ? undefined : 'Star Boat',
        yearSeason: mode === 'contradictory-year' ? '2024' : base.yearSeason }
      const { calls } = mockSources((source, query) => ({ delay: 20, items:
        source === 'bili' && query === '星舟' ? [witness] :
        source === 'bgm' && query === input && mode === 'already-found' ? [target] :
        source === 'bgm' && query === title ? mode === 'ambiguous' ? [target, { ...target, seasonId: 3 }] : [target] : [] }))
      const onRow = vi.fn()
      const run = searchImport([input], new AbortController().signal, onRow)
      await vi.runAllTimersAsync()
      await run
      const requests = calls.filter(x => x.title === title)
      expect(requests.map(x => x.source)).toEqual(mode === 'already-found' ? [] : ['bgm'])
      const rows = onRow.mock.calls[0][1] as SearchOutcome[]
      const candidates = rows.flatMap(row => row.items)
      const imported = classify(input, candidates, null)
      expect(imported.picked).toBeNull()
      expect(candidates.filter(item => item.shortTypoQuery === input).map(item => item.seasonId))
        .toEqual(mode === 'original-title' || mode === 'full-title-and-episodes' ? [1, 2] : [1])
    },
  )

  it('同源回退的失败响应不会污染后续行', async () => {
    const base = '测试动画'
    let hits = 0
    const { calls } = mockSources((source, title) => {
      if (source !== 'tencent' || title !== base) return { delay: 15 }
      return { delay: 10, error: ++hits === 1 ? '暂时失败' : undefined }
    })
    const results: SearchOutcome[][] = []
    const run = searchImport([`${base} 第一季`, `${base} 第二季`, `${base} 第三季`], new AbortController().signal, (i, row) => {
      results[i] = row
    })
    await vi.runAllTimersAsync()
    await run
    expect(calls.filter(x => x.source === 'tencent' && x.title === base)).toHaveLength(2)
    expect(results.map(row => row[1].error)).toEqual(['暂时失败', '暂时失败', null])
  })

  it('四条记录共享一次失败时不会误触发来源冷却', async () => {
    const base = '测试动画'
    let hits = 0
    const { calls } = mockSources((source, title) => ({
      delay: 15,
      error: source === 'bgm' && title === base && ++hits === 1 ? '暂时失败' : undefined,
    }))
    const results: SearchOutcome[][] = []
    const run = searchImport(['一', '二', '三', '四', '五'].map(n => `${base} 第${n}季`), new AbortController().signal, (i, row) => {
      results[i] = row
    })
    await vi.runAllTimersAsync()
    await run
    expect(calls.filter(x => x.source === 'bgm' && x.title === base)).toHaveLength(2)
    expect(results.map(row => row[3].error)).toEqual(['暂时失败', '暂时失败', '暂时失败', '暂时失败', null])
  })

  it('先发起的行超时，不取消仍有等待者的同源请求', async () => {
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), ms)
      return controller.signal
    })
    const base = '测试动画'
    const { calls } = mockSources((source, title) => ({
      delay: source !== 'tencent' ? 5 : title === '排队前置' ? 1000 : title === base ? 20500 : 10,
    }))
    const results: SearchOutcome[][] = []
    try {
      const run = searchImport(['排队前置', `${base} 第一季`, `${base} 第二季`], new AbortController().signal, (i, row) => {
        results[i] = row
      })
      await vi.runAllTimersAsync()
      await run
      expect(calls.filter(x => x.source === 'tencent' && x.title === base)).toHaveLength(1)
      expect(results.map(row => row[1].error)).toEqual([null, '搜索超时了（20 秒没响应）', null])
    } finally { deadline.mockRestore() }
  })

  it('多条查询在拿到首批候选后才超时，不应让后面的导入行跳过该来源', async () => {
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), ms)
      return controller.signal
    })
    const queries = ['星河快车', '银河邮局', '流星旅店', '远星电台', '青空书院', '晴天小镇', '红叶晚报', '湖畔剧场']
      .map((title, index) => index < 4 ? `${title} 第二季` : title)
    const mk = (title: string, id: number): BiliItem => ({
      title, seasonId: id, source: 'bgm', type: 'tv', cover: null, indexShow: '', totalEps: 12,
      airedEps: 12, yearSeason: null, episodes: [], styles: '',
    })
    const { calls } = mockSources((source, q) => {
      if (source !== 'bgm') return { delay: 5 }
      const i = queries.indexOf(q)
      if (i < 0) return { delay: 21000 }
      return { delay: 5, items: [mk(i < 4 ? q.split(' ')[0] : q, i + 1)] }
    })
    const outcomes: SearchOutcome[] = []
    try {
      const run = searchImport(queries, new AbortController().signal, (i, results) => { outcomes[i] = results[3] })
      await vi.runAllTimersAsync()
      await run
      expect(outcomes.slice(0, 4).every(r => r.items.length === 1 && r.error?.includes('超时'))).toBe(true)
      expect(outcomes.slice(4).map(r => r.items[0]?.title)).toEqual(queries.slice(4))
      expect(queries.slice(4).every(q => calls.some(x => x.source === 'bgm' && x.title === q))).toBe(true)
      expect(coolingLeft('bgm')).toBe(0)
    } finally { deadline.mockRestore() }
  })

  it('首屏连续失败仍然触发来源冷却', async () => {
    mockSources(() => ({ delay: 5, error: '真实来源异常' }))
    for (let i = 0; i < 3; i++) {
      const query = searchSource('bgm', `失败样本${i}`, new AbortController().signal)
      await vi.advanceTimersByTimeAsync(5)
      expect((await query).error).toBe('真实来源异常')
    }
    expect(coolingLeft('bgm')).toBeGreaterThan(0)
  })

  it('换 B 站身份后不复用旧身份查到的同一关键词', async () => {
    vi.stubGlobal('localStorage', { getItem: () => performance.now() < 750 ? 'test-account-a' : 'test-account-b' })
    const base = '测试动画'
    const { calls } = mockSources(() => ({ delay: 10 }))
    const run = searchImport([`${base} 第一季`, `${base} 第二季`], new AbortController().signal, () => {})
    await vi.runAllTimersAsync()
    await run
    expect(calls.filter(x => x.source === 'bili' && x.title === base).map(x => x.account)).toEqual(['test-account-a', 'test-account-b'])
  })
})
