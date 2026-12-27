import { matchImportDraft } from '@/lib/importMatch'
import { isOwned, libraryIndex, readLibrary, searchableNames } from '@/lib/libraryIdentity'
import { assistantImportConflict, mergeImportField } from '@/lib/assistantImport'
import { sourceItemKey } from '@/lib/source'
import { parseRecordRequest } from '@/lib/assistantTaskPlannerParse'
import { dateKeyOf, parseWatchDate, todayText } from '@/lib/watchdate'
import type { ImportPayload, ImportRow } from '@/lib/importer'
import type { SeasonRow } from '@/types'
import { literalTitle } from '../../shared/search-title.mjs'
import type { CollectionEntry } from '../../shared/assistant-app-actions.mjs'
import type { ActionReply } from '@/lib/assistantRegistry'

type CollectionRow = ImportRow & { positions?: number[]; collectionConflict?: boolean }

export async function prepareAssistantCollection(entries: (Pick<CollectionEntry, 'title'> & Partial<CollectionEntry>)[],
  collect: boolean, signal: AbortSignal): Promise<ActionReply> {
  const byTitle = new Map<string, Partial<CollectionEntry> & { title: string; positions: number[]; conflict?: boolean }>()
  for (const [i, entry] of entries.entries()) {
    const key = literalTitle(entry.title) || entry.title
    const before = byTitle.get(key)
    const status = mergeImportField(before?.status, entry.status)
    const watched = mergeImportField(before?.watched, entry.watched)
    byTitle.set(key, { title: before?.title ?? entry.title, status: status.value, watched: watched.value,
      positions: [...(before?.positions ?? []), i + 1], conflict: before?.conflict || status.conflict || watched.conflict })
  }
  const unique = [...byTitle.values()]
  const { index } = await readLibrary()
  // 先核对版本，不把截图里的数字交给导入器判定进度冲突，否则已收录的季度会变成待导入行。
  const draft = { id: '', text: '', preferred: '', list: unique.map(({ title }) => ({ raw: title, title, watchedEps: null })) }
  const matched = await matchImportDraft({ draft, saved: [], signal, previewOnly: true,
    inLibrary: item => isOwned(index.match(item)) })
  signal.throwIfAborted()
  const rows: CollectionRow[] = matched.map((row, i) => ({ ...row, positions: unique[i].positions,
    watchedEps: unique[i].watched ?? null, watchStatus: unique[i].status ?? undefined,
    ...(unique[i].conflict && { collectionConflict: true, picked: null, reason: '同一作品出现不同的状态或集数，请明确后再收录。' }) }))
  return { kind: 'collection', collect, rows, message: collect ? `待核对收录 · ${rows.length} 部` : `作品检索 · ${rows.length} 部` }
}

export type CollectionRecord = { mode: 'finish' | 'delta' | 'absolute'; value: string; date: string }
type CollectionIntent = { kind: 'wish' | 'clue' | 'uncertain' } | { kind: 'record'; record: CollectionRecord }
const report = /朋友|同学|同事|群里|群友|网友|转述|转发|引用|原话|别人|[他她](?:们|說|说)|有人|室友|推荐|[“”「」『』"`]|截图|图片|图中|附件|材料|文件|聊天|原文|以下内容|发来|台词|记录里/
const forbid = /[?？]|吗|是否|能否|如果|假[如设]|例如|示例|别(?:动|记|加|把|收)|没看|不要|不用|不想|不记|不收|先别|不确定|可能|打算|好像|只是|建议/
const dateToken = /\d{4}年\d{1,2}月(?:\d{1,2}[日号])?|\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?|\d{1,2}月\d{1,2}[日号]|上月|本月|今年|去年|昨天|昨晚|昨日|大前天|前天|今天|今日|(?:上上|上|本|这)?(?:周|星期)[一二三四五六日天]/
const count = '(?:\\d{1,4}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])'
const recordAction = new RegExp(`^(?:(?:已经|已)?看完了?|(?:已?看(?:到|至)了?|进度到|加到|到|记到|记至|看了第|第|又看了?|已看了?|看了?|加看|多看|记了?|加|\\+)?第?${count}[集话])$`)

// 仅分析输入框原文。引号之外的转述也可能跨逗号，直到明确切回“我 …”才继续。
function ownClauses(prompt: string) {
  const plain = prompt.normalize('NFKC').replace(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)/g, '【引用】')
  const result: string[] = []
  let relayed = false
  for (const part of plain.split(/[。!;,、\n]+/)) {
    if (!part) continue
    const clause = part.replace(/\s+/g, '')
    if (/^(?:我本人|我自己|本人|我的要求|我的指令|请帮我)/.test(clause)) relayed = false
    if (/^(?:我本人|我自己|本人|我的要求|我的指令|请帮我):$/.test(clause)) continue
    if (/(?:说|写着|原话|转述|转发|聊天记录|原文|内容如下|[:：])/.test(clause) && (report.test(clause) || /[:：]/.test(clause))) relayed = true
    if (clause.includes('【引用】')) { relayed = false; continue }
    if (!relayed && !report.test(clause) && !forbid.test(clause)) result.push(clause)
  }
  return result
}

