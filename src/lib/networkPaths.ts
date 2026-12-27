import type { Edge, Network, NodeKey } from './r7'

type Links = Map<NodeKey, Edge[]>
const other = (e: Edge, id: NodeKey) => e.from === id ? e.to : e.from

// 对每个偏离点只找一条最短后缀。父边同时是访问标记，不复制整条搜索路径。
function shortest(links: Links, start: NodeKey, end: NodeKey, prefix: Set<NodeKey>, banned: Set<Edge>) {
  const parent = new Map<NodeKey, Edge>()
  const queue = [start]
  for (const id of queue) for (const edge of links.get(id) ?? []) {
    if (banned.has(edge)) continue
    const next = other(edge, id)
    if (next === start || prefix.has(next) || parent.has(next)) continue
    parent.set(next, edge)
    if (next === end) {
      const path: Edge[] = []
      for (let at = end; at !== start;) {
        const step = parent.get(at)!
        path.push(step)
        at = other(step, at)
      }
      return path.reverse()
    }
    queue.push(next)
  }
}

/** Yen 的前三条简单路径。可以逆向走，结果中的每段仍是原始证据边。 */
export function findPaths(net: Network, a: NodeKey, b: NodeKey): Edge[][] {
  const ids = new Set(net.nodes.map(n => n.id))
  if (a === b || !ids.has(a) || !ids.has(b)) return []
  const links: Links = new Map()
  const now = Date.now()
  for (const e of net.edges) {
    if (e.status !== 'confirmed' || e.deletedAt || e.from === e.to || !ids.has(e.from) || !ids.has(e.to) ||
        (e.expiresAt !== undefined && e.expiresAt <= now)) continue
    for (const id of [e.from, e.to]) {
      if (!links.has(id)) links.set(id, [])
      links.get(id)!.push(e)
    }
  }
  // 同跳数时优先保留共同原著等明确业务路径，避免归属索引淹没解释。
  const priority = (e: Edge) => e.kind === 'adaptation' ? 0 : e.kind === 'personal' || e.kind === 'part' ? 2 : 1
  for (const list of links.values()) list.sort((x, y) => priority(x) - priority(y) || x.id.localeCompare(y.id))
  const first = shortest(links, a, b, new Set(), new Set())
  if (!first) return []
  const result = [first]
  const candidates = new Map<string, Edge[]>()
  while (result.length < 3) {
    const path = result[result.length - 1]
    let common = result.slice()
    let at = a
    const prefix = new Set<NodeKey>()
    for (let i = 0; i < path.length; i++) {
      const banned = new Set(common.map(p => p[i]))
      if (links.get(at)!.length > banned.size + (i === 0 ? 0 : 1)) {
        const suffix = shortest(links, at, b, prefix, banned)
        if (suffix) {
          const candidate = path.slice(0, i).concat(suffix)
          candidates.set(JSON.stringify(candidate.map(e => e.id)), candidate)
        }
      }
      prefix.add(at)
      at = other(path[i], at)
      common = common.filter(p => p[i] === path[i])
    }
    const next = [...candidates].sort((a, b) => a[1].length - b[1].length)[0]
    if (!next) break
    candidates.delete(next[0])
    result.push(next[1])
  }
  return result
}
