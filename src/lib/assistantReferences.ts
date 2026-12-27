import type { SeasonRow } from '@/types'
import { displayLabel } from '@/lib/series'
import { hashString } from '@/lib/text'

export const INSIGHT_PAGE_SIZE = 5
export const numeral = '[0-9零〇一二两三四五六七八九十百千万]+'

export function countOf(text: string): number {
  if (/^\d+$/.test(text)) return Number(text)
  let total = 0, part = 0, digit = 0
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 }
  for (const ch of text.replace(/两/g, '二').replace(/〇/g, '零')) {
    if (ch === '万') { total += (part + digit || 1) * 10000; part = digit = 0 }
    else if (units[ch]) { part += (digit || 1) * units[ch]; digit = 0 }
    else digit = digit * 10 + '零一二三四五六七八九'.indexOf(ch)
  }
  return total + part + digit
}

export function insightTitle({ work, season }: SeasonRow) {
  const label = displayLabel(season)
  return label && label !== work.title ? `${work.title} · ${label}` : work.title
}

export function activeRows(rows: SeasonRow[]) {
  const index = new Map<string, SeasonRow>()
  for (const row of rows) {
    const { work, season } = row
    if (work.deletedAt != null || !season.id || season.workId !== work.id || index.has(season.id)) continue
    index.set(season.id, row)
  }
  return index
}

// 仅用于本机变化检测，不用列表下标、当前排序或完整记录恢复身份。
export function fingerprint(value: unknown) {
  const text = JSON.stringify(value)
  return `${text.length}:${hashString(text)}:${hashString('ref:' + text)}`
}

export function scopeStamp(index: ReadonlyMap<string, SeasonRow>) {
  const stamps: string[] = []
  for (const { season: s, work: w } of index.values()) {
    stamps.push(fingerprint([s.id, s.workId, s.updatedAt, s.progressAt, s.restoredAt, s.resumeAt, s.resume?.episode,
      s.resume?.seconds, s.label, s.order, s.kind, s.entryTitle, s.status, s.watchedEps, s.lastWatchedAt, s.totalEps,
      s.airedEps, s.mediaType, s.source, s.sourceId, s.biliSeasonId, s.sourceYear, s.pageUrl, s.sourceTypeLabel,
      s.sourceLinks?.map(link => [link.key, link.start, link.end]), s.sourceTitle, s.sourceSeriesTitle, s.sourceAliases,
      w.id, w.updatedAt, w.restoredAt, w.createdAt, w.title, w.titleOriginal, w.aliases, w.type, w.origin, w.yearSeason]))
  }
  return fingerprint(stamps.sort())
}

export interface ResultRef {
  version: 1
  at: number
  scope: string
  order: string
  evidence: string
  from: string
}

interface ListRef {
  ids: string[]
  selectedIds: string[]
  page: number
  ref: ResultRef
}

export function validList(result: ListRef, index: ReadonlyMap<string, SeasonRow>) {
  const { ids, selectedIds, ref, page } = result
  if (ref?.version !== 1 || !Array.isArray(ids) || !Array.isArray(selectedIds) ||
    !Number.isSafeInteger(page) || page < 0 || page >= Math.max(1, Math.ceil(ids.length / INSIGHT_PAGE_SIZE)) ||
    ref.order !== fingerprint(ids) || ref.scope !== scopeStamp(index)) return false
  const inList = new Set(ids)
  return inList.size === ids.length && ids.every(id => index.has(id)) && selectedIds.every(id => inList.has(id)) &&
    new Set(selectedIds).size === selectedIds.length
}

export function pageRange({ ids, page }: Pick<ListRef, 'ids' | 'page'>) {
  const start = page * INSIGHT_PAGE_SIZE
  return { start, end: Math.min(ids.length, start + INSIGHT_PAGE_SIZE) }
}

export function pageFor(text: string, current: number, length: number) {
  if (/^(?:再看|显示|加载|查看)?更多$|下(?:一)?页|再来一页/.test(text)) return current + 1
  if (/上(?:一)?页/.test(text)) return current - 1
  if (/末页|最后一页|尾页/.test(text)) return Math.ceil(length / INSIGHT_PAGE_SIZE) - 1
  if (/首页|第一页/.test(text)) return 0
  const explicit = text.match(new RegExp(`第(${numeral})页`))
  return explicit ? countOf(explicit[1]) - 1 : undefined
}

const unit = '(?:个|部|项|条|张|号|名)?'
const ordinal = `(?:第|编号|#)(${numeral})(?!${numeral}|[季集年月日页分天])${unit}`
const first = `前(${numeral})(?!${numeral}|[年天周月集季分])${unit}`
const position = new RegExp(`${ordinal}|末尾|最后一[个部项条名张]|倒数|本页|这页`)
const refer = new RegExp(`${first}|全选|清空选择|已选|选中|剩下|其余|其他的|这[些几部个季]|那[些几部个季]|刚才|上次|上面|它|^(?:全部|都|第${numeral})`)
export function hasResultPosition(text: string) { return position.test(text) }
export function hasReference(text: string) { return hasResultPosition(text) || refer.test(text) }

