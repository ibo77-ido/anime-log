import { maxDialogueTools } from '../../shared/assistant-tools.mjs'
import type { ModelSettings, TurnUsage } from './assistantModels'

// 和模型连接、番库快照分开。预算只保存约束与最近一轮的计数，不保存问题、模型地址或凭证。
const key = 'anime-log-assistant-budget-v1'
const usageKey = 'anime-log-assistant-usage-v1'
export const maxModelCalls = maxDialogueTools * 2 + 1 // 5 次查证各可纠错一次，最后整理一次
export const switchLabels = {
  layout: '全局助手布局', queries: '助手查询工具', writes: '助手写入动作', memory: '助手记忆', messages: '助手消息',
}
export type AssistantSwitches = Record<keyof typeof switchLabels, boolean>
export const privacyLabels = {
  history: '附带最近 4 轮短上下文', library: '向模型提供必要的番库候选',
  attachments: '发送我主动添加的图片和文本文件', research: '允许模型联网查证公开资料',
}
export interface AssistantBudget {
  switches: AssistantSwitches
  privacy: Record<keyof typeof privacyLabels, boolean>
  maxCalls: number
  cloudCalls: number
  maxSeconds: number
  maxTokens: number
}
export function defaultAssistantBudget(): AssistantBudget {
  return { switches: { layout: true, queries: true, writes: true, memory: true, messages: true },
    privacy: { history: true, library: true, attachments: true, research: true },
    maxCalls: maxDialogueTools + 1, cloudCalls: 1, maxSeconds: 120, maxTokens: 0 }
}

const count = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max

function validate(input: AssistantBudget) {
  const result = defaultAssistantBudget()
  if (!input || !count(input.maxCalls, 1, maxModelCalls) || !count(input.cloudCalls, 0, maxModelCalls) ||
    !count(input.maxSeconds, 1, 120) || !count(input.maxTokens, 0, 10_000_000)) throw new Error('请检查调用次数、时长及 Token 预算。')
  for (const group of ['switches', 'privacy'] as const) {
    const values: Record<string, boolean> = input[group]
    const target: Record<string, boolean> = result[group]
    for (const name of Object.keys(target)) {
      if (typeof values?.[name] !== 'boolean') throw new Error('助手权限不完整，请重新保存。')
      target[name] = values[name]
    }
  }
  return { ...result, maxCalls: input.maxCalls, cloudCalls: input.cloudCalls, maxSeconds: input.maxSeconds, maxTokens: input.maxTokens }
}

export function assistantBudgetState() {
  try {
    const raw = typeof window === 'undefined' && typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
    return { value: raw === null ? defaultAssistantBudget() : validate(JSON.parse(raw)), error: null }
  } catch {
    // 不因为损坏或失去存储访问权限而回退到较宽松的授权。
    const value = defaultAssistantBudget()
    value.switches = { layout: false, queries: false, writes: false, memory: false, messages: false }
    value.privacy = { history: false, library: false, attachments: false, research: false }
    value.cloudCalls = 0
    return { value, error: '无法读取本机助手权限，已停用模型请求。请允许站点存储并重新保存隐私和预算。' }
  }
}
export const readAssistantBudget = () => assistantBudgetState().value
// 保持引用稳定，可直接作为 useSyncExternalStore 的 getSnapshot。
let latest: Readonly<AssistantSwitches> | undefined
export function readAssistantSwitches(): Readonly<AssistantSwitches> {
  const { switches } = readAssistantBudget()
  if (!latest || (Object.keys(switches) as (keyof AssistantSwitches)[]).some(k => latest?.[k] !== switches[k])) latest = Object.freeze(switches)
  return latest
}
const listeners = new Set<() => void>()
export function subscribeAssistantBudget(listener: () => void) {
  const changed = (e: StorageEvent) => { if (e.key === null || e.key === key) listener() }
  listeners.add(listener)
  if (typeof window !== 'undefined') window.addEventListener('storage', changed)
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') window.removeEventListener('storage', changed)
  }
}
export function saveAssistantBudget(input: AssistantBudget) {
  const value = validate(input)
  try { localStorage.setItem(key, JSON.stringify(value)) }
  catch { throw new Error('存储不可用或空间不足，助手权限和预算未保存。') }
  for (const listener of listeners) listener()
}

export type BudgetOutcome = '完成' | '已停止' | '达到预算' | '失败'
export type BudgetReport = {
  mode: Exclude<ModelSettings['mode'], 'off'>
  finishedAt: number
  milliseconds: number
  outcome: BudgetOutcome
  usage: TurnUsage
}
export function saveBudgetReport({ mode, finishedAt, milliseconds, outcome, usage }: BudgetReport) {
  const { calls, reported, input, output, cached, cacheInput, cacheReports } = usage
  try {
    localStorage.setItem(usageKey, JSON.stringify({ mode, finishedAt, milliseconds, outcome,
      usage: { calls, reported, input, output, cached, cacheInput, cacheReports } }))
  } catch { /* 无法记录统计不重发请求。 */ }
}
export function readBudgetReport(): BudgetReport | null {
  try {
    const report = JSON.parse(localStorage.getItem(usageKey) ?? 'null')
    const u = report?.usage
    if (!u || !['cloud', 'custom', 'default'].includes(report.mode) || !['完成', '已停止', '达到预算', '失败'].includes(report.outcome) ||
      !count(report.finishedAt, 0, 8.64e15) || !count(report.milliseconds) || !count(u.calls, 1, maxModelCalls) ||
      !count(u.reported, 0, u.calls) || !count(u.input) || !count(u.output) || !count(u.cacheInput, 0, u.input) ||
      !count(u.cached, 0, u.cacheInput) || !count(u.cacheReports, 0, u.reported)) return null
    return report
  } catch { return null }
}
export function clearBudgetReport() {
  try { localStorage.removeItem(usageKey) } catch { throw new Error('无法清除本机用量记录，请检查存储权限。') }
}

export class BudgetExceeded extends Error {}
/** 次数在发起前检查；Token 只有响应后才知道，不承诺拦截同一请求内的超额用量。 */
export function checkAssistantBudget(budget: AssistantBudget, mode: ModelSettings['mode'], usage: TurnUsage) {
  if (mode === 'off') throw new Error('模型已关闭，仍可使用本地规则。')
  if (mode === 'cloud' && usage.calls >= budget.cloudCalls) {
    throw new BudgetExceeded(`已达到本轮云端请求上限（${budget.cloudCalls} 次），没有继续发送。可在 AI 设置中调整费用保护。`)
  }
  if (usage.calls >= budget.maxCalls) throw new BudgetExceeded(`已达到本轮模型请求上限（${budget.maxCalls} 次），没有继续发送。`)
  if (budget.maxTokens > 0) {
    if (usage.reported < usage.calls) throw new BudgetExceeded('服务商未报告完整用量，无法核对 Token 预算，已停止追加请求。')
    if (usage.input + usage.output >= budget.maxTokens) throw new BudgetExceeded('已达到本轮 Token 预算，已停止追加请求。')
  }
}
