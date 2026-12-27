import { useEffect, useMemo, useState } from 'react'
import { db } from '@/db'
import type { SeasonRow } from '@/types'
import type { ShelfRecord } from './mediaShelf'
import type { Edge, LocalKey, Network, RecordEvent } from './r7'
import { useLive } from './useLive'
import { projectNetwork, saveRelation } from './workConnections'
import { buildNetwork, lookupNetwork } from './network'

const emptyEvents: RecordEvent[] = []
const emptyEdges: Edge[] = []

/** 公开缓存可能跨媒介；关闭试用后也不能通过关系或候选找回其它类别。 */
export function animeOnly(graph: Network): Network {
  const nodes = graph.nodes.filter(node => node.category === 'anime')
  const allowed = new Set(nodes.map(node => node.id))
  return { ...graph, nodes, edges: graph.edges.filter(edge => allowed.has(edge.from) && allowed.has(edge.to)) }
}

/** 详情、图谱、计划共用单一投影；不预取来源，不把被关闭的类目带进图。 */
export function useWorkNetwork(rows: SeasonRow[], shelf: ShelfRecord[], enabled: boolean, mediaLab: boolean) {
  const [revision, refresh] = useState(0)
  const raw = useLive(() => enabled ? db.relations.toArray() : emptyEdges, [enabled]) ?? emptyEdges
  const events = useLive(() => enabled && mediaLab ? db.recordEvents.toArray() : emptyEvents, [enabled, mediaLab]) ?? emptyEvents
  const graph = useMemo(() => {
    if (!enabled) return { nodes: [], edges: [] }
    const local = projectNetwork(rows, shelf, raw, events)
    const net = buildNetwork(local.nodes, local.edges)
    return mediaLab ? net : animeOnly(net)
  }, [rows, shelf, raw, events, revision, enabled, mediaLab])
  useEffect(() => {
    if (!enabled) return
    // 渲染期间也让过期证据退出已确认路径。
    const now = Date.now()
    const next = graph.edges.reduce((min, e) => e.expiresAt && e.expiresAt > now ? Math.min(min, e.expiresAt) : min, Infinity)
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(() => refresh(r => r + 1), Math.min(next - now + 10, 2147483647))
    return () => window.clearTimeout(timer)
  }, [enabled, graph])
  return {
    ...graph,
    onSave: (change: Edge) => saveRelation(change, raw.find(e => e.id === change.id)),
    onLookup: async (id: number, signal: AbortSignal) => {
      const confirmed = graph.nodes.find(n => n.bgmId === id)?.bgmId
      if (!confirmed) throw new Error('该条目已离开当前范围，请重新核对')
      const message = await lookupNetwork(id, confirmed, signal)
      if (!signal.aborted) refresh(r => r + 1)
      return message
    },
  }
}

/** 只需恢复对象，不把进度、搜索词、网址或曾经的快照放进导航状态。 */
export function nextPath(path: LocalKey[], next: LocalKey) {
  const at = path.indexOf(next)
  return at < 0 ? [...path.slice(-15), next] : path.slice(0, at + 1)
}
