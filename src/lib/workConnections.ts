import { db, uid } from '@/db'
import { TYPE_LABEL, type Season, type SeasonRow } from '@/types'
import { checkedJournal } from '../../shared/journal.mjs'
import { hasProgress } from './mediaResume'
import { mediaLabels, positionLabel, removed, type ShelfRecord } from './mediaShelf'
import { categoryOf, type Edge, type LocalKey, type Network, type RecordEvent, type WorkNode } from './r7'
import { primarySourceKey } from './source'

/** 只用整季身份。一个季出现多个公开身份时保留在原来源编辑器中人工核查。 */
export function subjectFor(season: Season) {
  const keys = [primarySourceKey(season), ...(season.sourceLinks ?? []).filter(s => s.start == null && s.end == null).map(s => s.key)]
    .filter((k): k is string => !!k && /^bgm:[1-9]\d*$/.test(k))
  const id = Number(keys[0]?.slice(4))
  return new Set(keys).size === 1 && Number.isSafeInteger(id) ? id : undefined
}

export function activeEvents(events: RecordEvent[]) {
  const undone = new Map(events.filter(e => e.undoOf && !e.deletedAt).map(e => [e.undoOf, e.recordId]))
  return events.filter(e => !e.deletedAt && !e.undoOf && undone.get(e.id) !== e.recordId)
}

const yearOf = (s?: string | null) => s?.match(/^(?:19|20)\d\d/)?.[0] ?? ''
export function projectNetwork(rows: SeasonRow[], records: ShelfRecord[], decisions: Edge[], events: RecordEvent[]): Network {
  const nodes: WorkNode[] = [], edges: Edge[] = []
  const groups = new Set<string>()
  for (const { season, work, multi } of rows) {
    if (work.deletedAt) continue
    const id = `season:${season.id}` as const
    const edition = season.entryTitle || season.label
    const name = season.sourceTitle || work.title
    const cover = season.coverUrl || work.coverUrl || undefined
    const started = season.watchedEps > 0 || !!season.resume || season.status === 'done'
    nodes.push({ id, level: 'season', title: name, edition: edition === name ? '' : edition, cover,
      year: yearOf(season.sourceYear) || (!multi ? yearOf(work.yearSeason) : ''), media: '动画 · ' + TYPE_LABEL[season.mediaType ?? work.type],
      category: 'anime', collected: true, bgmId: subjectFor(season), started, done: season.status === 'done',
      position: season.status === 'done' ? '看完' : `已看 ${season.watchedEps}${season.totalEps ? ' / ' + season.totalEps : ''} 集`,
      touchedAt: season.lastWatchedAt ?? undefined })
    if (!multi) continue
    const parent = `work:${work.id}` as const
    if (!groups.has(work.id)) {
      groups.add(work.id)
      nodes.push({ id: parent, level: 'work', title: work.title, edition: '系列', category: 'anime', media: '动画系列',
        year: '', collected: true, cover: work.coverUrl ?? undefined, started: false, done: false, position: '系列索引' })
    }
    edges.push({ id: 'group:' + season.id, from: id, to: parent, kind: 'part', status: 'confirmed', source: 'library',
      evidence: '本机作品分组，仅说明归属，不推断观看顺序。', updatedAt: season.updatedAt })
  }
  const recent = new Map<string, number>()
  for (const e of activeEvents(events)) recent.set(e.recordId, Math.max(e.occurredAt, recent.get(e.recordId) ?? 0))
  for (const row of records) {
    if (removed(row)) continue
    const bgm = Number(/^bgm:subject:([1-9]\d*)$/.exec(row.sourceRef)?.[1])
    nodes.push({ id: `record:${row.id}`, title: row.title, edition: [row.edition, row.author].filter(Boolean).join(' · '),
      year: yearOf(row.year), level: 'record', media: mediaLabels[row.kind], category: categoryOf(row.kind),
      bgmId: Number.isSafeInteger(bgm) ? bgm : undefined, collected: true, started: hasProgress(row.position) || row.position.done,
      done: row.position.done, position: positionLabel(row.position), touchedAt: recent.get(row.id) })
  }
  const visible = new Set(nodes.map(n => n.id))
  return { nodes, edges: edges.concat(decisions.filter(e => !e.deletedAt && visible.has(e.from) && visible.has(e.to))) }
}

async function present(key: string) {
  const id = key.slice(key.indexOf(':') + 1)
  if (key.startsWith('record:')) {
    const record = await db.mediaShelf.get(id)
    return !!record && !removed(record)
  }
  const workId = key.startsWith('work:') ? id : (await db.seasons.get(id))?.workId
  const work = workId ? await db.works.get(workId) : undefined
  return !!work && !work.deletedAt
}

export function saveRelation(input: Edge, before?: Edge) {
  return db.transaction('rw', db.relations, db.works, db.seasons, db.mediaShelf, async () => {
    const edge = { ...input }
    if (edge.kind === 'personal' && edge.from > edge.to) [edge.from, edge.to] = [edge.to, edge.from]
    if (edge.kind === 'part' && (edge.from.startsWith('work:') || edge.to.startsWith('season:')) ||
        edge.kind === 'edition' && edge.from.startsWith('work:')) throw new Error('请核对版本与所属作品的层级')
    checkedJournal({ relations: [edge], recordEvents: [], recordStates: [], personalPlans: [] })
    if (!await present(edge.from) || !await present(edge.to)) throw new Error('关联对象已移除，请先恢复')
    const old = await db.relations.get(edge.id)
    if (old?.updatedAt !== before?.updatedAt) throw new Error('关联已在别处改变，请重新核对')
    if (!edge.deletedAt) {
      const others = await db.relations.where('from').equals(edge.from).toArray()
      if (others.some(e => !e.deletedAt && e.id !== edge.id && e.to === edge.to && e.kind === edge.kind && e.status === edge.status)) {
        throw new Error('这条关系已经存在')
      }
    }
    if (old && edge.updatedAt <= old.updatedAt) throw new Error('关联版本已过期，请重新核对')
    if (edge.deletedAt) edge.deletedAt = edge.updatedAt
    await db.relations.put(edge)
  })
}

export function setPlan(target: LocalKey, day: string, remove = false) {
  return db.transaction('rw', db.personalPlans, db.works, db.seasons, db.mediaShelf, async () => {
    if (!await present(target)) throw new Error('目标已移除，请先恢复')
    const group = (await db.personalPlans.where('target').equals(target).toArray()).filter(p => p.day === day)
    const active = group.filter(p => !p.deletedAt)
    if (remove ? !active.length : active.length) return
    // 不同离线设备可能在同一天分别安排了同一目标。取消时一起标记，不留幽灵计划。
    const ids = remove ? active.map(p => p.id) : [group[0]?.id ?? uid('plan_')]
    const updatedAt = group.reduce((at, p) => Math.max(at, p.updatedAt + 1), Date.now())
    const plans = ids.map(id => ({ id, target, day, updatedAt, ...(remove && { deletedAt: updatedAt }) }))
    checkedJournal({ relations: [], recordEvents: [], recordStates: [], personalPlans: plans })
    await db.personalPlans.bulkPut(plans)
  })
}
