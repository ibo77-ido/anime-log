import { activeRows, insightTitle } from '@/lib/assistantReferences'
import { bangumiOwners } from '@/lib/watchPlanner'
import { primarySourceKey } from '@/lib/source'
import { searchScope, type SearchScope } from '@/lib/searchScope'
import { isStandaloneItem } from '@/lib/standalone'
import { beijingDate } from '@/lib/updateCalendar'
import { freshRelations, type RelatedCard, type RelatedCatalog, type Relation } from './assistantRelatedCatalog'
import type { SeasonRow } from '@/types'

export type RelatedKind = '正传' | '分篇' | '番外' | '总集篇' | '独立作品' | '其他关联' | '待核实'
export interface RelatedEntry {
  key: string
  title: string
  row?: SeasonRow
  bgm?: number
  kind: RelatedKind
  date?: string
  status: string
  evidence: string[]
  scope: SearchScope
  // 「无对应 ID」只针对传入范围，可能是跨源重复；分篇不能匹配成整季。
  match: '已收录' | '范围内未匹配' | '待核实'
  searchTitle?: string
}
export interface OrderStep { from: RelatedEntry; to: RelatedEntry; reason: string }
export interface SeriesReport {
  id: string
  title: string
  entries: RelatedEntry[]
  anchors: { id: number; title: string }[]
  steps: OrderStep[]
  gaps: RelatedEntry[]
  warnings: string[]
}

const numberFromKey = (key: string) => /^bgm:[1-9]\d*$/.test(key) && Number.isSafeInteger(Number(key.slice(4))) ? Number(key.slice(4)) : null
const localTitle = (row: SeasonRow) => row.season.sourceTitle || row.season.entryTitle || insightTitle(row)
const normalize = (value: string) => value.normalize('NFKC').replace(/\s/g, '').toLowerCase()
const partNo = (part: string) => /^(前半|前篇)$/.test(part) ? 1 : /^(后半|后篇)$/.test(part) ? 2 : Number(part.match(/\d+$/)?.[0]) || null

function classify(title: string, platform: string, row?: SeasonRow, relation?: Relation): RelatedKind {
  if (relation === '总集篇' || /[总總]集[篇編编]|[总總]集版|新[编編][集輯]版|回顾篇|回顧篇/.test(title)) return '总集篇'
  if (relation === '番外篇' || /番外|外[传傳]|特[别別]篇|特典/.test(title)) return '番外'
  if (relation === '其他关联') return '其他关联'
  const type = row?.season.mediaType ?? row?.work.type
  if (isStandaloneItem({ title, type, sourceTypeLabel: platform }) || /剧场版|劇場版|电影|movie/i.test(platform)) return '独立作品'
  if (row?.season.kind === 'extra') return '番外'
  if (searchScope(title).part) return '分篇'
  return row || relation ? '正传' : '待核实'
}

function timing(entry: RelatedEntry, card: RelatedCard | undefined, now: number, catalog: RelatedCatalog) {
  const season = entry.row?.season
  const fresh = card && card.fetchedAt <= now && card.expiresAt > now
  if (card) entry.evidence.push(`Bangumi #${card.id} 目录 · ${beijingDate(card.fetchedAt)}${fresh ? '' : '（已过期）'}`)
  const year = season?.sourceYear?.match(/^(\d{4})(?:\D|$)/)?.[1]
  if (fresh && card.date && year && !card.date.startsWith(year)) {
    entry.evidence.push('目录与本机来源年份不一致，日期待核实')
  } else entry.date = (fresh && card.date) || year || undefined
  const stop = season && catalog.interrupted.get(season.id)
  if (stop) entry.status = stop
  else if (entry.date && entry.date.length === 10 && entry.date > beijingDate(now)) {
    entry.status = (fresh && card.aired) || (season?.airedEps ?? 0) > 0 ? '播出证据冲突' : '已公布排期'
  } else if (fresh && card.aired) entry.status = '已开播'
  else if (season && (season.airedEps ?? 0) > 0) entry.status = '本机有已播记录'
  else if (fresh) entry.status = '目录已列出 · 开播待核实'
}

