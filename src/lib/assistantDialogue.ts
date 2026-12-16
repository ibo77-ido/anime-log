import { appActions, isExternalAppCall } from '../../shared/assistant-app-actions.mjs'
import { assistantDialogueTextMaxBytes } from '../../shared/assistant-file-limits.mjs'
import type { ActionReply } from '@/lib/assistantRegistry'
import { parseActionArgs, type ActionCandidate } from '../../shared/assistant-catalog.mjs'
import { airingTool, compareLibraryTool, directoryIds, directoryRefs, episodesTool, libraryTool, localTools, maxDialogueTools, monthTool, researchTools,
  type DialogueEvidence, type DialogueTurn, type ResearchFact, type ToolObservation } from '../../shared/assistant-tools.mjs'
import { assistantModelSelection, readAssistantResponse, parseModelUsage, type ModelProgress, type ModelSettings, type ModelUsage } from '@/lib/assistantModels'
import { assistantMatches, assistantTitle } from '@/lib/assistant'
import { scheduleLabel, queryAssistantSchedule, datesForSchedule } from '@/lib/assistantSchedule'
import { currentPlanMonth, monthPlanLabel, readMonthPlan } from '@/lib/monthPlan'
import { primarySourceKey } from '@/lib/source'
import { STATUS_LABEL, type SeasonRow } from '@/types'

const researchIds = new Set(researchTools.map(tool => tool.id))
const appIds = new Set<string>(appActions.map(tool => tool.id))
const localIds = new Set(localTools.map(tool => tool.id))
export const researchName: Record<string, string> = {
  find_works: '番账作品检索', collect_works: '番账收录匹配', search: '番库', progress: '观看进度', setSchedule: '更新日', addMonthPlan: '本月计划', watchArrangement: '观看安排',
  filter_library: '筛选番库', apply_library_batch: '批量修改预览', edit_metadata: '修改作品资料', shortcut_workflow: '编辑快捷键', data_workflow: '数据操作', audit_workflow: '体检预览', trash_workflow: '回收站核对', source_workflow: '来源比较', unlink_source: '解除来源关联', edit_watch_date: '更正观看日期', set_preference: '本机偏好', manage_queue: '手动追更与抽卡池',
  app_summary: '番账统计', manual_entry: '手动添加', app_sequence: '分步任务', inspect_work: '作品详情', edit_work: '修改番库', open_feature: '番账功能入口', open_work_editor: '作品管理', select_library_batch: '批量操作范围',
  catalog: 'Bangumi 目录', browse: 'Bangumi 标签目录', episodes: 'Bangumi 分集', web: '公开网页摘要', library: '本机番库', compare_library: '候选与本机番库', month_plan: '本月计划', airing: '排期',
}

export type DialogueReply = { kind: 'dialogue'; message: string; sources: DialogueEvidence[]; notes: string[] }
export type DialogueInput = { text: string; image?: string; images?: string[]; documents?: { name: string; mime: string; text: string }[]; history: { question: string; answer: string | null }[]; observations: ToolObservation[]; final: boolean; correction?: string }
type Lookup = { facts: ResearchFact[]; note?: string; unavailable?: boolean }
export type LookupActivity = { id: number; tool: string; query?: string } & (
  { status: 'running' | 'failed' | 'stopped' } | { status: 'done'; count: number; prepared?: boolean }
)
class RejectedStep extends Error {}

export type DialogueIO = {
  next: (input: DialogueInput, signal: AbortSignal) => Promise<{ next: ActionCandidate; model?: string }>
  lookup: (call: ActionCandidate, signal: AbortSignal, observations: readonly ToolObservation[]) => Promise<Lookup>
  appAction?: (action: ActionCandidate, signal: AbortSignal) => Promise<ActionReply>
  onLookup?: (activity: LookupActivity) => void
}

function safeUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 1000) return undefined
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* 不显示无效的来源链接 */ }
}

