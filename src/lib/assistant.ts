import { db } from '@/db'
import { literalTitle } from '../../shared/search-title.mjs'
import type { ActionCandidate } from '../../shared/assistant-catalog.mjs'
import { parseAssistantIntent } from '../../shared/assistant-intent.mjs'
import type { ProgressArgs, ScheduleSettingArgs } from '../../shared/assistant-contracts.mjs'
import { newAssistantCommand, saveAssistantCommand } from '@/lib/assistantReceipt'
import { assistantModelSelection, readAssistantResponse, readModelSettings, type ModelProgress } from '@/lib/assistantModels'
import { arrangementFromText } from '@/lib/arrangementRequest'
import { searchableNames } from '@/lib/libraryIdentity'
import { applyProgress, continuationFor, continuationLabel, type ApplyResult } from '@/lib/progress'
import { manualContinuation } from '@/lib/seasonContinuation'
import { epCeiling, seasonProgressType } from '@/lib/runstate'
import { setAiringWeekday } from '@/lib/seasonSchedule'
import { displayLabel, seasonNoOf } from '@/lib/series'
import { primarySourceKey } from '@/lib/source'
import { WEEKDAY_NAMES } from '@/lib/weeklyCalendar'
import type { SeasonRow, Weekday } from '@/types'

export const days = '一二三四五六日'
const numbers = ['零','一','二','三','四','五','六','七','八','九','十']
export const asNumber = (value: string) => {
  if (value === '两') return 2
  if (/^\d+$/.test(value)) return Number(value)
  if (numbers.includes(value)) return numbers.indexOf(value)
  const match = /^([一二两三四五六七八九]?)(?:十)([一二两三四五六七八九]?)$/.exec(value)
  if (match) return (match[1] ? numbers.indexOf(match[1]) : 1) * 10 + (match[2] ? numbers.indexOf(match[2]) : 0)
  return NaN
}
export const unsupportedChange = /不要|别(?:给|把|改|加|减)|不(?:要|用|能|想)|能否|能不能|\?|？|如果|假如|假设|例如|举例|引用|(?:然后|顺便|再帮|以及|并且|同时)|[；;。\n]/

function splitTitle(value: string) {
  const parts = value.trim().match(/^(.*?)\s*第\s*([一二三四五六七八九十两\d]{1,2})\s*季$/)
  if (parts?.[1]) {
    const season = asNumber(parts[2])
    if (Number.isInteger(season) && season > 0 && season <= 99) return { title: parts[1].trim().replace(/^[《「]|[》」]$/g, ''), season }
  }
  return { title: value.trim().replace(/^[《「]|[》」]$/g, ''), season: null }
}

export function parseLocalCommand(text: string): ActionCandidate | null {
  const input = text.trim().replace(/[。！!]$/, '')
  const search = input.match(/^\s*(?:帮我)?(?:搜一下|搜索|搜|找一下|查一下|查作品)\s*(.+)$/)
  if (search && !/更新|排期|第几集|看了/.test(search[1]) && !unsupportedChange.test(search[1])) {
    return { kind: 'search', args: splitTitle(search[1]) }
  }
  if (/^(?:(?:帮我)?(?:看一下|看看|查看|打开))?(?:我的)?(?:本月|这个月)(?:补番)?计划(?:里有什么|有哪些番)?[？?]?$/.test(input)) {
    return { kind: 'readMonthPlan', args: {} }
  }
  const addToPlan = input.match(/^(?:请|帮我)?\s*(?:把|将)?\s*(.+?)\s*(?:加入|放进|加进)\s*(?:我的)?(?:本月|这个月)(?:补番)?计划$/)
  if (addToPlan && !unsupportedChange.test(input)) return { kind: 'addMonthPlan', args: splitTitle(addToPlan[1]) }
  if (/^(?:有啥可看|推荐点番|今晚看什么|今天看什么|推荐一部|追番简报)[？?！!。]?$/.test(input)) return { kind: 'recommend', args: {} }
  const arrangement = arrangementFromText(input)
  if (arrangement) return { kind: 'watchArrangement', args: arrangement }
  if (/排期|更新|放送/.test(input) && !/改|设|调|恢复|打开/.test(input)) {
    const simple = input.match(/^(今天|明天|本[周週]|(?:星期|周)[一二三四五六日天])(?:我追的番|我的|哪些番|平台|有哪些番?|有什么番?|的|我看|都)*(?:排期|更新|放送)(?:了什么|什么|了吗|有哪些|都有哪些)?[？?！!。]?$/)
    if (simple) {
      const date = simple[1]
      const weekday = days.indexOf(date.replace(/^(周|星期)/, '').replace('天', '日')) + 1
      const when = date === '今天' ? 'today' : date === '明天' ? 'tomorrow' : weekday ? null : 'week'
      return { kind: 'schedule', args: { title: null, season: null, weekday: weekday || null, when, scope: input.includes('平台') ? 'platform' : 'mine' } }
    }
  }
  if (unsupportedChange.test(input)) return null
  const progress = input.match(/^(?:请|帮我)?\s*(?:给|把)?\s*(.+?)\s*(?:帮我|已经|又)?\s*(加看了?|多看了?|加|\+|＋|退回|退|少记|减|[-−])\s*([一二三四五六七八九十两\d]{1,2})\s*(?:集|话)?$/)
  if (progress && !/更新到|看到|我记得/.test(progress[1])) {
    const value = asNumber(progress[3]) * (/^(加|多|[+＋])/.test(progress[2]) ? 1 : -1)
    return { kind: 'progress', args: { ...splitTitle(progress[1]), delta: value } }
  }
  const set = input.match(/^(?:请|帮我)?\s*(?:把|给)?\s*(.+?)\s*(?:的)?\s*(?:更新日|排期)\s*(?:改成|设为|设成|调到|改到)\s*(?:每)?(?:星期|周)([一二三四五六日天])$/)
  const reset = input.match(/^(?:请|帮我)?\s*(?:把|给)?\s*(.+?)\s*(?:的)?\s*(?:更新日|排期)\s*恢复自动(?:排期)?$/)
  if (set || reset) return { kind: 'setSchedule', args: { ...splitTitle((set ?? reset)![1]),
    weekday: set ? days.indexOf(set[2].replace('天', '日')) + 1 : null } }
  return null
}