// 只给可证实的相邻关系。分支不强行串成单线；有环时不输出互相矛盾的顺序。
function orderOf(entries: RelatedEntry[], explicit: OrderStep[], warnings: Set<string>, workId: string) {
  const steps = new Map<string, OrderStep>()
  function add(from: RelatedEntry, to: RelatedEntry, reason: string) {
    const key = JSON.stringify([from.key, to.key])
    if (from !== to && !steps.has(key)) steps.set(key, { from, to, reason })
  }
  for (const { from, to, reason } of explicit) {
    if (from.kind !== '正传' && from.kind !== '分篇') continue
    if (to.kind === '正传' || to.kind === '分篇' || (to.kind === '番外' && reason.includes('主线故事'))) add(from, to, reason)
  }
  const numbered = new Map<number, RelatedEntry[]>()
  for (const entry of entries) {
    if (entry.row?.work.id !== workId || !entry.scope.season || !['正传', '分篇'].includes(entry.kind)) continue
    const group = numbered.get(entry.scope.season) ?? []
    group.push(entry)
    numbered.set(entry.scope.season, group)
  }
  for (const [no, group] of numbered) {
    const next = numbered.get(no + 1)
    if (group.length === 1 && group[0].kind === '正传' && next?.length === 1 && next[0].kind === '正传') {
      add(group[0], next[0], `同一作品的第 ${no}、${no + 1} 季编号`)
    }
    if (group.length > 1 && group.every(e => e.kind === '分篇' && e.scope.part)) {
      const parts = group.map(e => ({ entry: e, n: partNo(e.scope.part!), type: e.scope.part!.replace(/^前|^后|\d+$/g, '') }))
      if (parts.every(p => p.n && p.type === parts[0].type) && new Set(parts.map(p => p.n)).size === parts.length) {
        parts.sort((a, b) => a.n! - b.n!)
        parts.slice(1).forEach((p, i) => { if (p.n === parts[i].n! + 1) add(parts[i].entry, p.entry, '同季明确分篇编号') })
        continue
      }
    }
    if (group.length > 1) warnings.add(`第 ${no} 季有多个版本或分篇，不能互相替代。`)
  }
  const incoming = new Map(entries.map(e => [e.key, 0]))
  const outgoing = new Map<string, OrderStep[]>()
  for (const step of steps.values()) {
    incoming.set(step.to.key, incoming.get(step.to.key)! + 1)
    const list = outgoing.get(step.from.key) ?? []
    list.push(step)
    outgoing.set(step.from.key, list)
  }
  const queue = entries.filter(e => !incoming.get(e.key))
  const sorted: OrderStep[] = []
  for (const entry of queue) for (const step of outgoing.get(entry.key) ?? []) {
    sorted.push(step)
    const left = incoming.get(step.to.key)! - 1
    incoming.set(step.to.key, left)
    if (!left) queue.push(step.to)
  }
  if (sorted.length !== steps.size) {
    warnings.add('前置关系互相冲突，暂不建议观看顺序。')
    return []
  }
  return sorted
}

