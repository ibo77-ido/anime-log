import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildNetwork, findPaths, lensNetwork } from './network'
import { cachedNetwork, freshness, lookupNetwork } from './networkCatalog'
import { coverFallbackSrc, coverSrc } from './cover'
import type { WorkNode } from './r7'

const now = Date.UTC(2026, 11, 26)
const key = 'anime-log-r7-relations-public-v1'
const storage = new Map<string, string>()
const request = vi.fn<typeof fetch>()
const root: WorkNode = {
  id: 'season:test', bgmId: 10, level: 'season', category: 'anime', title: '同名', edition: '', year: '2001',
  media: '动画', position: '', collected: true, started: false, done: false,
}
const query = (id = 10) => lookupNetwork(id, id, new AbortController().signal)
const link = (id: number, relation = '续集', type = 2) => ({ id, relation, type, name: '同名' })
const image = (id: number) => `https://lain.bgm.tv/r/800/pic/cover/l/aa/bb/${id}_test1.jpg`
const graph = () => buildNetwork([root], [])
const answer = (data: unknown, status = 200) => request.mockResolvedValueOnce(Response.json(data, { status }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  storage.clear()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) })
  vi.stubGlobal('fetch', request.mockReset())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('模拟公开关系：身份和方向', () => {
  it('续集和前传双端保留各自原词，同名书籍仅待核对；不沿候选扩图', async () => {
    answer([link(20), link(30, '书籍', 1)])
    answer([link(10, '前传'), link(30, '书籍', 1), link(40, '番外篇')])
    answer([link(50)])
    await query(); await query(20); await query(30)
    const net = graph()
    expect(net.edges.map(e => [e.from, e.kind, e.to, e.status])).toEqual([
      [root.id, 'sequel', 'bgm:20', 'confirmed'], [root.id, 'adaptation', 'bgm:30', 'candidate'],
      [root.id, 'prequel', 'bgm:20', 'confirmed'], ['bgm:20', 'adaptation', 'bgm:30', 'candidate'],
      ['bgm:40', 'side', 'bgm:20', 'confirmed'],
    ])
    expect(net.edges[1].evidence).toContain('#10 →「书籍」#30 · 仅标明关联媒介，未证明是否改编及方向')
    expect(net.edges[2].evidence).toContain('#20 →「前传」#10')
    expect(net.nodes.find(n => n.bgmId === 30)).toMatchObject({ category: 'book', level: 'external', year: '', collected: false })
    expect(net.nodes.some(n => n.bgmId === 50)).toBe(false)
    expect(findPaths(net, root.id, 'bgm:30')).toEqual([])
    expect(lensNetwork(net, root.id, 'order').nodes.map(n => n.bgmId)).toEqual([10, 20])
    expect(lensNetwork(net, root.id, 'adaptations').edges).toEqual([])
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('影视与动画的不同演绎只列为待核对；跨媒介续集与版本归属仍冲突', async () => {
    answer([link(11, '不同演绎'), link(12, '续集'), link(13, '不同版本')])
    await query()
    const net = buildNetwork([{ ...root, category: 'screen', level: 'record', media: '影视' }], [])
    expect(net.edges.map(e => [e.kind, e.status])).toEqual([
      ['edition', 'candidate'], ['sequel', 'conflict'], ['edition', 'conflict'],
    ])
    expect(net.edges[0].evidence).toContain('不同演绎')
    expect(findPaths(net, root.id, 'bgm:11')).toEqual([])
    expect(lensNetwork(net, root.id, 'order').nodes.map(n => n.bgmId)).toEqual([10])
  })

  it('书籍端返回动画与三次元不证明改编；词与类型不符、游戏、音乐不借用书籍身份', async () => {
    answer([link(11, '动画'), link(12, '三次元', 6), link(13, '动画', 1), link(14, '书籍', 2),
      link(15, '原作', 3), link(16, '原作', 4), link(17, '续集', 2)])
    expect(await query()).toContain('部分')
    const net = cachedNetwork([{ ...root, id: 'record:test', level: 'record', category: 'manga' }], now)
    expect(net.nodes.map(n => [n.bgmId, n.category])).toEqual([[11, 'anime'], [12, 'screen'], [17, 'anime']])
    expect(net.edges.map(e => e.status)).toEqual(['candidate', 'candidate', 'conflict'])
  })
})

describe('模拟公开关系：最小化元数据，重读仍校验', () => {
  it('保留显式日期的年份与对应官方封面；不改本地条目、不发图片请求', async () => {
    answer([{ ...link(11), date: '2024-02-29', images: { common: image(12), medium: image(11), large: '不保存' }, summary: '不保存' },
      { ...link(12), year: 2025, images: { large: image(12).replace('/r/800', '') } },
      { ...link(13), year: '2026', date: '2026-09' }])
    await query()
    const net = graph()
    expect(net.nodes.map(n => n.year)).toEqual(['2001', '2024', '2025', '2026'])
    expect(net.nodes[1].cover).toBe(image(11))
    expect(net.nodes[2].cover).toBe(image(12).replace('/r/800', ''))
    const src = coverSrc(net.nodes[1].cover!, undefined)!
    expect(src).toBe('/api/img?u=' + encodeURIComponent(image(11)))
    expect(coverFallbackSrc(image(11), src)).toBe(image(11))
    const local: WorkNode = { ...root, bgmId: 11, id: 'season:11', cover: '本机', year: '' }
    expect(buildNetwork([root, local], []).nodes[1]).toEqual(local)
    expect(storage.get(key)).not.toMatch(/不保存|summary|images|2024-02|本机/)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('不取标题、错误日期、冲突年份、其他 ID 的图片或任意链接', async () => {
    const bad = ['http://lain.bgm.tv', 'https://user@lain.bgm.tv', 'https://lain.bgm.tv:443', 'https://lain.bgm.tv.example.org',
      'https://example.org', '//lain.bgm.tv'].map((host, i) => image(i + 20).replace('https://lain.bgm.tv', host))
    bad.push(image(26) + '?id=1', image(27) + '#ref', image(28).replace('aa/', '../'), image(29).replace('jpg', 'svg'),
      image(31), image(31).replace('pic/cover', 'pic/user'), 'data:image/png;base64,test', image(33).replace('/aa/', '/%61%61/'))
    const fields = [{ date: '2025-02-29' }, { date: '2024-04-31' }, { date: '2025-00' }, { year: 2026, date: '2025-06-01' },
      { year: '2024Q1' }, { year: 9999 }, { date: 20240801 }, { date: '2024-01-01T00:00Z' }]
    answer(bad.map((url, i) => ({ ...link(20 + i), ...fields[i], name_cn: '同名 2025', images: { common: url } })))
    await query()
    expect(graph().nodes.slice(1)).toHaveLength(bad.length)
    expect(graph().nodes.slice(1).every(n => !n.cover && !n.year)).toBe(true)
    expect(storage.get(key)).not.toMatch(/cover|year|https?:|base64/)
  })

  it('旧版 v1 可读；被改写的图片和年份不进入外部节点，仍保留合法关系', async () => {
    answer([link(11), link(12)])
    await query()
    const pages = JSON.parse(storage.get(key)!)
    Object.assign(pages[0].links[0], { year: '2024<script>', cover: image(12), images: { common: image(11) } })
    storage.set(key, JSON.stringify(pages))
    expect(graph().nodes.slice(1).map(n => [n.year, n.cover])).toEqual([['', undefined], ['', undefined]])
    expect(graph().edges.map(e => e.status)).toEqual(['confirmed', 'confirmed'])
    expect(await query()).toContain('缓存')
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('模拟公开关系：错误与时效', () => {
  it('拒绝、限流、未找到、重定向及意外成功码不清空过期证据，不自动重试', async () => {
    answer([link(11)])
    await query()
    const snapshot = storage.get(key)
    vi.setSystemTime(now + freshness)
    for (const [status, message] of [[400, '不接受'], [401, '匿名'], [403, '匿名'], [404, '未找到'], [429, '限流'], [302, '不可用'], [202, '不可用']] as const) {
      answer([], status)
      await expect(query()).rejects.toThrow(message)
      expect(storage.get(key)).toBe(snapshot)
    }
    expect(graph().edges[0].status).toBe('expired')
    request.mockResolvedValueOnce(new Response('[]', { headers: { 'Content-Type': 'text/html' } }))
    await expect(query()).rejects.toThrow('不是 JSON')
    expect(storage.get(key)).toBe(snapshot)
    expect(request).toHaveBeenCalledTimes(9)
  })

  it('206 与本地截断的可用行降级；截断页不能当作完整缓存命中', async () => {
    answer([link(11)], 206)
    answer(Array.from({ length: 201 }, (_, i) => link(20 + i)))
    for (const count of [1, 200]) {
      expect(await query()).toContain('部分')
      const net = graph()
      expect(net.edges).toHaveLength(count)
      expect(net.edges.every(e => e.status === 'candidate' && e.evidence.includes('部分响应'))).toBe(true)
    }
    expect(request).toHaveBeenCalledTimes(2)
  })
})
