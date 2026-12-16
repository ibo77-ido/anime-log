import { assistantImageMaxCount } from '../../shared/assistant-image-limits.mjs'
import { parseAssistantConnection, type ModelConnection } from '../../shared/assistant-connection.mjs'
export type { ModelConnection } from '../../shared/assistant-connection.mjs'

export interface ModelSettings {
  mode: 'default' | 'custom' | 'cloud' | 'off'
  connection: ModelConnection
}

const key = 'anime-log-assistant-model-v1'
const initial: ModelSettings = { mode: 'default', connection: { base: 'http://127.0.0.1:8020/v1', model: '', profile: 'standard', streaming: true } }

export function readModelSettings(): ModelSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    const connection = saved?.connection
    if (['default', 'custom', 'cloud', 'off'].includes(saved?.mode) && typeof connection?.base === 'string' && typeof connection.model === 'string' &&
        ['standard', 'qwen'].includes(connection.profile) && typeof connection.streaming === 'boolean') return saved
  } catch { /* 旧数据或浏览器禁用存储仍可用服务端默认配置。 */ }
  return { ...initial, connection: { ...initial.connection } }
}

export function saveModelSettings(settings: ModelSettings) {
  const connection = settings.mode === 'custom' ? parseAssistantConnection(settings.connection) : settings.connection
  if (!connection) throw new Error('请填写有效的本机 HTTP 地址和模型 ID。')
  try { localStorage.setItem(key, JSON.stringify({ ...settings, connection })) }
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
  const response = await fetch('/api/assistant/cloud-settings', input ? {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  } : { method: 'DELETE', signal })
  const data = await response.json().catch(() => null)
  const cloud = readCloudStatus(data?.cloud)
  if (!response.ok || data?.ok !== true || !cloud) throw new Error(data?.error ?? '无法更新云端模型配置，请确认番账服务已更新。')
  return cloud
}

export async function getAssistantStatus(signal: AbortSignal) {
  const response = await fetch('/api/assistant/status', { signal })
  if (!response.ok) throw new Error(response.status === 403 ? '模型设置仅在运行番账的电脑上可用' : '番账服务未提供模型接口')
  const data = await response.json()
  if (data?.ok !== true) throw new Error('番账服务未提供模型接口')
  return { configured: data.configured === true, model: typeof data.model === 'string' ? data.model : null, cloudModel: typeof data.cloudModel === 'string' ? data.cloudModel : null, cloud: readCloudStatus(data.cloud), modelUsage: data.modelUsage === true, appActions: data.appActions === true, imageInput: data.imageInput === true, imageMaxCount: data.imageInput === true ? (Number.isInteger(data.imageMaxCount) ? Math.min(assistantImageMaxCount, Math.max(1, data.imageMaxCount)) : 1) : 0, webSearchConfigured: data.webSearchConfigured === true }
}

export function assistantModelSelection(settings: ModelSettings) {
  return settings.mode === 'custom' ? { modelConfig: settings.connection } : settings.mode === 'cloud' ? { engine: 'cloud' as const } : {}
}

export async function checkModelConnection(route: 'models' | 'test', settings: ModelSettings, signal: AbortSignal, vision = false) {
  const response = await fetch(`/api/assistant/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...assistantModelSelection(settings), streaming: settings.connection.streaming, ...(vision && { vision: true }) }), signal })
  const data = await response.json().catch(() => null)
  if (!response.ok || data?.ok !== true) throw new Error(data?.error ?? '无法检查模型，请确认番账服务已更新且模型正在运行')
  return data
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