export function boundedDialogueBody(input: DialogueInput, settings: ModelSettings, turnId?: string) {
  const body = { ...input, ...assistantModelSelection(settings), turnId, appActions: true }
  const encode = (value: object) => JSON.stringify(value)
  const observations = body.observations.map(observation => ({ ...observation, facts: observation.facts.map(fact =>
    fact.receipt ? { id: fact.id, receipt: fact.receipt } : fact) }))
  const textWire = (candidate: typeof body, facts: typeof observations) => encode({ ...candidate, image: undefined, images: undefined, observations: facts })
  let wire = textWire(body, observations)
  if (new TextEncoder().encode(wire).byteLength > assistantDialogueTextMaxBytes) {
    const compact = observations.map(o => ({ ...o, facts: o.facts.map(f =>
      'detail' in f ? { ...f, title: f.title.slice(0, 120), detail: f.detail.slice(0, 200) } : f) }))
    wire = textWire(body, compact)
    if (new TextEncoder().encode(wire).byteLength > assistantDialogueTextMaxBytes) {
      throw new Error('本轮对话和附件经过 JSON 编码后超过请求上限，请精简文件内容或减少历史上下文后重试。')
    }
    const compactBody = { ...body, observations: compact }
    return encode(compactBody)
  }
  return encode({ ...body, observations })
}

function lookupLabel(call: ActionCandidate) {
  // Only include public parameters; don't re-send private filter names as tool history.
  if (!researchIds.has(call.kind)) return undefined
  const summary = call.kind === episodesTool.id ? `条目 ${call.args.subject}，页偏移 ${call.args.offset}，线索「${call.args.clues ?? '无'}」`
    : String(call.args.keyword ?? call.args.tags ?? call.args.query ?? '')
  return summary.trim().slice(0, 150) || undefined
}