export type Selection = { ids: string[]; error?: never } | { ids?: never; error: string }

/** 编号永远指向原结果；替换和补集只更新选择集，不做 splice、不重新编号。 */
export function referenceSelection(text: string, result: ListRef, ranking = false): Selection | undefined {
  const { ids, selectedIds } = result
  const checked = new Set(selectedIds)
  const invalid = { error: `编号不在这次结果中（共 ${ids.length} 季），请重新选择。` }
  const swap = text.match(new RegExp(`${ordinal}(?:替?换(?:成|为|到)?|改成|改为)${ordinal}`))
  if (swap) {
    const initial = text.match(new RegExp(first))
    if (initial) {
      const size = countOf(initial[1])
      if (size < 1 || size > ids.length) return invalid
      checked.clear()
      for (const id of ids.slice(0, size)) checked.add(id)
    }
    const [from, to] = swap.slice(1).map(value => ids[countOf(value) - 1])
    if (!from || !to) return invalid
    if (!checked.has(from) || checked.has(to)) return { error: '请用已选的编号替换为一个未选的编号。' }
    checked.delete(from)
    checked.add(to)
    return { ids: ids.filter(id => checked.has(id)) }
  }
  if (/换成第|替换为第/.test(text)) return { error: '要把哪个编号换成哪个编号？' }
  if (/清空选择|取消全选|全部取消/.test(text)) return { ids: [] }
  if (/这页|本页/.test(text) && /第|编号|#/.test(text)) return { error: '编号按整个结果计算。请直接说原编号，或选择本页全部。' }
  if (/这页|本页/.test(text)) {
    const { start, end } = pageRange(result)
    return { ids: ids.slice(start, end) }
  }
  const nums = new Set<number>()
  const span = text.match(new RegExp(`${ordinal}(?:到|至|[-~—])第?(${numeral})${unit}`))
  if (span) {
    const [a, b] = span.slice(1).map(countOf)
    if (a < 1 || b > ids.length || b < a) return invalid
    for (let i = a; i <= b; i++) nums.add(i)
  }
  const head = ranking ? null : text.match(new RegExp(first))
  if (head) {
    const n = countOf(head[1])
    if (n < 1 || n > ids.length) return invalid
    for (let i = 1; i <= n; i++) nums.add(i)
  }
  if (/末尾|最后一[个部项条名张]/.test(text)) nums.add(ids.length)
  const tail = text.match(new RegExp(`倒数第?(${numeral})`))
  if (tail) nums.add(ids.length - countOf(tail[1]) + 1)
  const expanded = text.replace(/倒数第/g, '倒数').replace(new RegExp(`([、和与及,])(${numeral})(?!${numeral}|[季集年月日页分天])${unit}`, 'g'), '$1第$2')
  for (const match of expanded.matchAll(new RegExp(ordinal, 'g'))) nums.add(countOf(match[1]))
  if (nums.size) {
    if ([...nums].some(n => !ids[n - 1])) return invalid
    const exclude = /除(?:了|去)?第|排除|去掉|不要第|不选第|取消第|除了?前|剔除|移除第/.test(text)
    const fromSelection = /已选|选中|取消第|去掉第|移除第/.test(text) && !/全部|所有/.test(text)
    return { ids: ids.filter((id, i) => exclude ? (!fromSelection || checked.has(id)) && !nums.has(i + 1)
      : nums.has(i + 1) || (/再选|加选|追加|也选/.test(text) && checked.has(id))) }
  }
  if (/剩下|其余|其他的/.test(text)) {
    if (!checked.size) return { error: '还没有已选项，请先说明要排除哪些编号。' }
    return { ids: ids.filter(id => !checked.has(id)) }
  }
  if (/已选|选中|刚选/.test(text)) return { ids: ids.filter(id => checked.has(id)) }
  if (/这部|这个(?!月)|这一季|那部|它(?!们)/.test(text)) {
    if (checked.size === 1) return { ids: [...checked] }
    return ids.length === 1 ? { ids: [...ids] } : { error: '你指的是哪一季？请告诉我结果编号。' }
  }
  if (/全部|所有|全选|全都/.test(text)) {
    if (checked.size && checked.size !== ids.length && !/命中|结果|全选/.test(text)) {
      return { error: `是全部 ${ids.length} 个结果，还是已选的 ${checked.size} 季？` }
    }
    return { ids: [...ids] }
  }
  if (/这[些几]|那[些几]|刚才那|它们|上面/.test(text)) return { ids: checked.size ? [...checked] : [...ids] }
  return undefined
}
