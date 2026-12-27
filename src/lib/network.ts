import type { Edge, EdgeKind, Lens, Network, NodeKey, WorkNode } from './r7'
import { cachedNetwork, freshness } from './networkCatalog'
export { lookupNetwork } from './networkCatalog'
export { findPaths } from './networkPaths'

const labels: Record<EdgeKind, [string, string]> = {
  sequel: ['续作', '前作'], prequel: ['正作', '前传'],
  adaptation: ['改编自', '改编版本'], part: ['隶属于', '收录的季或卷'],
  edition: ['版本所属', '其他版本'], side: ['番外所属', '番外'],
  recap: ['总集取材自', '总集篇'], remake: ['重制自', '重制版'],
  personal: ['我的关联', '我的关联'],
}
export function edgeLabel(kind: EdgeKind, reverse = false): string {
  return labels[kind][reverse ? 1 : 0]
}

function add<T>(map: Map<NodeKey, T[]>, key: NodeKey, value: T) {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

// 仅正传有无环约束。迭代两遍求强连通分量，避免误伤接在环外的正常分支。
function markCycles(edges: Edge[]) {
  const forward = new Map<NodeKey, NodeKey[]>()
  const backward = new Map<NodeKey, NodeKey[]>()
  for (const e of edges) {
    if (e.kind !== 'sequel' || e.status !== 'confirmed') continue
    add(forward, e.from, e.to)
    add(backward, e.to, e.from)
  }
  const done = new Set<NodeKey>(), order: NodeKey[] = []
  for (const start of forward.keys()) {
    if (done.has(start)) continue
    const stack = [{ id: start, i: 0 }]
    done.add(start)
    while (stack.length) {
      const top = stack[stack.length - 1]
      const next = forward.get(top.id)?.[top.i++]
      if (next === undefined) {
        order.push(top.id)
        stack.pop()
      } else if (!done.has(next)) {
        done.add(next)
        stack.push({ id: next, i: 0 })
      }
    }
  }
  const component = new Map<NodeKey, NodeKey>()
  for (const start of order.reverse()) {
    if (component.has(start)) continue
    const queue = [start]
    component.set(start, start)
    for (const id of queue) for (const next of backward.get(id) ?? []) {
      if (component.has(next)) continue
      component.set(next, start)
      queue.push(next)
    }
  }
  for (const e of edges) {
    if (e.kind === 'sequel' && e.status === 'confirmed' && component.get(e.from) === component.get(e.to)) e.status = 'conflict'
  }
}

const keyOf = (e: Edge, reverse = false) => JSON.stringify([e.kind, reverse ? e.to : e.from, reverse ? e.from : e.to, e.scope?.trim() ?? ''])
const revision = (e: Edge) => Math.max(e.updatedAt, e.deletedAt ?? 0)

// 只投影。调用方需传完整个人决定（包括忽略与墓碑）及真实的库内归属边。
export function buildNetwork(nodes: WorkNode[], edges: Edge[]): Network {
  const now = Date.now()
  const cache = cachedNetwork(nodes, now)
  const works = new Map([...nodes, ...cache.nodes].map(n => [n.id, n]))
  const byId = new Map<string, Edge>()
  for (const e of [...edges, ...cache.edges]) {
    const old = byId.get(e.id)
    if (!old || (old.source !== 'user' && e.source === 'user') ||
        (old.source === e.source && (revision(e) > revision(old) || (revision(e) === revision(old) && e.deletedAt)))) byId.set(e.id, e)
  }
  const active = new Map<string, Edge>()
  for (const original of byId.values()) {
    const a = works.get(original.from), b = works.get(original.to)
    if (original.deletedAt || !a || !b || a.id === b.id) continue
    if (original.source === 'user' && (a.level === 'external' || b.level === 'external')) continue
    if ((original.kind === 'part' && (a.level === 'work' || b.level === 'season')) ||
        (original.kind === 'edition' && a.level === 'work')) continue
    const e = { ...original }
    if (e.kind === 'personal' && e.from > e.to) [e.from, e.to] = [e.to, e.from]
    if (e.source === 'bgm') {
      const until = e.updatedAt + freshness
      e.expiresAt = Math.min(e.expiresAt ?? until, until)
      if (!Number.isSafeInteger(e.updatedAt) || e.updatedAt <= 0 || e.updatedAt > now) e.expiresAt = 0
    }
    if (e.status !== 'ignored' && e.expiresAt !== undefined && !(e.expiresAt > now)) e.status = 'expired'
    const key = keyOf(e)
    const old = active.get(key)
    if (old) {
      // 个人判断不改来源缓存；恢复忽略或解除后可再看到来源。反向与异类证据独立。
      if (old.source === 'user' && e.source !== 'user') continue
      if (old.source === e.source && (old.status !== 'expired' && e.status === 'expired' ||
          ((e.status === 'expired') === (old.status === 'expired') && old.updatedAt >= e.updatedAt))) continue
      if (e.source === 'bgm' && old.source === 'library') continue
    }
    active.set(key, e)
  }
  // “改编”等非定向候选经交换方向确认后，也不应在另一端重复提示。
  const result = [...active.values()].filter(e => {
    if (e.source !== 'bgm' || e.status !== 'candidate') return true
    const decision = active.get(keyOf(e, true))
    return decision?.source !== 'user' || decision.status !== 'confirmed'
  })
  markCycles(result)
  for (const e of result) {
    if (e.kind === 'personal' || e.status !== 'confirmed') continue
    const other = active.get(keyOf(e, true))
    if (other?.status === 'confirmed') e.status = other.status = 'conflict'
  }
  const notice = [cache.notice, result.some(e => e.status === 'conflict') && '存在冲突，相关边不参与路径或顺序。',
    result.some(e => e.status === 'expired') && '已过期的来源仅供复核。'].filter(Boolean).join(' ')
  return { nodes: [...works.values()], edges: result, ...(notice ? { notice } : {}) }
}

function connected(edges: Edge[], root: NodeKey) {
  const links = new Map<NodeKey, NodeKey[]>()
  for (const e of edges) {
    add(links, e.from, e.to)
    add(links, e.to, e.from)
  }
  const seen = new Set([root])
  for (const key of seen) for (const next of links.get(key) ?? []) seen.add(next)
  return seen
}

// 同级分支并列，绝不把归属、前传或支线推成“下一部”。
function ordered(nodes: WorkNode[], edges: Edge[]) {
  const incoming = new Map(nodes.map(n => [n.id, 0]))
  const next = new Map<NodeKey, NodeKey[]>()
  for (const e of edges) {
    add(next, e.from, e.to)
    incoming.set(e.to, incoming.get(e.to)! + 1)
  }
  const works = new Map(nodes.map(n => [n.id, n]))
  const queue = nodes.filter(n => incoming.get(n.id) === 0)
  for (const n of queue) for (const id of next.get(n.id) ?? []) {
    const left = incoming.get(id)! - 1
    incoming.set(id, left)
    if (!left) queue.push(works.get(id)!)
  }
  return queue
}

function byRelease(nodes: WorkNode[]) {
  // 同年中存在低精度信息，不能暗示它比已知月份更早；只在同精度的槽位内排序。
  const dates = new Map<WorkNode, string>()
  for (const node of nodes) {
    const date = node.year.trim().match(/^([1-9]\d{3}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?)(?:年|$)/)?.[1]
    if (date && (date.length < 10 || new Date(date).toISOString().slice(0, 10) === date)) dates.set(node, date)
  }
  nodes.sort((a, b) => Number(dates.get(a)?.slice(0, 4) ?? Infinity) - Number(dates.get(b)?.slice(0, 4) ?? Infinity))
  const groups = new Map<string, WorkNode[]>()
  for (const [n, date] of dates) {
    const key = date.length + date.slice(0, 4)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(n)
  }
  for (const group of groups.values()) group.sort((a, b) => dates.get(a)!.localeCompare(dates.get(b)!)).reverse()
  return nodes.map(n => {
    const date = dates.get(n)
    return date ? groups.get(date.length + date.slice(0, 4))!.pop()! : n
  })
}

export function lensNetwork(net: Network, root: NodeKey, lens: Lens): Network {
  const now = Date.now()
  const ids = new Set(net.nodes.map(n => n.id))
  if (!ids.has(root)) return { ...net, nodes: [], edges: [] }
  const eligible = net.edges.filter(e => e.status === 'confirmed' && !e.deletedAt && e.from !== e.to && ids.has(e.from) && ids.has(e.to) &&
    (e.expiresAt === undefined || e.expiresAt > now) && (lens !== 'order' || e.kind === 'sequel'))
  const scope = connected(eligible, root)
  let edges = eligible.filter(e => scope.has(e.from))
  let nodes = net.nodes.filter(n => scope.has(n.id))
  if (lens === 'order') {
    nodes = ordered(nodes, edges)
    if (nodes.length !== scope.size) return { nodes: net.nodes.filter(n => n.id === root), edges: [], notice: '正传顺序存在冲突。' }
  } else if (lens === 'adaptations') {
    edges = edges.filter(e => e.kind === 'adaptation' || e.kind === 'edition')
    const involved = new Set(edges.flatMap(e => [e.from, e.to]))
    nodes = nodes.filter(n => n.id === root || involved.has(n.id))
  } else if (lens === 'timeline') nodes = byRelease(nodes)
  else if (lens === 'trail') {
    nodes = nodes.filter(n => n.collected && n.level !== 'external' && n.level !== 'work' &&
      Number.isSafeInteger(n.touchedAt) && n.touchedAt! > 0 && n.touchedAt! <= now).sort((a, b) => b.touchedAt! - a.touchedAt!)
    const seen = new Set(nodes.map(n => n.id))
    edges = edges.filter(e => seen.has(e.from) && seen.has(e.to))
  }
  return { ...net, nodes, edges }
}