type DialogueResult = { engine: string; usedPrivate: boolean; reply: DialogueReply; action?: ActionReply; pending?: ActionCandidate; userTitles?: string[] }
export async function runDialogue(text: string, history: DialogueTurn[], signal: AbortSignal, tools: DialogueIO,
  image?: string | string[], documents?: { name: string; mime: string; text: string }[]): Promise<DialogueResult> {
  const observations: ToolObservation[] = []
  const evidence: DialogueEvidence[] = []
  const tried = new Set<string>()
  let usedPrivate = false
  let engine = '模型'
  let conclude = false
  for (let i = 0; i <= maxDialogueTools; i++) {
    signal.throwIfAborted()
    const final = conclude || i === maxDialogueTools
    // Historical private answers need not be shared again just because another library tool was used.
    const context = history.slice(-4).map(h => ({ question: h.question, answer: h.userTitles?.length ? `用户提供的作品（按原顺序，仅作线索）：${h.userTitles.join('、')}`.slice(0, 600) : h.private ? null : h.answer }))
    const attached = i === 0 ? image : undefined
    const request: DialogueInput = { text, ...(Array.isArray(attached) ? { images: attached } : { image: attached }), ...(i === 0 && documents?.length ? { documents } : {}), history: context, observations: [...observations], final }
    let result
    try { result = await tools.next(request, signal) }
    catch (error) {
      if (final || !(error instanceof RejectedStep)) throw error
      if (request.image || request.images?.length || request.documents?.length) {
        throw new Error(`模型未能解析附件请求（${error.message.slice(0, 160)}）。为避免重复发送附件并增加费用，本轮不会自动重试；请调整问题或检查模型后再发送。`)
      }
      signal.throwIfAborted()
      try { result = await tools.next({ ...request, correction: error.message.slice(0, 260) }, signal) }
      catch (retryError) {
        if (!(retryError instanceof RejectedStep)) throw retryError
        signal.throwIfAborted()
        return { engine, usedPrivate, reply: { kind: 'dialogue', message: '模型未能发出有效的查询，查证没有完成。可以补充一条线索，或换用其他模型。', sources: [],
          notes: observations.flatMap(o => o.note ? [`${researchName[o.tool]}：${o.note}`] : []) } satisfies DialogueReply }
      }
    }
    signal.throwIfAborted()
    engine = result.model || engine
    const call = result.next
    if (call?.kind === 'answer' && typeof call.args?.message === 'string' && call.args.message.trim()) {
      const ids = new Set(typeof call.args.sources === 'string' ? call.args.sources.split(',').map(s => s.trim()) : [])
      const sources = evidence.filter(f => ids.has(f.id))
      const allowed = new Set(sources.map(f => f.id))
      const message = call.args.message.replace(/[\[【［]\s*(S\d+)\s*[\]】］]/gi, (_, id: string) => allowed.has(id.toUpperCase()) ? `[${id.toUpperCase()}]` : '').trim()
      if (!message) throw new Error('模型没有给出可用的回答')
      return { engine, usedPrivate, reply: { kind: 'dialogue', message, sources,
        notes: observations.flatMap(o => o.note ? [`${researchName[o.tool]}：${o.note}`] : []) } satisfies DialogueReply }
    }
    if (call?.args && tools.appAction && appIds.has(call.kind)) {
      if (usedPrivate && isExternalAppCall(call)) throw new Error('本轮已读取番库。请单独发起一次公开作品检索。')
      const activity = { id: i, tool: call.kind }
      tools.onLookup?.({ ...activity, status: 'running' })
      let action: ActionReply
      try {
        action = await tools.appAction(call, signal)
        signal.throwIfAborted()
      } catch (error) {
        tools.onLookup?.({ ...activity, status: signal.aborted ? 'stopped' : 'failed' })
        throw error
      }
      const count = action.kind === 'collection' ? action.rows.filter(row => row.picked || row.inLibraryItem || row.candidates.length).length
        : action.kind === 'list' ? action.items.length : 0
      tools.onLookup?.({ ...activity, status: 'done', count, ...(action.kind !== 'list' && action.kind !== 'collection' && { prepared: action.kind !== 'text' }) })
      // A local result can include private state. The receipt stays in the UI and does not re-enter the model.
      const submittedWorks = action.kind === 'sequence' ? action.steps.flatMap(step => Array.isArray(step.args.works) ? step.args.works : []) : call.args.works
      const userTitles = !usedPrivate && image && !documents?.length && Array.isArray(submittedWorks)
        ? [...new Set(submittedWorks.flatMap(work => typeof work?.title === 'string' ? [work.title.slice(0, 105)] : []))].slice(0, 12) : undefined
      return { engine, usedPrivate: usedPrivate || action.kind !== 'sequence', action, pending: action.kind === 'text' ? undefined : call, userTitles, reply: { kind: 'dialogue', message: action.kind === 'collection' ? `${action.message}\n\n${action.rows.map(row => `- ${row.input} · ${row.status === 'library' ? '已在库' : row.picked ? row.picked.title : row.candidates.length ? '待选版本' : '未匹配'}`).join('\n')}` : action.message, sources: [], notes: [] } }
    }
    if (!call || !call.args || final || !researchIds.has(call.kind) && !localIds.has(call.kind)) throw new Error('模型未能完成本轮只读对话，未执行该步骤')
    const scope = localIds.has(call.kind) && !(call.kind === airingTool.id && call.args.scope === 'platform') ? 'private' : 'public'
    // Keep the two egress paths separate even if a transport/provider returns a bad tool step.
    if (usedPrivate && (directoryIds.has(call.kind) || call.kind === 'web')) throw new Error('已读取私有番库，不能把此上下文用于公开关键词检索')
    if (call.kind === episodesTool.id && !observations.some(o => directoryIds.has(o.tool) && o.facts.some(f => f.subject === call.args.subject))) {
      throw new Error('分集条目尚未从公开目录确认，未进行查找')
    }
    const signature = JSON.stringify([call.kind, Object.entries(call.args).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, typeof value === 'string'
      ? value.normalize('NFC').trim().replace(/\s+/g, ' ').replace(/\s*[,，]\s*/g, ',') : value])])
    const lookup = lookupLabel(call)
    if (tried.has(signature)) {
      observations.push({ tool: call.kind, scope, lookup, note: '相同参数已查过。请用已有资料作答，证据不足就说明或追问。', facts: [] })
      conclude = true
      continue
    }
    tried.add(signature)
    const activity = { id: i, tool: call.kind, query: lookup }
    tools.onLookup?.({ ...activity, status: 'running' })
    let found: Lookup
    try {
      found = await tools.lookup(call, signal, observations)
      signal.throwIfAborted()
    } catch (error) {
      tools.onLookup?.({ ...activity, status: signal.aborted ? 'stopped' : 'failed' })
      throw error
    }
    usedPrivate ||= scope === 'private'
    const facts: ToolObservation['facts'] = []
    for (const row of found.facts.slice(0, 8)) {
      if (typeof row?.title !== 'string' || !row.title.trim()) continue
      const subject = directoryIds.has(call.kind) && Number.isInteger(row.subject) && (row.subject ?? 0) > 0 ? row.subject : undefined
      const fact = { id: `S${evidence.length + 1}`, title: row.title.trim().slice(0, 160),
        detail: typeof row.detail === 'string' ? row.detail.slice(0, 440) : '', subject,
        episode: call.kind === episodesTool.id && typeof row.episode === 'number' && Number.isFinite(row.episode) ? row.episode : undefined,
        receipt: scope === 'public' && typeof row.receipt === 'string' ? row.receipt : undefined }
      facts.push(fact)
      evidence.push({ ...fact, url: scope === 'public' ? safeUrl(row.url) : undefined, tool: call.kind })
    }
    observations.push({ tool: call.kind, scope, lookup, facts, note: found.note?.slice(0, 310) || undefined })
    tools.onLookup?.(found.unavailable ? { ...activity, status: 'failed' } : { ...activity, status: 'done', count: facts.length })
  }
  throw new Error('暂时没有整理出可用答案，可以换个线索再试')
}