// Translation lives at the original endpoint boundary so mixed-version installs keep reading.
function fromLegacy(raw: unknown): ActionCandidate | null {
  const intent = parseAssistantIntent(raw)
  if (!intent) return null
  if (intent.kind === 'progress' || intent.kind === 'setSchedule') return { kind: 'unknown', args: {} }
  const target = { title: intent.title, season: intent.season }
  const mapping = {
    search: target,
    schedule: { ...target, weekday: intent.value, when: intent.when, scope: intent.scope ?? 'mine' },
    unknown: {}, recommend: {},
  }
  return { kind: intent.kind, args: mapping[intent.kind] }
}

export async function interpretRequest(text: string, signal: AbortSignal, actions: readonly string[], onProgress?: (update: ModelProgress) => void) {
  const settings = readModelSettings()
  if (settings.mode === 'off') {
    const rule = parseLocalCommand(text)
    if (rule && actions.includes(rule.kind)) return { raw: rule, engine: '本地规则', origin: 'rule' as const }
    throw new Error('当前仅使用本地规则。可以试试「搜灵笼」「今天我的排期」，或在 AI 设置中启用模型。')
  }
  onProgress?.({ stage: 'connecting', model: settings.mode === 'custom' ? settings.connection.model : undefined })
  const response = await fetch('/api/assistant/interpret', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: settings.connection.streaming ? 'application/x-ndjson, application/json' : 'application/json' },
    body: JSON.stringify({ text, contract: 2, actions, ...assistantModelSelection(settings) }), signal,
  })
  const data = await readAssistantResponse(response, onProgress)
  if (!response.ok) throw new Error(data?.error ?? '暂时连不上所选模型')
  if (!data || data.ok !== true) throw new Error('模型没有返回有效结果')
  const raw: unknown = data.contract === 2 ? data.intent : fromLegacy(data.intent)
  return { raw, engine: typeof data.model === 'string' ? data.model : '本地模型', origin: 'model' as const }
}

export function assistantSeasonNumber(season: SeasonRow['season']) {
  if (season.kind === 'extra') return null
  return [season.label, season.entryTitle, season.sourceTitle].flatMap(label => {
    const number = label ? splitTitle(`作品${label}`).season : null
    return number == null ? [] : [number]
  })[0] ?? seasonNoOf(season)
}

export function assistantMatches(rows: SeasonRow[], title: string, ordinal: number | null) {
  const key = literalTitle(title)
  if (!key) return []
  const exact: SeasonRow[] = []
  const partial: SeasonRow[] = []
  for (const row of rows) {
    if (ordinal != null && assistantSeasonNumber(row.season) !== ordinal) continue
    // 另一个来源只关联了分篇时，标题可用于查找，不能凭它对整季记集。
    const season = { ...row.season, sourceLinks: row.season.sourceLinks?.filter(link => link.start == null && link.end == null) }
    const names = searchableNames(row.work, season).map(literalTitle)
    if (names.includes(key)) exact.push(row)
    else if (names.some(name => name.includes(key))) partial.push(row)
  }
  return exact.length ? exact : partial
}

export const assistantTitle = ({ work, season, multi }: SeasonRow) => multi || season.kind === 'extra' || season.order > 1
  ? `${work.title} · ${displayLabel(season)}` : work.title
export function assistantSeasonTitle({ work, season }: SeasonRow) {
  const number = assistantSeasonNumber(season)
  const label = displayLabel(season)
  return `${work.title} · ${number != null && /^第\s*\d+\s*季$/.test(label) ? `第 ${number} 季` : label}`
}
export const weekdayTitle = (value: number | null | undefined) => value ? `周${WEEKDAY_NAMES[value - 1]}` : '自动排期'