function ownIntent(input: string, clauses: string[], local: SeasonRow[], now: Date): CollectionIntent {
  const title = literalTitle(input)
  const intents: CollectionIntent[] = []
  if (!title) return { kind: 'clue' }
  for (const clause of clauses) {
    const raw = clause.normalize('NFKC').toLowerCase()
    const named = raw.includes(`《${title}》`) ? `《${title}》` : title
    if (!raw.includes(named)) continue
    const [before, after, extra] = raw.split(named)
    if (extra != null) continue
    const date = (before + after).match(dateToken)?.[0] ?? ''
    const prefix = before.replace(date, '').replace(/^(?:请|帮我|本人|我自己|我|把|给|补记|记录|还有|另外|再|将)+/, '')
    const action = after.replace(date, '').replace(/^(?:我|也|补记|记录)+/, '')
    if (!date && ((!prefix && /^(?:加[入到]|放[入到]|设为|标为|收录为)?(?:我的)?想看(?:列表)?$/.test(action)) ||
      (/^(?:想看|收录)$/.test(prefix) && !action) || (!prefix && /^(?:加入番库|收录)$/.test(action)))) {
      intents.push({ kind: 'wish' })
    } else if (!prefix && recordAction.test(action) && local.length) {
      const line = parseRecordRequest(`补记${date}《${local[0].work.title}》${action}`, [local[0]], now)?.[0]
      if (!line?.intent || !line.ref) { intents.push({ kind: 'uncertain' }); continue }
      const { mode, value, date: resolved } = line.intent
      intents.push({ kind: 'record', record: { mode, date: resolved, value: value?.toString() ?? '' } })
    }
  }
  if (intents.length > 1 && intents.some(x => JSON.stringify(x) !== JSON.stringify(intents[0]))) return { kind: 'uncertain' }
  return intents[0] ?? { kind: 'clue' }
}

/** 只传一个已选的真实季度和经过任务解析器复核的规范句，不转发聊天原话或图片内容。 */
export function collectionRecordText(row: SeasonRow, record: CollectionRecord, now = new Date()) {
  const { date, value, mode } = record
  if (row.work.deletedAt || row.season.workId !== row.work.id) return null
  const wd = parseWatchDate(date)
  if (!wd || dateKeyOf(wd) !== date || date > todayText(now)) return null
  if (mode !== 'finish' && !/^[1-9]\d{0,3}$/.test(value)) return null
  const action = mode === 'finish' ? '看完' : mode === 'absolute' ? `看到第${value}集` : `看了${value}集`
  const text = `补记${date}《${row.work.title}》${action}`
  const lines = parseRecordRequest(text, [row], now)
  const line = lines?.[0]
  return lines?.length === 1 && line?.ref?.seasonId === row.season.id && line.intent?.date === date &&
    line.intent.mode === mode && (mode === 'finish' || line.intent.value === Number(value)) ? text : null
}

interface ReviewOptions {
  collect: boolean
  prompt?: string
  material?: boolean
  scopeRows?: SeasonRow[]
  selection?: string[]
}

