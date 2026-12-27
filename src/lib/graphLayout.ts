import type { Edge, EdgeKind, Network, NodeKey, WorkNode } from './r7'

// 统一画面从「依据」指向「派生」，不改变来源、存储和路径里的真实方向。
export const edgeStyle = {
  sequel: { band: 'main', label: '续作' }, prequel: { band: 'main', label: '正作' },
  adaptation: { band: 'adapt', label: '改编' }, side: { band: 'side', label: '番外' },
  recap: { band: 'side', label: '总集' }, remake: { band: 'side', label: '重制' },
  edition: { band: 'version', label: '版本' }, part: { band: 'version', label: '分部' },
  personal: { band: 'personal', label: '关联' },
} as const
export type Band = (typeof edgeStyle)[EdgeKind]['band']
export const bands: Record<Band, string> = { main: '正传', adapt: '改编', side: '支线', version: '版本', personal: '个人' }
export function readingEnds(e: Edge): [NodeKey, NodeKey] {
  return e.kind === 'sequel' || e.kind === 'prequel' || e.kind === 'personal' ? [e.from, e.to] : [e.to, e.from]
}
export function opposite(e: Edge, id: NodeKey) { return id === e.from ? e.to : e.from }
export function local<T extends WorkNode>(n: T | undefined): n is T & { id: import('./r7').LocalKey } {
  return !!n && n.level !== 'external' && n.id.startsWith(n.level + ':') && n.id.length > n.level.length + 1
}

export function adjacency(edges: Edge[]) {
  const links = new Map<NodeKey, Edge[]>()
  for (const e of edges) {
    for (const id of [e.from, e.to]) {
      if (!links.has(id)) links.set(id, [])
      links.get(id)!.push(e)
    }
  }
  return links
}

// 从入口而不是当前焦点判定防剧透。遮住未进入的后续、番外及其后代；
// 同一作品经另一条路径到达时仍共用同一遮罩。无来源的外部线索同样不预览。
export function hiddenWorks(net: Network, root: NodeKey) {
  const known = new Set(net.nodes.filter(n => n.started || n.done || n.id === root).map(n => n.id))
  const hidden = new Set<NodeKey>()
  const links = adjacency(net.edges.filter(e => !e.deletedAt && e.status !== 'ignored'))
  const reached = new Set([root])
  const queue = [root]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    for (const edge of links.get(id) ?? []) {
      const next = opposite(edge, id)
      const child = readingEnds(edge)[1] === next
      if (!known.has(next) && (edge.status !== 'confirmed' || (child && edge.kind !== 'personal' && edge.kind !== 'edition'))) hidden.add(next)
      if (!reached.has(next)) { reached.add(next); queue.push(next) }
    }
  }
  for (const n of net.nodes) if (!local(n) && !known.has(n.id)) hidden.add(n.id)
  return hidden
}

export interface Box { x: number; y: number; width: number; height: number }
export interface Card extends Box { id: NodeKey; primary: boolean }
interface Point { x: number; y: number }
interface Wire { edge: Edge; path: string; tag?: Point }
export interface Layout {
  cards: Card[]; wires: Wire[]; folded: Partial<Record<Band, number>>; width: number; height: number
}
const pitchX = 244
const pitchY = 182
const priority: Record<Band, number> = { main: 0, adapt: 1, side: 2, version: 3, personal: 4 }
const quota: Record<Band, number> = { main: 4, adapt: 4, side: 4, version: 3, personal: 2 }
const bandOf = (edge: Edge) => edgeStyle[edge.kind].band