function targetOf(row: SeasonRow) {
  const { season, work } = row
  return { id: season.id, workId: work.id, title: assistantSeasonTitle(row), sourceKey: primarySourceKey(season), command: newAssistantCommand() }
}

export function makeSchedulePlan(args: ScheduleSettingArgs, row: SeasonRow) {
  const { season } = row
  return { ...targetOf(row), type: 'schedule' as const, from: season.airingWeekday ?? null, to: args.weekday as Weekday | null,
    version: season.airingWeekdayAt ?? 0 }
}

export function previewContinuation(row: SeasonRow, rows?: SeasonRow[]) {
  const manual = manualContinuation()
  const target = rows && continuationFor(row.work, row.season, rows.map(r => r.season))
  let detail = '到达末集后，等待 3 秒转为看完。'
  if (target?.next?.status === 'wish') {
    const label = continuationLabel(target.next)
    detail += manual ? `由你决定是否开始下一季「${label}」。` : `下一季「${label}」将从想看转为在追。`
  }
  return { manual, identity: target?.identity, detail }
}

/** 在助手写入事务内核对预览和实际目标。抛错会同时回滚刚写入的日志及进度。 */
export function checkContinuation(result: ApplyResult, expected?: ReturnType<typeof previewContinuation>) {
  if (!result.atEnd && !expected) return
  if (!expected || !result.continuation || result.continuation.manual !== expected.manual ||
      (expected.identity != null && expected.identity !== result.continuation.identity)) {
    throw new Error('接续设置或目标已变化，请重新预览')
  }
}

export function makeProgressPlan(args: ProgressArgs, row: SeasonRow, rows?: SeasonRow[]) {
  const { season, work } = row
  const movie = seasonProgressType(work.type, season) === 'movie'
  const limit = movie ? 1 : epCeiling(season)
  const to = season.watchedEps + args.delta
  if (to < 0 || (limit != null && to > limit)) {
    throw new Error(`当前已看 ${season.watchedEps} 集，可填写 ${limit === null ? '0 集以上' : `0–${limit} 集`}。请重新输入。`)
  }
  const ending = season.status !== 'done' && to === (movie ? 1 : season.totalEps)
  return { ...targetOf(row), type: 'progress' as const, from: season.watchedEps, to, version: season.progressAt ?? season.updatedAt,
    limit, status: season.status, movie, ending, continuation: ending ? previewContinuation(row, rows) : undefined }
}

async function readPlanTarget(plan: ReturnType<typeof targetOf>) {
  const season = await db.seasons.get(plan.id)
  const work = season && await db.works.get(season.workId)
  if (!season || !work || work.deletedAt || season.workId !== plan.workId || primarySourceKey(season) !== plan.sourceKey) throw new Error('该季度已变更，请重新生成操作')
  return { season, work }
}

export async function executeSchedulePlan(plan: ReturnType<typeof makeSchedulePlan>) {
  return saveAssistantCommand(plan.command, [db.works, db.seasons], async () => {
    const { season } = await readPlanTarget(plan)
    if ((season.airingWeekdayAt ?? 0) !== plan.version || (season.airingWeekday ?? null) !== plan.from) throw new Error('排期已改变，请获取新的预览')
    const changed = await setAiringWeekday(season.id, plan.to)
    return { message: `${plan.title} · ${weekdayTitle(plan.to)}${changed ? '' : '（已是此设置）'}` }
  })
}

export async function executeProgressPlan(plan: ReturnType<typeof makeProgressPlan>) {
  return saveAssistantCommand(plan.command, [db.works, db.seasons, db.logs], async () => {
    const { season, work } = await readPlanTarget(plan)
    const movie = seasonProgressType(work.type, season) === 'movie'
    const limit = movie ? 1 : epCeiling(season)
    const ending = season.status !== 'done' && plan.to === (movie ? 1 : season.totalEps)
    if (season.watchedEps !== plan.from || (season.progressAt ?? season.updatedAt) !== plan.version || season.status !== plan.status ||
        limit !== plan.limit || movie !== plan.movie || ending !== plan.ending) throw new Error('进度或可观看集数已改变，请获取新的预览')
    const progress = await applyProgress({ seasonId: season.id, toEp: plan.to, source: 'input' })
    if (!progress || progress.to !== plan.to) throw new Error('本次进度没有保存，请核对后重试')
    checkContinuation(progress, plan.continuation)
    return { message: `${plan.title} · 已看 ${progress.to} 集`, progress }
  })
}

export function watchBrief(rows: SeasonRow[]) {
  return rows.filter(({ season }) => season.resume || (season.watchedEps > 0 && season.lastWatchedAt != null))
    .map(row => ({ row, at: (row.season.resume ? row.season.resumeAt : row.season.lastWatchedAt) ?? 0 }))
    .sort((a, b) => Number(!!b.row.season.resume) - Number(!!a.row.season.resume) || b.at - a.at)
}