function libraryFacts(rows: SeasonRow[], includeProgress = false) {
  return rows.slice(0, 8).map(row => ({ title: assistantTitle(row), detail: [STATUS_LABEL[row.season.status],
    includeProgress ? `已看 ${row.season.watchedEps} 集` : '',
    row.season.totalEps ? `全 ${row.season.totalEps} 集` : '总集数未确认'].filter(Boolean).join(' · ') }))
}

function resultNote(count: number, subject: string) {
  return count ? `${subject}找到 ${count} 个季度${count > 8 ? '，本轮只提供前 8 个；可以缩小范围继续查' : ''}。` : `${subject}没有匹配。`
}

function comparePublicCandidates(call: ActionCandidate, rows: SeasonRow[], observations: readonly ToolObservation[]): Lookup {
  const args = parseActionArgs(compareLibraryTool, call.args)
  const sources = new Map(observations.filter(o => o.scope === 'public' && directoryIds.has(o.tool))
    .flatMap(o => o.facts.filter(f => f.subject && f.receipt).map(f => [f.id, f] as const)))
  const refs = args && directoryRefs(args.sources)
  if (!args || !refs || refs.some(ref => !sources.has(ref))) {
    return { facts: [], note: '候选必须来自本轮公开目录；不能用其他来源或猜测的条目对照番库。' }
  }
  const status = args.status
  const relevant = status ? rows.filter(row => row.season.status === status) : rows
  const wanted = new Set(refs.map(ref => `bgm:${sources.get(ref)!.subject}`))
  const matching = new Map<string, Set<SeasonRow>>()
  for (const row of relevant) {
    const keys = [primarySourceKey(row.season), ...(row.season.sourceLinks ?? [])
      .filter(link => link.start == null && link.end == null).map(link => link.key)]
    for (const key of keys) {
      if (!key || !wanted.has(key)) continue
      const matches = matching.get(key) ?? new Set<SeasonRow>()
      matches.add(row)
      matching.set(key, matches)
    }
  }
  let confirmed = 0
  const facts = refs.map(ref => {
    const candidate = sources.get(ref)!
    const matches = [...(matching.get(`bgm:${candidate.subject}`) ?? [])]
    if (matches.length === 1) confirmed++
    return { title: candidate.title, detail: `[${ref}] · ${matches.length === 1 ? `已核对同条目：${STATUS_LABEL[matches[0].season.status]}`
      : matches.length > 1 ? '存在多条本机匹配，不能确认哪一季记录' : '未匹配到可确认的本机条目'}` }
  })
  const where = status ? `「${STATUS_LABEL[status]}」` : '番库'
  return { facts, note: `已和${where}核对 ${refs.length} 个公开候选，确认 ${confirmed} 个。只认同一 Bangumi 条目或整季关联；未确认不代表没收藏，手动添加、未关联或分篇可能查不到。` }
}