// 第一遍沿正传铺开，第二遍从已落下的节点向上下两侧生长。位置只取决于
// 已放置的邻居，不取决于尚未展开的子树大小；分支可按类型独立扩容。
export function graphLayout(net: Network, focus: NodeKey, extra: Partial<Record<Band, number>> = {}, trace: Edge[] = []): Layout {
  const vertices = new Set(net.nodes.map(n => n.id))
  const traced = new Set(trace.map(e => e.id))
  const edges = net.edges.filter(e => e.status === 'confirmed' && !e.deletedAt && vertices.has(e.from) && vertices.has(e.to) && e.from !== e.to)
  edges.sort((a, b) => Number(traced.has(b.id)) - Number(traced.has(a.id)) || priority[bandOf(a)] - priority[bandOf(b)] || a.id.localeCompare(b.id))
  const links = adjacency(edges)
  // 主轴左侧优先留给拥有更多直接改编或版本的依据，防止短篇先占满主轴。
  const reach = (e: Edge) => e.kind === 'adaptation' && e.from === focus ? links.get(e.to)?.length ?? 0 : 0
  links.get(focus)?.sort((a, b) => Number(traced.has(b.id)) - Number(traced.has(a.id))
    || priority[bandOf(a)] - priority[bandOf(b)] || reach(b) - reach(a))
  const cards: Card[] = []
  const placed = new Map<NodeKey, Card>()
  const occupied = new Set<string>()
  const used = { main: 0, adapt: 0, side: 0, version: 0, personal: 0 }
  const folded: Layout['folded'] = {}
  const pending = new Map<NodeKey, Band>()
  function place(id: NodeKey, x: number, y: number, primary: boolean) {
    const [width, height] = id === focus ? [188, 158] : primary ? [166, 131] : [164, 84]
    const card = { id, x, y, primary, width, height }
    occupied.add(x + ':' + y)
    placed.set(id, card)
    cards.push(card)
  }
  if (vertices.has(focus)) place(focus, 0, 0, true)
  for (let i = 0; i < cards.length; i++) {
    const p = cards[i]
    for (const edge of links.get(p.id) ?? []) {
      const id = opposite(edge, p.id)
      if (placed.has(id)) continue
      const band = bandOf(edge)
      if (!traced.has(edge.id) && used[band] >= quota[band] + (extra[band] ?? 0)) {
        if (!pending.has(id)) pending.set(id, band)
        continue
      }
      used[band]++
      const toward = readingEnds(edge)[0] === p.id ? 1 : -1
      const primary = band === 'main' || (band === 'adapt' && toward < 0 && !p.y)
      let x = p.x
      let y = p.y
      const free = (a: number, b: number) => !occupied.has(a + ':' + b)
      if (primary && free(x + toward * pitchX, y)) x += toward * pitchX
      else {
        const dy = band === 'version' || band === 'personal' || edge.kind === 'recap' || (band === 'adapt' && toward < 0) ? 1 : -1
        // 较远的支线宁可沿外侧换行，不把中心挤到一旁。
        let j = 0
        do {
          const column = j % 5
          y = p.y + dy * (1 + Math.floor(j / 5)) * pitchY
          const direction = p.x < 0 ? -1 : 1
          x = p.x + direction * (column % 2 ? 1 : -1) * Math.ceil(column / 2) * pitchX
          j++
        } while (!free(x, y))
      }
      pending.delete(id)
      place(id, x, y, primary && !y)
    }
  }
  for (const band of pending.values()) folded[band] = (folded[band] ?? 0) + 1
  const left = Math.min(...cards.map(c => c.x - c.width / 2), 0) - 20
  const top = Math.min(...cards.map(c => c.y - c.height / 2), 0) - 17
  const width = Math.max(...cards.map(c => c.x + c.width / 2), 0) - left + 20
  const height = Math.max(...cards.map(c => c.y + c.height / 2), 0) - top + 17
  for (const c of cards) { c.x -= left; c.y -= top }
  const wires: Wire[] = []
  const tags: Point[] = []
  const pairs = new Map<string, number>()
  // 稠密图只绘制局部边。所有关系仍在清单里，用路径查询时选中的边排最前。
  for (const edge of edges) {
    if (wires.length >= Math.max(32, cards.length * 2)) break
    const [start, end] = readingEnds(edge)
    const a = placed.get(start), b = placed.get(end)
    if (!a || !b) continue
    const key = [start, end].sort().join('\0')
    const index = pairs.get(key) ?? 0
    pairs.set(key, index + 1)
    const offset = (index % 2 ? 1 : -1) * Math.ceil(index / 2) * 30
    const { path, candidates } = route(a, b, Math.min(31, Math.max(-31, offset)))
    const tag = candidates.find(t => t.x >= 22 && t.y >= 14 && t.x <= width - 22 && t.y <= height - 14
      && !cards.some(c => Math.abs(t.x - c.x) < c.width / 2 + 21 && Math.abs(t.y - c.y) < c.height / 2 + 13)
      && !tags.some(c => Math.abs(t.x - c.x) < 45 && Math.abs(t.y - c.y) < 27))
    if (tag) tags.push(tag)
    wires.push({ edge, path, tag })
  }
  return { cards, wires, folded, width, height }
}