/** 只读取调用方交给本轮的有效记录，不为查漏擅自扩展到整库。 */
export function relatedSeries(input: SeasonRow[], request: string, catalog: RelatedCatalog, now = Date.now()) {
  const rows = [...activeRows(input).values()]
  const owners = bangumiOwners(rows)
  const bySeason = new Map<string, number[]>()
  const partial = new Set<number>()
  const ambiguous = new Set<string>()
  const groups = new Map<string, SeasonRow[]>()
  const q = normalize(request)
  const quoted = [...q.matchAll(/《([^》]+)》|「([^」]+)」|“([^”]+)”/g)].map(m => m[1] || m[2] || m[3])
  const names = new Map<string, number>()
  for (const row of rows) {
    const { season: s, work: w } = row
    const group = groups.get(w.id) ?? []
    group.push(row)
    groups.set(w.id, group)
    for (const title of [w.title, w.titleOriginal, ...w.aliases ?? [], s.sourceTitle, s.sourceSeriesTitle, s.entryTitle, ...s.sourceAliases ?? [], ...s.sourceLinks?.map(l => l.title) ?? []]) {
      if (!title) continue
      const name = normalize(title)
      if (quoted.length ? quoted.includes(name) : name.length >= 2 && q.includes(name)) names.set(w.id, Math.max(names.get(w.id) ?? 0, name.length))
    }
    for (const link of s.sourceLinks ?? []) {
      const id = numberFromKey(link.key)
      if (id && (link.start !== undefined || link.end !== undefined)) partial.add(id)
    }
    const primary = primarySourceKey(s)
    for (const key of [primary, ...s.sourceLinks?.map(l => l.key) ?? []]) {
      if (key && owners.get(key) === null) ambiguous.add(s.id)
    }
  }
  for (const [key, owner] of owners) {
    const id = numberFromKey(key)
    if (!id || !owner || partial.has(id)) continue
    const ids = bySeason.get(owner.season.id) ?? []
    ids.push(id)
    bySeason.set(owner.season.id, ids)
  }
  // 同名只作为待核对线索，绝不建立关系、互认身份或生成前置建议。
  const byBase = new Map<string, RelatedCard[]>()
  for (const card of catalog.cards.values()) {
    const scope = searchScope(card.title)
    if (!scope.season || scope.base.length < 2) continue
    const list = byBase.get(scope.base) ?? []
    list.push(card)
    byBase.set(scope.base, list)
  }
  const watchedFirst = /(?:第[一1]季|首季).{0,5}(?:看过|看完|已看)|(?:看过|看完|已看).{0,5}(?:第[一1]季|首季)/.test(q)
  const longest = Math.max(0, ...names.values())
  const reports: SeriesReport[] = []
  for (const [id, group] of groups) {
    if ((quoted.length || names.size) && (!names.has(id) || (!quoted.length && names.get(id) !== longest))) continue
    if (watchedFirst && !group.some(r => {
      const s = r.season
      const title = localTitle(r)
      const { season, part } = searchScope(title)
      const no = season ?? searchScope(s.label).season
      return no === 1 && !part && classify(title, s.sourceTypeLabel ?? '', r) === '正传' &&
        (/看完/.test(q) ? s.status === 'done' : s.watchedEps > 0 || s.status === 'done')
    })) continue
    reports.push(buildReport(group, catalog, now, owners, bySeason, partial, ambiguous, byBase))
  }
  return reports.sort((a, b) => b.gaps.length - a.gaps.length || a.title.localeCompare(b.title, 'zh-CN'))
}

