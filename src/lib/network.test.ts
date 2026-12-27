import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildNetwork, edgeLabel, findPaths, lensNetwork, lookupNetwork } from './network'
import type { Edge, EdgeKind, WorkNode } from './r7'

const day = 86_400_000
const now = Date.UTC(2026, 11, 25, 1)
const signal = () => new AbortController().signal
const book = (n: number, fields: Partial<WorkNode> = {}): WorkNode => ({
  id: `season:${n}`, title: `片名 ${n}`, bgmId: n, level: 'season', category: 'anime', media: '动画', year: '',
  collected: true, started: false, done: false, position: '', edition: '', ...fields,
})
const link = (id: number, relation = '续集', type = 2, name = `片名 ${id}`) => ({ id, relation, type, name })
const arc = (a: number, b: number, kind: EdgeKind = 'sequel', extra: Partial<Edge> = {}): Edge => ({
  id: `r:${a}:${b}:${kind}`, from: `season:${a}`, to: `season:${b}`, kind, status: 'confirmed',
  source: 'user', evidence: '本人核对', updatedAt: now, ...extra,
})
const storage = new Map<string, string>()
const fetchMock = vi.fn<typeof fetch>()
const query = (id: number) => lookupNetwork(id, id, signal())
const respond = (data: unknown, status = 200) => fetchMock.mockResolvedValueOnce(Response.json(data, { status }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  storage.clear()
  fetchMock.mockReset()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('公开关系：隔离、可取消、只读', () => {
  it('非单个整数、未确认、取消不发请求，缓存存在也必须确认', async () => {
    for (const id of [null, -1, 0, NaN, 2.5, true, Number.MAX_SAFE_INTEGER + 1, '1', [1, 2], '2?private=1']) {
      await expect(query(id as number)).rejects.toThrow('确认')
    }
    await expect(lookupNetwork(1, 2, signal())).rejects.toThrow('确认')
    await expect(lookupNetwork(1, 1, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).not.toHaveBeenCalled()
    respond([])
    expect(await query(1)).toContain('未返回关联')
    await expect(lookupNetwork(1, 2, signal())).rejects.toThrow('确认')
    expect(await query(1)).toContain('缓存')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('只查一次，只留必要字段；书籍不擅分漫画与小说，跨媒介不推续季', async () => {
    respond([
      { ...link(2, '原作', 1), name_cn: '书目甲', summary: '剧透', images: { large: '不应缓存' }, private: '私人笔记' },
      link(3, '改编', 6), link(4, '续集', 1), link(5, '前传'), link(6, '番外篇'), link(7, '总集篇'),
      link(8), link(8), link(9, '原作', 6), link(10, '主线故事'),
    ])
    await query(1)
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://api.bgm.tv/v0/subjects/1/subjects', {
      method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
    })
    const root = book(1, { position: '私人记录', title: '本地名称' })
    const net = buildNetwork([root], [])
    expect(net.nodes.find(n => n.bgmId === 2)).toMatchObject({ title: '书目甲', category: 'book', collected: false, position: '', level: 'external' })
    expect(net.nodes.find(n => n.bgmId === 3)).toMatchObject({ category: 'screen' })
    expect(net.edges.map(e => [e.from, e.kind, e.to, e.status])).toEqual([
      [root.id, 'adaptation', 'bgm:2', 'confirmed'], [root.id, 'adaptation', 'bgm:3', 'candidate'],
      [root.id, 'sequel', 'bgm:4', 'conflict'], ['bgm:5', 'prequel', root.id, 'confirmed'],
      ['bgm:6', 'side', root.id, 'confirmed'], ['bgm:7', 'recap', root.id, 'confirmed'],
      [root.id, 'sequel', 'bgm:8', 'confirmed'], [root.id, 'adaptation', 'bgm:9', 'confirmed'],
      [root.id, 'side', 'bgm:10', 'confirmed'],
    ])
    expect(net.edges[0]).toMatchObject({ source: 'bgm', evidence: expect.stringContaining('原作'), updatedAt: now, expiresAt: now + day })
    expect(lensNetwork(net, root.id, 'order').nodes.map(n => n.bgmId)).toEqual([1, 8])
    expect([...storage.values()].join('')).not.toMatch(/images|剧透|不应缓存|私人|本地名称|season:|position|summary/)
    expect(await query(1)).toContain('缓存')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('过滤越界类型、脏字段与自连；部分响应和无关联分开', async () => {
    respond([link(1), link(2), link(3, '原作', 4), link(4, '其他'), link(5, '原作', 3), null,
      link(6, '续集', 2, '<script>'), link(7, '续集', 2, 'http://private'), link(8, '__proto__'), { ...link(9), id: '9' }])
    expect(await query(1)).toContain('部分')
    expect(buildNetwork([book(1)], []).nodes.map(n => n.bgmId)).toEqual([1, 2])
    expect([...storage.values()].join('')).not.toMatch(/script|private|proto/)
    respond([link(1)], 206)
    expect(await query(2)).toContain('部分')
  })
  it('只连接可达 ID，重复归属和分篇不借用整季', async () => {
    respond([link(2), link(3, '续集', 2, '某季 上篇'), link(4, '原作', 1), link(5, '续集', 2, '第二季')])
    await query(1)
    expect(buildNetwork([book(9)], []).nodes.map(n => n.bgmId)).toEqual([9])
    const net = buildNetwork([book(1), book(2), book(22, { bgmId: 2 }), book(3), book(4), book(5, { edition: '第三季' })], [])
    expect(net.edges).toHaveLength(4)
    expect(net.edges.every(e => e.to.startsWith('bgm:') && e.status === 'conflict')).toBe(true)
    expect(findPaths(net, 'season:1', 'season:2')).toEqual([])
    const ambiguous = buildNetwork([book(1), book(9, { bgmId: 1 })], [])
    expect(ambiguous.edges).toHaveLength(0)
    expect(ambiguous.notice).toContain('多条')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('另一端已唯一入库：个人决定覆盖相同证据，不修改缓存，解除后再核对', async () => {
    respond([link(2, '改编', 1), link(3)])
    await query(1)
    const nodes = [book(1), book(2, { id: 'record:2', level: 'record', category: 'novel' })]
    const ignored = arc(1, 2, 'adaptation', { to: 'record:2', status: 'ignored' })
    const before = [...storage]
    expect(buildNetwork(nodes, [ignored]).edges.map(e => e.status)).toEqual(['ignored', 'confirmed'])
    expect(buildNetwork(nodes, [{ ...ignored, status: 'confirmed' }]).edges[0].source).toBe('user')
    expect(buildNetwork(nodes, [{ ...ignored, deletedAt: now }]).edges[0].status).toBe('candidate')
    expect(buildNetwork(nodes, [arc(1, 2, 'personal', { to: 'bgm:3' })]).edges).toHaveLength(2)
    expect([...storage]).toEqual(before)
  })
  it('精确 24 小时失效，断网仍可检查旧证据；过期不推路径，超过 30 天不再投影', async () => {
    respond([link(2)])
    await query(1)
    vi.setSystemTime(now + day - 1)
    expect(await query(1)).toContain('缓存')
    vi.setSystemTime(now + day)
    fetchMock.mockRejectedValueOnce(new TypeError('本机诊断信息'))
    await expect(query(1)).rejects.toThrow('无法连接')
    const expired = buildNetwork([book(1)], [])
    expect(expired.edges[0].status).toBe('expired')
    expect(findPaths(expired, 'season:1', 'bgm:2')).toEqual([])
    vi.setSystemTime(now + 31 * day)
    expect(buildNetwork([book(1)], []).edges).toEqual([])
  })
  it('超时、限流、异常状态与格式错误不伪装成空关系，取消不保存', async () => {
    respond([], 429); respond([], 500); respond({}); fetchMock.mockResolvedValueOnce(new Response('not-json'))
    for (const label of ['限流', '暂不可用', '关系表', '不完整']) await expect(query(1)).rejects.toThrow(label)
    const ctrl = new AbortController()
    fetchMock.mockImplementationOnce(async () => { ctrl.abort(); return Response.json([link(2)]) })
    await expect(lookupNetwork(1, 1, ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' })
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('超时', 'TimeoutError')))
    respond([link(4)])
    await expect(query(1)).rejects.toThrow('超时')
    expect(storage.size).toBe(0)
  })
  it('同一 ID 的迟到响应不覆盖新查询', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
    const first = query(1)
    respond([link(3)])
    await query(1)
    finish(Response.json([link(2)]))
    await expect(first).rejects.toThrow('丢弃')
    expect(buildNetwork([book(1)], []).nodes.map(n => n.bgmId)).toEqual([1, 3])
  })
  it('缓存损坏、不可用时不丢本地边，当前页可只读查看', async () => {
    vi.stubGlobal('localStorage', { getItem: () => '{' })
    expect(buildNetwork([book(801), book(802)], [arc(801, 802)]).edges).toHaveLength(1)
    respond([link(805)])
    expect(await query(804)).toContain('本次会话')
    expect(buildNetwork([book(804)], []).nodes.map(n => n.bgmId)).toEqual([804, 805])
  })
})

describe('图谱判读', () => {
  it('保留库内归属；无向按稳定 ID 去重；忽略缺失端、非法层级、自连与旧修订', () => {
    const parent = book(4, { id: 'work:4', level: 'work' })
    const edge = arc(1, 4, 'part', { to: parent.id, source: 'library' })
    const graph = buildNetwork([book(1), book(2), parent], [edge, arc(2, 1, 'personal'), arc(1, 2, 'personal'),
      arc(1, 1), arc(1, 3), arc(1, 2, 'part'), arc(4, 1, 'edition', { from: parent.id }),
      arc(1, 2, 'sequel', { deletedAt: now }), arc(1, 2, 'sequel', { updatedAt: now - 1 })])
    expect(graph.edges).toHaveLength(2)
    expect(graph.edges[0]).toEqual(edge)
    expect(graph.edges[1]).toMatchObject({ from: 'season:1', to: 'season:2', kind: 'personal' })
    expect(edgeLabel('personal')).toBe(edgeLabel('personal', true))
    expect(edgeLabel('adaptation')).toBe('改编自')
    expect(edgeLabel('adaptation', true)).toBe('改编版本')
    expect(edgeLabel('sequel', true)).toBe('前作')
    expect(edgeLabel('prequel', true)).toBe('前传')
    expect(buildNetwork([], [edge])).toEqual({ nodes: [], edges: [] })
  })
  it('仅降级正传环；其他关系环能双向寻路，不把冲突扩散到独立支线', () => {
    const net = buildNetwork([1, 2, 3, 4, 5].map(n => book(n)), [arc(1, 2), arc(2, 3), arc(3, 1), arc(3, 4),
      arc(4, 5, 'side'), arc(5, 1, 'adaptation'), arc(1, 4, 'edition')])
    expect(net.edges.map(e => e.status)).toEqual(['conflict', 'conflict', 'conflict', 'confirmed', 'confirmed', 'confirmed', 'confirmed'])
    expect(findPaths(net, 'season:3', 'season:1').map(p => p.length)).toEqual([2, 3])
    expect(findPaths(net, 'season:3', 'season:3')).toEqual([])
    expect(lensNetwork(net, 'season:4', 'order').nodes.map(n => n.bgmId)).toEqual([3, 4])
  })
  it('有共同前缀、后缀和并行关系，按跳数返回最多三条，逆查不逆写', () => {
    const nodes = [1, 2, 3, 4, 5, 6, 7].map(n => book(n))
    const edges = [arc(1, 2), arc(2, 5), arc(2, 3), arc(3, 5), arc(2, 4), arc(4, 7), arc(7, 5), arc(5, 6), arc(2, 5, 'personal')]
    const graph = buildNetwork(nodes, edges)
    const paths = findPaths(graph, 'season:6', 'season:1')
    expect(paths.map(p => p.length)).toEqual([3, 3, 4])
    expect(paths.every(p => p[0].to === 'season:6' && p.at(-1)!.from === 'season:1')).toBe(true)
    expect(paths[0][1].kind).toBe('sequel')
    expect(paths[1][1].kind).toBe('personal')
    expect(findPaths(graph, 'season:6', 'season:99')).toEqual([])
  })
  it('五种视角只读同一连通范围；并列、无时间、无个人事件不伪造先后', () => {
    const nodes = [book(1, { year: '2023', touchedAt: now - day }), book(2, { year: '2021' }),
      book(3, { year: '2021', touchedAt: now }), book(4), book(5, { year: '1990', touchedAt: now }), book(6, { touchedAt: now + day })]
    const net = buildNetwork(nodes, [arc(1, 2), arc(1, 3, 'adaptation'), arc(4, 3, 'edition'),
      arc(1, 5, 'personal', { status: 'ignored' }), arc(2, 6, 'recap')])
    const read = (lens: Parameters<typeof lensNetwork>[2]) => lensNetwork(net, 'season:1', lens).nodes.map(n => n.bgmId)
    expect(read('all')).toEqual([1, 2, 3, 4, 6])
    expect(read('order')).toEqual([1, 2])
    expect(read('adaptations')).toEqual([1, 3, 4])
    expect(read('timeline')).toEqual([2, 3, 1, 4, 6])
    expect(read('trail')).toEqual([3, 1])
    expect(net.nodes).toEqual(nodes)
  })
  it('千季长链无固定深度截断，不枚举指数级分支', () => {
    const nodes = Array.from({ length: 1000 }, (_, i) => book(i + 1))
    const edges = Array.from({ length: 999 }, (_, i) => arc(i + 1, i + 2))
    const net = buildNetwork(nodes, edges)
    expect(findPaths(net, 'season:1000', 'season:1').map(p => p.length)).toEqual([999])
    expect(lensNetwork(net, 'season:744', 'order').nodes).toEqual(nodes)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
