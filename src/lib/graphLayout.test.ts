import { describe, expect, it } from 'vitest'
import { graphLayout, hiddenWorks, local, readingEnds, reviseEdge } from './graphLayout'
import type { Edge, Network, NodeKey, WorkNode } from './r7'

const id = (i: number): NodeKey => 'record:' + i as NodeKey
const node = (i: number): WorkNode => ({
  id: id(i), level: 'record', title: '同名', media: '小说', year: '', edition: '', category: 'novel', position: '',
  collected: true, started: false, done: false,
})
const edge = (a: number, b: number, kind: Edge['kind'] = 'sequel'): Edge => ({
  id: [a, b, kind].join(':'), from: id(a), to: id(b), kind, status: 'confirmed', source: 'user', evidence: '', updatedAt: 100,
})
const data = (n: number, edges: Edge[]): Network => ({ nodes: Array.from({length: n}, (_, i) => node(i)), edges })

describe('作品关系网画布', () => {
  it('前作在左，派生在右，画面方向不改原始边，个人边无序', () => {
    const e = edge(0, 2, 'adaptation')
    expect(readingEnds(e)).toEqual([id(2), id(0)])
    expect(e.from).toBe(id(0))
    expect(readingEnds(edge(0, 1, 'prequel'))).toEqual([id(0), id(1)])
    const net = data(5, [e, edge(0, 1), edge(3, 0, 'side'), edge(4, 2, 'edition')])
    const { cards, wires } = graphLayout(net, id(0))
    const at = (i: number) => cards.find(c => c.id === id(i))!
    expect(at(2).x).toBeLessThan(at(0).x)
    expect(at(0).x).toBeLessThan(at(1).x)
    expect(at(3).y).toBeLessThan(at(0).y)
    expect(at(4).y).toBeGreaterThan(at(2).y)
    expect(wires.every(w => w.tag)).toBe(true)
    expect(graphLayout(data(5, [...net.edges].reverse()), id(0)).cards).toEqual(cards)
  })
  it('混合关系、回路、平行边、空图、缺端；绝不把候选当作确定路径', () => {
    expect(graphLayout(data(0, []), id(0)).cards).toHaveLength(0)
    const net = data(4, [edge(0, 1), edge(1, 0, 'adaptation'), edge(0, 2, 'personal'), edge(2, 1, 'side'),
      edge(1, 16), { ...edge(0, 3), status: 'candidate' }, { ...edge(3, 1), deletedAt: 5 }])
    const { wires, cards } = graphLayout(net, id(0))
    expect(cards).toHaveLength(3)
    expect(wires).toHaveLength(4)
    expect(wires[0].path).not.toBe(wires[1].path)
    expect(wires[0].tag).not.toEqual(wires[1].tag)
  })
  it('上千项默认分层；展开不叠卡，画布内标签避让，比较路径不被折叠', () => {
    const edges = Array.from({ length: 1000 }, (_, i) => edge(i + 1, 0, 'side'))
    const net = data(1001, edges)
    const first = graphLayout(net, id(0))
    expect(first.cards).toHaveLength(5)
    expect(first.folded.side).toEqual(996)
    const { cards, wires, width, height } = graphLayout(net, id(0), { side: 20 }, [edges[899]])
    expect(cards.some(c => c.id === id(900))).toBe(true)
    for (const c of cards) {
      expect(cards.filter(b => Math.abs(c.x - b.x) < (c.width + b.width) / 2 && Math.abs(c.y - b.y) < (c.height + b.height) / 2)).toEqual([c])
    }
    for (const { path, tag } of wires) {
      const coords = path.match(/-?[\d.]+/g)!.map(Number)
      expect(coords.every((n, i) => n >= 0 && n <= (i % 2 ? height : width))).toBe(true)
      if (tag) expect(cards.some(c => Math.abs(c.x - tag.x) < c.width / 2 + 20 && Math.abs(c.y - tag.y) < c.height / 2 + 12)).toBe(false)
    }
  })
  it('同名作品按 ID 独立遮蔽；本人已知目标、原著、已开始的后续保留', () => {
    const net = data(6, [edge(0, 1), edge(1, 2), edge(0, 3, 'adaptation'), edge(4, 0, 'side'), edge(0, 5)])
    net.nodes[5].started = true
    expect(hiddenWorks(net, id(0))).toEqual(new Set([id(1), id(2), id(4)]))
    expect(local({ ...node(0), level: 'external' })).toBe(false)
    expect(local({ ...node(1), id: 'bgm:123' })).toBe(false)
  })
  it('系统时钟回拨时解除仍比旧版本新；撤销使用原 ID 且完全移除删除标记', () => {
    const old = edge(0, 1)
    const removed = reviseEdge({ ...old, deletedAt: 20 }, old, 20)
    expect(removed.updatedAt).toBe(101)
    expect(removed.deletedAt).toBe(101)
    const restored = reviseEdge(old, removed, 20)
    expect(restored).toEqual({ ...old, updatedAt: 102 })
    expect(restored).not.toHaveProperty('deletedAt')
  })
})