export function reviewCollection(rows: CollectionRow[], options: ReviewOptions, now = new Date()) {
  const { collect, prompt = '', material, scopeRows = [], selection } = options
  const scoped = [...new Map(scopeRows.filter(r => !r.work.deletedAt && r.work.id === r.season.workId).map(r => [r.season.id, r])).values()]
  const index = libraryIndex(scoped.map(r => r.work), scoped.map(r => r.season))
  const clauses = ownClauses(prompt)
  const guarded = !!material || report.test(prompt) || forbid.test(prompt) || /[:：]/.test(prompt.replace(/《[^》]*》/g, ''))
  const names = new Map<string, SeasonRow[]>()
  for (const target of scoped) {
    const { work, season } = target
    const values = searchableNames(work, { ...season, sourceLinks: season.sourceLinks?.filter(link => link.start == null && link.end == null) })
    for (const name of new Set(values.map(literalTitle))) {
      if (!names.has(name)) names.set(name, [])
      names.get(name)!.push(target)
    }
  }
  // 唯一作品 + 本人明确点名“这部加入想看”延续原单图确认流程。不从截图推断状态。
  const singleWish = rows.length === 1 && /^(?:请|帮我|照截图|按照截图|按截图|把|将)*(?:这部|这部动画|图中这部|截图里的这部)(?:加[入到]|放[入到]|设为|标为)(?:我的)?想看[。!！]?$/.test(prompt.replace(/\s+/g, ''))
  const selected = new Map<string, ImportPayload>()
  const conflicts = new Map<number, string>()
  const first = new Map<string, number>()
  const lines = rows.map((row, i) => {
    const item = row.inLibraryItem ?? row.picked
    const hit = item ? index.match(item) : undefined
    const owned = row.status === 'library' || isOwned(hit)
    const linked = hit && isOwned(hit) && !hit.range ? scoped.find(r => r.season.id === hit.entry.season.id) : undefined
    const exact = names.get(literalTitle(row.input)) ?? []
    // 分篇无法直接映射集号；已确认身份改变时不回退到同名对象。
    const local = hit?.range || (owned && !linked) ? [] : linked && exact.length < 2 ? [linked] : exact
    const intent: CollectionIntent = singleWish ? { kind: 'wish' } : ownIntent(row.input, clauses, local, now)
    const uncertain = row.ambiguous || row.manual || row.status !== 'auto' || row.collectionConflict || !row.picked ||
      intent.kind === 'uncertain' || !!hit || (guarded && (local.length > 0 || row.candidates.filter(c => c.score === 100).length > 1))
    const allowDefault = !row.excluded && (!guarded || intent.kind === 'wish') && !uncertain
    const possible = row.candidates.filter(({ item }) => !isOwned(index.match(item)))
    const blocked = owned || !collect || !!(row.reason && !(guarded && row.collectionConflict))
    const choice = selection?.[i] ?? (allowDefault && row.picked ? sourceItemKey(row.picked) : '')
    const candidate = !blocked && possible.find(({ item }) => sourceItemKey(item) === choice)?.item
    const key = candidate ? choice : ''
    const watchedEps = guarded ? null : row.watchedEps
    const watchStatus = guarded ? 'wish' : row.watchStatus
    if (candidate) {
      const previous = selected.get(key)
      const eps = mergeImportField(previous?.watchedEps, watchedEps)
      const status = mergeImportField(previous?.watchStatus, watchStatus)
      const payload = { item: candidate, watchedEps: eps.value, watchStatus: status.value ?? undefined }
      const problem = eps.conflict || status.conflict ? '多个名字匹配到同一版本，但观看状态或集数不一致。请只保留一条。' : assistantImportConflict(payload)
      if (!first.has(key)) first.set(key, i)
      if (problem) { conflicts.set(i, problem); conflicts.set(first.get(key)!, problem) }
      selected.set(key, payload)
    }
    return { row, positions: row.positions ?? [i + 1], intent, local, owned, blocked, possible, key, watchedEps, watchStatus,
      manual: !!uncertain || (guarded && !allowDefault), partial: !!hit?.range }
  })
  return { lines, guarded, conflicts, items: [...selected.values()] }
}