// 相邻节点用直线或 S 弧；跨越多格时走两个栅格之间的走廊，不穿过封面。
function route(a: Card, b: Card, offset: number) {
  const dx = b.x - a.x, dy = b.y - a.y
  const sx = Math.sign(dx), sy = Math.sign(dy)
  const horizontal = !dy && Math.abs(dx) === pitchX
  const vertical = !!dy && Math.abs(dy) === pitchY && Math.abs(dx) <= pitchX
  if (horizontal || vertical) {
    const x1 = a.x + (horizontal ? sx * a.width / 2 : offset)
    const x2 = b.x - (horizontal ? sx * (b.width / 2 + 3) : -offset)
    const y1 = a.y + (horizontal ? offset : sy * a.height / 2)
    const y2 = b.y - (horizontal ? -offset : sy * (b.height / 2 + 3))
    const mid = (y1 + y2) / 2
    const path = dx && dy ? `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}` : `M${x1} ${y1}L${x2} ${y2}`
    return { path, candidates: [0.5, .33, .67].map(t => ({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t })) }
  }
  const dir = sx || (a.x < pitchX / 2 + 15 ? 1 : -1)
  const level = sy || (a.y < pitchY / 2 + 20 ? 1 : -1)
  const x1 = a.x + dir * pitchX / 2 + offset / 3
  const x2 = b.x - (sx || -dir) * pitchX / 2 + offset / 3
  const y = a.y + level * pitchY / 2 + offset / 6
  const points = [
    { x: a.x + dir * a.width / 2, y: a.y + offset }, { x: x1, y: a.y + offset },
    { x: x1, y }, { x: x2, y }, { x: x2, y: b.y + offset },
    { x: b.x - (sx || -dir) * (b.width / 2 + 3), y: b.y + offset },
  ].filter((p, i, list) => !i || p.x !== list[i - 1].x || p.y !== list[i - 1].y)
  const candidates: Point[] = []
  let path = `M${points[0].x} ${points[0].y}`
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1], p = points[i], next = points[i + 1]
    for (const t of [.5, .25, .75]) candidates.push({ x: prev.x + (p.x - prev.x) * t, y: prev.y + (p.y - prev.y) * t })
    if (!next) { path += `L${p.x} ${p.y}`; continue }
    const r = Math.min(14, Math.hypot(prev.x - p.x, prev.y - p.y) / 2, Math.hypot(next.x - p.x, next.y - p.y) / 2)
    path += `L${p.x + Math.sign(prev.x - p.x) * r} ${p.y + Math.sign(prev.y - p.y) * r}Q${p.x} ${p.y} ${p.x + Math.sign(next.x - p.x) * r} ${p.y + Math.sign(next.y - p.y) * r}`
  }
  return { path, candidates }
}

// 同毫秒内编辑、撤销或系统时钟回拨时，修订仍需严格单调；恢复时不携带墓碑字段。
export function reviseEdge(input: Edge, previous?: Edge, now = Date.now()): Edge {
  const updatedAt = Math.max(now, (previous?.updatedAt ?? 0) + 1, previous?.deletedAt ? previous.deletedAt + 1 : 0)
  const { deletedAt, ...edge } = input
  return deletedAt ? { ...edge, updatedAt, deletedAt: updatedAt } : { ...edge, updatedAt }
}
