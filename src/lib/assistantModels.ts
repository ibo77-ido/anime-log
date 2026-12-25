import { assistantImageMaxCount } from '../../shared/assistant-image-limits.mjs'
import { parseAssistantConnection, type ModelConnection } from '../../shared/assistant-connection.mjs'
import { assistantBudgetState, checkAssistantBudget, saveBudgetReport } from './assistantBudget'
export type { ModelConnection } from '../../shared/assistant-connection.mjs'

export interface ModelSettings {
  mode: 'default' | 'custom' | 'cloud' | 'off'
  connection: ModelConnection
}

const key = 'anime-log-assistant-model-v1'
const initial: ModelSettings = { mode: 'default', connection: { base: 'http://127.0.0.1:8020/v1', model: '', profile: 'standard', streaming: true } }
export const assistantLocalOnly = import.meta.env.MODE === 'mobile-pwa'

/** 只处理明显凭证。不会将命中值放进错误信息、纠错请求或用量记录。 */
export function containsAssistantSecret(value: string) {
  return /(?:sk-[a-z0-9_-]{10,}|\bbearer\s+[\w.+/=-]+|(?:api[-_ ]?key|[\w-]*token|authorization|cookie|sessdata|密码|密钥|口令|配对码|验证码|令牌)["'\s]*[:=]\s*\S|(?:配对码|验证码|密码|口令|密钥)(?:是|为|\s+)\s*\S|https?:\/\/[^/\s]+:[^/\s]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(value.normalize('NFKC'))
}

function cleanSettings(settings: ModelSettings): ModelSettings {
  const { mode } = settings
  if (!['default', 'custom', 'cloud', 'off'].includes(mode)) throw new Error('请重新选择模型。')
  const connection = parseAssistantConnection(settings.connection, { requireModel: mode === 'custom' })
  if (!connection || containsAssistantSecret(connection.model)) {
    if (mode === 'custom') throw new Error('请填写不含凭证的有效本机 HTTP 地址和模型 ID。')
    return { mode, connection: { ...initial.connection, streaming: settings.connection?.streaming !== false } }
  }
  return { mode, connection }
}

export function readModelSettings(): ModelSettings {
  const disabled: ModelSettings = { mode: 'off', connection: { ...initial.connection } }
  if (assistantLocalOnly) return disabled
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? { ...initial, connection: { ...initial.connection } } : cleanSettings(JSON.parse(raw))
  } catch { return disabled } // 设置损坏不改用另一服务商。
}

export function saveModelSettings(settings: ModelSettings) {
  const safe = cleanSettings(settings)
  try { localStorage.setItem(key, JSON.stringify(safe)) }
  catch { throw new Error('浏览器存储不可用，设置未保存。') }
}

export interface AssistantCloudSettings {
  source: 'saved' | 'environment' | 'unavailable' | 'none'
  base: string
  model: string
  canSave: boolean
}

function readCloudStatus(data: unknown): AssistantCloudSettings | null {
  if (!data || typeof data !== 'object' || !('source' in data) || typeof data.source !== 'string' ||
      !['saved', 'environment', 'unavailable', 'none'].includes(data.source) || !('base' in data) || typeof data.base !== 'string' ||
      !('model' in data) || typeof data.model !== 'string') return null
  return { source: data.source as AssistantCloudSettings['source'], base: data.base, model: data.model, canSave: 'canSave' in data && data.canSave === true }
}

export async function updateAssistantCloudSettings(input: { base: string; model: string; apiKey?: string } | null, signal: AbortSignal) {
  if (assistantLocalOnly) throw new Error('此设备不提供模型设置。')
  if (input && (containsAssistantSecret(input.base) || containsAssistantSecret(input.model))) throw new Error('请从地址和模型 ID 中移除凭证。')
  const response = await fetch('/api/assistant/cloud-settings', input ? {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal,
    body: JSON.stringify({ base: input.base, model: input.model, apiKey: input.apiKey }),
  } : { method: 'DELETE', signal })
  const data = await response.json().catch(() => null)
  const cloud = readCloudStatus(data?.cloud)
  if (!response.ok || data?.ok !== true || !cloud) throw new Error(data?.error ?? '无法更新云端模型配置，请确认番账服务已更新。')
  return cloud
}

export async function getAssistantStatus(signal: AbortSignal) {
  if (assistantLocalOnly) throw new Error('此设备仅支持本地规则。')
  const response = await fetch('/api/assistant/status', { signal })
  if (!response.ok) throw new Error(response.status === 403 ? '模型设置仅在运行番账的电脑上可用' : '番账服务未提供模型接口')
  const data = await response.json()
  if (data?.ok !== true) throw new Error('番账服务未提供模型接口')
  return { configured: data.configured === true, model: typeof data.model === 'string' ? data.model : null, cloudModel: typeof data.cloudModel === 'string' ? data.cloudModel : null, cloud: readCloudStatus(data.cloud), modelUsage: data.modelUsage === true, appActions: data.appActions === true, imageInput: data.imageInput === true, imageMaxCount: data.imageInput === true ? (Number.isInteger(data.imageMaxCount) ? Math.min(assistantImageMaxCount, Math.max(1, data.imageMaxCount)) : 1) : 0, webSearchConfigured: data.webSearchConfigured === true }
}

export function assistantModelSelection(settings: ModelSettings, requireModel = true) {
  if (assistantLocalOnly || settings.mode === 'off') throw new Error('模型已关闭，仍可使用本地规则。')
  if (settings.mode === 'cloud') return { engine: 'cloud' as const }
  if (settings.mode === 'default') return {}
  const modelConfig = parseAssistantConnection(settings.connection, { requireModel })
  if (settings.mode !== 'custom' || !modelConfig || containsAssistantSecret(modelConfig.model)) throw new Error('本机模型配置无效，请重新选择。')
  return { modelConfig }
}

export async function checkModelConnection(route: 'models' | 'test', settings: ModelSettings, signal: AbortSignal, vision = false) {
  const { value: limits, error } = assistantBudgetState()
  if (error) throw new Error(error)
  const mode = settings.mode
  if (mode === 'off') throw new Error('模型已关闭。')
  checkAssistantBudget(limits, mode, emptyTurnUsage)
  const selection = assistantModelSelection(settings, route === 'test')
  const timeout = AbortSignal.timeout(limits.maxSeconds * 1000)
  const started = performance.now()
  let usage: ModelUsage | null = null, ok = false
  signal.throwIfAborted()
  try {
    const response = await fetch(`/api/assistant/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...selection, streaming: settings.connection.streaming, ...(vision && { vision: true }) }),
      redirect: 'error', signal: AbortSignal.any([signal, timeout]) })
    const data = await response.json().catch(() => null)
    usage = parseModelUsage(data?.usage)
    if (!response.ok || data?.ok !== true) throw new Error(data?.error ?? '无法检查模型，请确认番账服务已更新且模型正在运行')
    ok = true
    return data
  } catch (e) {
    if (timeout.aborted && !signal.aborted) throw new Error('测试已达到本机时长上限。')
    throw e
  } finally {
    if (route === 'test') saveBudgetReport({ mode, finishedAt: Date.now(), milliseconds: Math.round(performance.now() - started),
      outcome: ok ? '完成' : signal.aborted ? '已停止' : timeout.aborted ? '达到预算' : '失败', usage: addModelUsage(emptyTurnUsage, usage) })
  }
}

export type ModelUsage = { input: number; output: number; cached: number | null }
export type TurnUsage = { calls: number; reported: number; input: number; output: number; cacheInput: number; cached: number; cacheReports: number }
export const emptyTurnUsage: TurnUsage = { calls: 0, reported: 0, input: 0, output: 0, cacheInput: 0, cached: 0, cacheReports: 0 }

export function parseModelUsage(value: unknown): ModelUsage | null {
  if (!value || typeof value !== 'object') return null
  const { input, output, cached } = value as Partial<ModelUsage>
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  if (!count(input) || !count(output)) return null
  return { input, output, cached: count(cached) && cached <= input ? cached : null }
}

export function addModelUsage(total: TurnUsage, usage: ModelUsage | null): TurnUsage {
  const calls = total.calls + 1
  if (!usage) return { ...total, calls }
  return { calls, reported: total.reported + 1, input: total.input + usage.input, output: total.output + usage.output,
    cacheInput: total.cacheInput + (usage.cached === null ? 0 : usage.input), cached: total.cached + (usage.cached ?? 0),
    cacheReports: total.cacheReports + (usage.cached === null ? 0 : 1) }
}

export function modelCachePercentage(usage: Pick<TurnUsage, 'cacheInput' | 'cached'>) {
  return usage.cacheInput ? (usage.cached / usage.cacheInput * 100).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%' : null
}

export function formatModelCache(usage: Pick<TurnUsage, 'cacheInput' | 'cached' | 'cacheReports' | 'calls'>) {
  const percentage = modelCachePercentage(usage)
  if (percentage === null) return '缓存命中率未报告'
  return `输入缓存命中 ${percentage}（${usage.cached.toLocaleString('zh-CN')} / ${usage.cacheInput.toLocaleString('zh-CN')}）${usage.cacheReports < usage.calls ? ' · 部分调用' : ''}`
}

export type ModelProgress = { stage: 'connecting' | 'receiving' | 'validating'; model?: string }

export async function readAssistantResponse(response: Response, onProgress?: (update: ModelProgress) => void) {
  if (!response.headers.get('content-type')?.includes('application/x-ndjson') || !response.body) {
    return response.json().catch(() => null)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = '', bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 64 * 1024) throw new Error('模型响应过长，请重试')
      buffer += decoder.decode(value, { stream: true })
      let end: number
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (!line) continue
        const data = JSON.parse(line)
        if (data.type === 'result') return data
        if (data.type === 'error') throw Object.assign(new Error(typeof data.error === 'string' ? data.error : '模型解析失败'), { status: data.status, usage: data.usage })
        if (data.type === 'progress' && ['connecting', 'receiving', 'validating'].includes(data.stage)) {
          onProgress?.({ stage: data.stage, model: typeof data.model === 'string' ? data.model : undefined })
        }
      }
    }
    throw new Error('模型连接中断，未收到完整结果')
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
}