export async function readDialogueLibrary(call: ActionCandidate, rows: SeasonRow[], signal: AbortSignal, now: number, observations: readonly ToolObservation[] = []): Promise<Lookup> {
  signal.throwIfAborted()
  if (call.kind === compareLibraryTool.id) return comparePublicCandidates(call, rows, observations)
  if (call.kind === libraryTool.id) {
    const args = parseActionArgs(libraryTool, call.args)
    if (args) {
      const matches = args.title ? assistantMatches(rows, args.title, null) : rows
      const results = args.status ? matches.filter(row => row.season.status === args.status) : matches
      return { facts: libraryFacts(results, args.view === 'progress'), note: resultNote(results.length, '番库') }
    }
  } else if (call.kind === monthTool.id && parseActionArgs(monthTool, call.args)) {
    const month = currentPlanMonth(now)
    const planned = new Set((await readMonthPlan(month)).map(entry => entry.seasonId))
    const results = rows.filter(row => planned.has(row.season.id))
    return { facts: libraryFacts(results), note: resultNote(results.length, `${monthPlanLabel(month)} 补番计划`) }
  } else if (call.kind === airingTool.id) {
    const args = parseActionArgs(airingTool, call.args)
    if (args) {
      const schedule = await queryAssistantSchedule(args, args.scope === 'platform' ? [] : rows, signal, now, datesForSchedule(args, now), false)
      const limited = schedule.sources.some(source => !source.available || source.stale || source.partial)
      const entries = schedule.entries.flatMap(({ date, entries }) => entries.map(entry => ({ title: entry.title,
        detail: `${date}（北京时间） · ${scheduleLabel(entry, date, now) || '未确认'}` })))
      const days = schedule.entries.map(e => e.date)
      const date = days.length > 1 ? `${days[0]} 至 ${days.at(-1)}` : days[0]
      return { facts: entries.slice(0, 8), note: `${date}（北京时间），排期查到 ${entries.length} 条${entries.length > 8 ? '，仅展示前 8 条' : ''}。${limited ? '部分来源缺失、过期或覆盖有限。' : ''}` }
    }
  }
  return { facts: [], note: '未取得可以使用的番账数据。' }
}

export async function requestDialogue({ text, image, images, documents, rows, history, settings, signal, appAction, onProgress, onLookup, onUsage }: {
  text: string; image?: string; images?: string[]; documents?: { name: string; mime: string; text: string }[]; rows: SeasonRow[]; history: DialogueTurn[]; settings: ModelSettings; signal: AbortSignal
  appAction?: DialogueIO['appAction']; onProgress: (progress: ModelProgress) => void; onLookup: (activity: LookupActivity) => void; onUsage?: (usage: ModelUsage | null) => void
}) {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(120_000)])
  const now = Date.now()
  const turnId = globalThis.crypto.randomUUID()
  const headers = { 'Content-Type': 'application/json', Accept: settings.connection.streaming ? 'application/x-ndjson, application/json' : 'application/json' }
  try {
    return await runDialogue(text, history, budget, {
      onLookup,
      appAction,
      async next(input, signal) {
        onProgress({ stage: 'connecting' })
        let usage: ModelUsage | null = null
        try {
          const response = await fetch('/api/assistant/step', { method: 'POST', signal, headers,
            body: boundedDialogueBody(input, settings, turnId) })
          const data = await readAssistantResponse(response, onProgress)
          usage = parseModelUsage(data?.usage)
          if (response.status === 422) throw new RejectedStep(data?.error ?? '模型未返回可执行的只读步骤')
          if (!response.ok || data?.ok !== true || !data.next) throw new Error(data?.error ?? '无法使用对话模型，请检查 AI 设置')
          return data
        } catch (error) {
          if (error && typeof error === 'object') {
            if ('usage' in error) usage = parseModelUsage(error.usage)
            if ('status' in error && error.status === 422 && error instanceof Error) throw new RejectedStep(error.message)
          }
          throw error
        } finally { onUsage?.(usage) }
      },
      async lookup(call, signal, observations) {
        if (localIds.has(call.kind)) {
          try { return await readDialogueLibrary(call, rows, signal, now, observations) }
          catch { signal.throwIfAborted(); return { facts: [], unavailable: true, note: '番账数据暂时无法读取，不代表没有匹配。' } }
        }
        try {
          const response = await fetch('/api/assistant/research', { method: 'POST', signal,
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...call, turnId }) })
          const data = await response.json()
          if (response.ok && data?.ok === true && Array.isArray(data.facts)) return data
        } catch { signal.throwIfAborted() }
        return { facts: [], unavailable: true, note: '公开资料暂时无法读取，不代表没有匹配。' }
      },
    }, images && images.length > 1 ? images : images?.[0] ?? image, documents)
  } catch (error) {
    if (!signal.aborted && budget.aborted) throw new Error('对话超时，可以只保留最关键的线索再试')
    throw error
  }
}
