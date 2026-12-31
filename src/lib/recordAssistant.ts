import { db } from '@/db'
import { validDate } from './assistantBriefingEvents'
import { intentText } from './crossLibrary'
import { hasProgress } from './mediaResume'
import { mediaLabels, positionLabel, removed, type ShelfRecord } from './mediaShelf'
import { buildNetwork } from './network'
import { categoryOf, type Edge, type Network, type PersonalPlan, type RecordState, type WorkNode } from './r7'
import { setPlan } from './workConnections'

// 入口传来的是原始 ID 的上限，不是查询提示。空选、重复身份、已移除都不能退回全库。
export function scopeRecords(ids: string[], shelf: ShelfRecord[]) {
  const allowed = new Set(ids.filter(id => id && !id.includes(':')))
  const rows = new Map<string, ShelfRecord | null>()
  for (const row of shelf) {
    if (!allowed.has(row.id)) continue
    rows.set(row.id, rows.has(row.id) || removed(row) ? null : row)
  }
  return [...allowed].flatMap(id => rows.get(id) ?? [])
}

export const recordKey = (id: string) => `record:${id}` as const
export const versionName = (row: ShelfRecord) => [row.title, mediaLabels[row.kind], row.edition, row.author, row.year].filter(Boolean).join(' · ')

function planState(plans: PersonalPlan[] = []) {
  return {
    scheduled: plans.some(p => !p.deletedAt),
    revision: JSON.stringify(plans.map(p => [p.id, p.updatedAt, p.deletedAt ?? 0]).sort()),
  }
}

type PlanState = ReturnType<typeof planState>
function plansByTarget(plans: PersonalPlan[]) {
  const targets = new Map<string, Record<string, PlanState>>()
  const groups = new Map<string, PersonalPlan[]>()
  for (const p of plans) {
    if (!validDate(p.day)) continue
    const key = p.target + '/' + p.day
    const group = groups.get(key)
    if (group) group.push(p)
    else groups.set(key, [p])
  }
  for (const group of groups.values()) {
    const { target, day } = group[0]
    const days = targets.get(target) ?? {}
    days[day] = planState(group)
    targets.set(target, days)
  }
  return targets
}

// 只投影回答与计划复核所需字段。不复制私人入口、第三方 ID、个人说明或隐含的范围外邻居。
function entry(row: ShelfRecord, state: RecordState | undefined, plans: Record<string, PlanState> = {}) {
  const reading = row.kind === 'novel' || row.kind === 'manga'
  const intent = state?.intent ?? 'none'
  return {
    id: row.id, key: recordKey(row.id), name: versionName(row), title: row.title, kind: row.kind,
    position: positionLabel(row.position), started: hasProgress(row.position), done: row.position.done,
    progressAt: row.progressAt, reading, intent, label: intentText(intent, reading), plans,
    days: Object.keys(plans).filter(day => plans[day].scheduled).sort(),
    revision: JSON.stringify([row.updatedAt, row.restoredAt, row.progressAt, row.kind, row.title, row.year, row.author,
      row.edition, row.region, row.position, state?.updatedAt, intent]),
  }
}
export type RecordFact = ReturnType<typeof entry>
export interface AssistantFacts { items: RecordFact[]; network: Network }

export function projectFacts(rows: ShelfRecord[], states: (RecordState | undefined)[], plans: PersonalPlan[], decisions: Edge[]): AssistantFacts {
  const byId = new Map(states.flatMap(state => state ? [[state.id, state] as const] : []))
  const byTarget = plansByTarget(plans)
  const items = scopeRecords(rows.map(r => r.id), rows).map(row => entry(row, byId.get(row.id), byTarget.get(recordKey(row.id))))
  const nodes = items.map((item): WorkNode => ({
    id: item.key, title: item.name, category: categoryOf(item.kind), level: 'record', collected: true,
    started: item.started, done: item.done, position: item.position, media: mediaLabels[item.kind], year: '', edition: '',
  }))
  // 不给引擎公开 ID；不能借未选版本、番剧或未揭示的缓存节点补路径。
  const personal = decisions.filter(e => e.source === 'user')
  const graph = buildNetwork(nodes, personal)
  const edges = graph.edges.filter(e => e.source === 'user' && e.status === 'confirmed')
    .map(({ scope, ...e }) => ({ ...e, evidence: '本人确认' }))
  return { items, network: { nodes, edges } }
}

export async function readFacts(rows: ShelfRecord[]): Promise<AssistantFacts> {
  const scope = scopeRecords(rows.map(r => r.id), rows)
  if (!scope.length) return { items: [], network: { nodes: [], edges: [] } }
  const ids = scope.map(row => row.id)
  const keys = new Set<string>(ids.map(recordKey))
  return db.transaction('r', db.recordStates, db.personalPlans, db.relations, async () => {
    const [states, plans, edges] = await Promise.all([
      db.recordStates.bulkGet(ids), db.personalPlans.where('target').anyOf([...keys]).toArray(),
      db.relations.where('from').anyOf([...keys]).filter(e => keys.has(e.to)).toArray(),
    ])
    return projectFacts(scope, states, plans, edges)
  })
}

export interface PlanPreview {
  day: string
  targets: { id: string; name: string; revision: string; scheduled: boolean; planRevision: string }[]
}
export function previewPlan(items: RecordFact[], day: string): PlanPreview {
  if (!validDate(day)) throw new Error('请核对计划日期。')
  if (!items.length || new Set(items.map(r => r.id)).size !== items.length) throw new Error('请先选择要安排的版本。')
  return { day, targets: items.map(({ id, name, revision, plans }) => {
    const state = plans[day] ?? planState()
    return { id, name, revision, scheduled: state.scheduled, planRevision: state.revision }
  }) }
}

// 外层事务负责整组选区的复核和回滚；实际写入、同日去重及墓碑恢复仍只由 setPlan 负责。
export async function confirmPlan(preview: PlanPreview, selected: string[]) {
  const { day, targets } = preview
  const ids = targets.map(t => t.id)
  const allowed = new Set(selected)
  if (!validDate(day) || !ids.length || ids.length !== new Set(ids).size || ids.some(id => !allowed.has(id))) {
    throw new Error('选择或日期已变化，请重新预览。')
  }
  return db.transaction('rw', [db.mediaShelf, db.recordStates, db.personalPlans, db.works, db.seasons], async () => {
    const [rows, states, plans] = await Promise.all([
      db.mediaShelf.bulkGet(ids), db.recordStates.bulkGet(ids),
      db.personalPlans.where('target').anyOf(ids.map(recordKey)).filter(p => p.day === day).toArray(),
    ])
    const byTarget = plansByTarget(plans)
    const pending: ReturnType<typeof recordKey>[] = []
    for (const [i, target] of targets.entries()) {
      const row = rows[i]
      const key = recordKey(target.id)
      const state = byTarget.get(key)?.[day] ?? planState()
      const alreadyAdded = !target.scheduled && state.scheduled
      if (!row || removed(row) || entry(row, states[i]).revision !== target.revision ||
        (!alreadyAdded && state.revision !== target.planRevision)) throw new Error('版本、位置、意愿或计划已变化，请重新核对后预览。')
      if (!state.scheduled) pending.push(key)
    }
    for (const target of pending) await setPlan(target, day)
    return pending.length
  })
}