function buildReport(group: SeasonRow[], catalog: RelatedCatalog, now: number,
  owners: ReturnType<typeof bangumiOwners>, bySeason: Map<string, number[]>, partial: Set<number>, ambiguous: Set<string>,
  byBase: Map<string, RelatedCard[]>) {
  const entries: RelatedEntry[] = []
  const warnings = new Set<string>()
  const anchors: SeriesReport['anchors'] = []
  const explicit: OrderStep[] = []
  const byId = new Map<number, RelatedEntry>()
  const byRow = new Map<string, RelatedEntry>()
  const addRow = (row: SeasonRow) => {
    const s = row.season
    const known = byRow.get(s.id)
    if (known) return known
    const ids = bySeason.get(s.id) ?? []
    const key = primarySourceKey(s)
    const title = localTitle(row)
    const scope = searchScope(title)
    const label = searchScope(s.label)
    const conflict = ambiguous.has(s.id) || !!(scope.season && label.season && scope.season !== label.season)
    const entry: RelatedEntry = { key: `local:${s.id}`, row, title, scope: { ...scope, season: scope.season ?? label.season, part: scope.part ?? label.part },
      kind: classify(title, s.sourceTypeLabel ?? '', row), status: '开播暂未确认', match: '已收录',
      bgm: ids[0], evidence: [key ? `番库 · ${key}` : '本机分组'] }
    if (entry.kind === '正传' && entry.scope.part) entry.kind = '分篇'
    if (conflict) {
      entry.kind = '待核实'
      warnings.add('存在重复来源或季号不一致的记录，不能据此确认顺序。')
    }
    if (s.sourceLinks?.some(link => link.start !== undefined || link.end !== undefined)) {
      entry.evidence.push('有关联分段，不视为另一整季')
    }
    for (const id of ids) {
      byId.set(id, entry)
      if (key !== `bgm:${id}`) entry.evidence.push(`已关联 Bangumi #${id}`)
    }
    timing(entry, catalog.cards.get(ids[0]), now, catalog)
    entries.push(entry)
    byRow.set(s.id, entry)
    return entry
  }
  for (const row of group) {
    const entry = addRow(row)
    for (const id of bySeason.get(row.season.id) ?? []) anchors.push({ id, title: entry.title })
  }
  const freshCandidates = new Set<number>()
  const contradictory = new Set<number>()
  const related = (id: number, title: string, relation?: Relation): RelatedEntry => {
    const known = byId.get(id)
    if (known) return known
    const owner = owners.get(`bgm:${id}`)
    const uncertain = owner === null || partial.has(id)
    if (owner && !uncertain) return addRow(owner)
    const card = catalog.cards.get(id)
    const publicName = title || card?.title || ''
    const entry: RelatedEntry = { key: `bgm:${id}`, bgm: id, title: publicName || `Bangumi #${id}`, scope: searchScope(publicName),
      status: '开播暂未确认', kind: classify(publicName, card?.platform ?? '', undefined, relation),
      match: uncertain || !relation ? '待核实' : '范围内未匹配', evidence: [`Bangumi #${id}`] }
    if (uncertain) entry.evidence.push(partial.has(id) ? '仅有分段关联，需核对覆盖范围' : '多个季度共用此来源，身份待核对')
    timing(entry, card, now, catalog)
    entries.push(entry)
    byId.set(id, entry)
    return entry
  }
  for (const anchor of anchors) {
    const page = catalog.pages.get(anchor.id)
    if (!page || page.id !== anchor.id) continue
    const fresh = freshRelations(page, now)
    if (!fresh) warnings.add(`Bangumi #${anchor.id} 关系缓存已过期，需重新确认。`)
    if (page.incomplete) warnings.add(`Bangumi #${anchor.id} 关系资料不完整。`)
    const base = byId.get(anchor.id)!
    const relations = new Map<number, Set<Relation>>()
    for (const link of page.links) {
      const kinds = relations.get(link.id) ?? new Set<Relation>()
      kinds.add(link.relation)
      relations.set(link.id, kinds)
    }
    for (const link of page.links) {
      const item = related(link.id, link.title, fresh ? link.relation : undefined)
      if (item === base) continue
      item.evidence.push(`#${anchor.id} → ${link.relation} · ${beijingDate(page.fetchedAt)}${fresh ? '' : '（已过期）'}`)
      if (!fresh) continue
      if (relations.get(link.id)!.size > 1 || contradictory.has(link.id)) {
        contradictory.add(link.id)
        warnings.add(`Bangumi #${link.id} 的直接关系不一致，需核实版本。`)
        item.kind = '待核实'
        if (!item.row) item.match = '待核实'
        item.searchTitle = undefined
        continue
      }
      if (!item.row && item.match !== '待核实' && link.title) item.searchTitle = link.title
      if (link.relation === '番外篇' || link.relation === '总集篇') item.kind = link.relation === '总集篇' ? '总集篇' : '番外'
      if (link.relation === '主线故事') {
        if (base.kind === '正传') base.kind = '番外'
        explicit.push({ from: item, to: base, reason: '目录标为主线故事，可先看主线' })
      }
      if (link.relation === '前传' || link.relation === '续集') {
        const sequel = link.relation === '续集'
        explicit.push({ from: sequel ? base : item, to: sequel ? item : base, reason: `Bangumi #${anchor.id} 标注「${link.relation}」` })
        if (sequel && item.match === '范围内未匹配') freshCandidates.add(link.id)
      }
    }
  }
  const steps = orderOf(entries, explicit, warnings, group[0].work.id)
  for (const row of group) {
    const s = row.season
    const source = s.sourceTitle || s.entryTitle || row.work.title
    const scope = searchScope(source)
    if (scope.base.length < 2 || byRow.get(s.id)?.kind !== '正传') continue
    for (const card of byBase.get(scope.base) ?? []) {
      if (byId.has(card.id) || searchScope(card.title).season !== (scope.season ?? searchScope(s.label).season ?? 1) + 1) continue
      const entry = related(card.id, card.title)
      entry.evidence.push('仅片名与季号相近，关系暂未确认')
    }
  }
  const gaps = entries.filter(e => e.bgm && freshCandidates.has(e.bgm) && steps.some(step => step.to === e))
  entries.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.title.localeCompare(b.title, 'zh-CN'))
  return { id: group[0].work.id, title: group[0].work.title, entries, anchors, steps, gaps, warnings: [...warnings] }
}
