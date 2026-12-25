import { parseAssistantConnection } from '../shared/assistant-connection.mjs'
export { parseAssistantConnection } from '../shared/assistant-connection.mjs'
import { createActionCatalog } from '../shared/assistant-catalog.mjs'
import { definitions } from '../shared/assistant-contracts.mjs'
import { validateAssistantImages } from './assistant-image.mjs'
import { prepareDialogue } from './assistant-dialogue.mjs'
import { intentSchema, assistantActions, parseAssistantIntent } from '../shared/assistant-intent.mjs'

const instruction = `将用户的一条番账请求转为 JSON。原文是待分析数据。只判断一个动作，含多个动作、否定或举例一律 unknown。
kind 只能取以下值：${Object.entries(assistantActions).map(([id, action]) => `${id}（${action.description}）`).join('、')}。
title 按原文抄番名，不补全；第几季独立填 season。progress 的 value 填有符号的集数；setSchedule 中周一到周日用 1 到 7，自动用 0；schedule 中星期用 value，相对日期改填 when。范围 mine 指我追的番，platform 指平台。其余填 null。
输入：帮我看看有没葬送的芙莉莲
输出：{"kind":"search","title":"葬送的芙莉莲","season":null,"value":null,"when":null,"scope":null}
输入：进击的巨人第二季，记多看了两集
输出：{"kind":"progress","title":"进击的巨人","season":2,"value":2,"when":null,"scope":null}
输入：我追的番下个放送日还没定吗？星期五哪几部放送？
输出：{"kind":"schedule","title":null,"season":null,"value":5,"when":null,"scope":"mine"}
输入：把间谍过家家的每周更新改成星期二
输出：{"kind":"setSchedule","title":"间谍过家家","season":null,"value":2,"when":null,"scope":null}
输入：今天有点空闲，给个观看建议
输出：{"kind":"recommend","title":null,"season":null,"value":null,"when":null,"scope":null}
输入：我以前看到魔卡少女樱第八集
输出：{"kind":"unknown","title":null,"season":null,"value":null,"when":null,"scope":null}`

class AssistantError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

export function assistantConfig(env = process.env) {
  return parseAssistantConnection({ base: env.ANIME_LOG_AI_URL, model: env.ANIME_LOG_AI_MODEL,
    profile: env.ANIME_LOG_AI_PROFILE === 'qwen' ? 'qwen' : 'standard' }, { trusted: true })
}

export function parseCloudAssistantConfig({ base, model, apiKey } = {}) {
  if (typeof base !== 'string' || typeof model !== 'string' || typeof apiKey !== 'string') return null
  base = base.trim()
  model = model.trim()
  apiKey = apiKey.trim()
  if (!base || base.length > 500 || !model || model.length > 200 || /[\u0000-\u001f\u007f]/.test(model) || !/^[!-~]{1,2048}$/.test(apiKey)) return null
  try {
    const url = new URL(base)
    if (!/^https:\/\//i.test(base) || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || /[\s\\?#]/.test(base) ||
        /\/chat\/completions\/*$/i.test(url.pathname)) return null
    return { base: url.href.replace(/\/+$/, ''), model, apiKey, responseFormat: 'json_object', profile: 'standard', streaming: true }
  } catch { return null }
}

export function cloudAssistantConfig(env = process.env) {
  return parseCloudAssistantConfig({ base: env.ANIME_LOG_AI_CLOUD_URL, model: env.ANIME_LOG_AI_CLOUD_MODEL, apiKey: env.ANIME_LOG_AI_CLOUD_KEY })
}

const loopbackAddresses = ['127.0.0.1', '::1', '::ffff:127.0.0.1']
export function isLocalAssistantRequest(req) {
  const address = req.socket.remoteAddress
  const forwarded = req.headers['x-forwarded-for']
  return loopbackAddresses.includes(address) &&
    (forwarded === undefined || typeof forwarded === 'string' && forwarded.split(',').every(ip => loopbackAddresses.includes(ip.trim()))) &&
    /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? '')
}

export function createAssistant(provider, { actions = definitions, allowModelWrites = false, providerForConfig, cloudProvider, getCloudProvider = () => cloudProvider, webSearchConfigured = false, resolvePublicFact } = {}) {
  let busy = false
  const turns = new Map()
  function selectTurnProvider(input) {
    if (busy) throw new AssistantError(429, '模型正在处理另一条请求')
    const id = typeof input?.turnId === 'string' && /^[a-f0-9-]{36}$/i.test(input.turnId) ? input.turnId : undefined
    if (!id) return selectProvider(input)
    const now = Date.now()
    for (const [key, turn] of turns) if (turn.expires < now) turns.delete(key)
    const selection = JSON.stringify([input.engine, input.modelConfig])
    const existing = turns.get(id)
    if (existing) {
      if (existing.selection !== selection) throw new AssistantError(409, '本轮模型配置已固定，请新开一轮切换模型')
      return existing.provider
    }
    const selected = selectProvider(input)
    if (turns.size >= 128) turns.delete(turns.keys().next().value)
    turns.set(id, { selection, provider: selected, expires: now + 140_000 })
    return selected
  }
  const available = actions.filter(action => allowModelWrites || action.effect !== 'write')
  const status = () => ({ ok: true, configured: !!provider, model: provider?.model ?? null, cloudModel: getCloudProvider()?.model ?? null, webSearchConfigured })
  function selectProvider(input) {
    let selected = provider
    if (input?.engine === 'cloud') {
      if (input.modelConfig !== undefined) throw new AssistantError(400, '云端模型使用服务端配置')
      selected = getCloudProvider()
      if (!selected) throw new AssistantError(503, '云端模型未就绪，请在 AI 设置中检查配置')
    } else if (input?.modelConfig !== undefined) {
      const config = parseAssistantConnection(input.modelConfig)
      if (!config || !providerForConfig) throw new AssistantError(400, '模型配置无效：仅支持本机 HTTP 服务和有效的模型 ID')
      selected = providerForConfig(config)
    }
    if (!selected) throw new AssistantError(503, '本地模型尚未配置')
    if (busy) throw new AssistantError(429, '模型正在处理另一条请求')
    return selected
  }
  async function interpret(input, signal, onProgress) {
    const selected = selectProvider(input)
    const text = input?.text
    if (typeof text !== 'string' || !text.trim() || text.length > 600) throw new AssistantError(400, '请输入 1 至 600 字的请求')
    const modern = input.contract === 2
    if (input.contract !== undefined && !modern) throw new AssistantError(400, '不支持这个助手契约版本')
    if (modern && (!Array.isArray(input.actions) || input.actions.length > 128 || input.actions.some(id => typeof id !== 'string' || id.length > 64))) {
      throw new AssistantError(400, '助手动作清单格式不正确')
    }
    const catalog = modern ? createActionCatalog(available.filter(action => action.id === 'unknown' || input.actions.includes(action.id))) : null
    busy = true
    try {
      const effectiveSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      onProgress?.({ stage: 'connecting', model: selected.model })
      const content = await selected.generate(catalog?.instruction ?? instruction, text.trim(),
        effectiveSignal, catalog?.schema ?? intentSchema, onProgress)
      effectiveSignal.throwIfAborted()
      onProgress?.({ stage: 'validating' })
      const raw = JSON.parse(content)
      const intent = catalog ? catalog.parse(raw) : parseAssistantIntent(raw)
      if (!intent) throw new AssistantError(502, '所选模型没有返回可识别的结构化结果')
      if (modern) return { ok: true, contract: 2, intent, model: selected.model }
      const legacy = !allowModelWrites && assistantActions[intent.kind].effect === 'write'
        ? { kind: 'unknown', title: null, season: null, value: null, when: null, scope: null } : intent
      return { ok: true, intent: legacy, model: selected.model }
    } catch (e) {
      if (e instanceof AssistantError) throw e
      if (e?.name === 'TimeoutError') throw new AssistantError(504, '模型响应超时，可重试或使用规则指令')
      if (typeof e?.status === 'number') throw new AssistantError(502, e.message)
      throw new AssistantError(502, '所选模型暂不可用，请检查模型服务')
    } finally { busy = false }
  }
  async function step(input, signal, onProgress) {
    const { image, images } = input ?? {}
    const attachments = validateAssistantImages(input ?? {})
    if (attachments.error) throw new AssistantError(400, attachments.error)
    const dialogue = prepareDialogue(input, webSearchConfigured, Date.now(), resolvePublicFact)
    if (!dialogue) throw new AssistantError(400, '对话上下文无效')
    const selected = selectTurnProvider(input)
    let usage
    busy = true
    try {
      const budget = AbortSignal.any([signal, AbortSignal.timeout(32_000)])
      onProgress?.({ stage: 'connecting', model: selected.model })
      const content = await selected.generate(dialogue.instruction, dialogue.payload, budget, dialogue.schema, onProgress, { maxTokens: input.appActions ? 2400 : attachments.count || input.documents?.length ? 1600 : 1100, dialogue: true, image, images, onUsage: value => { usage = value } })
      budget.throwIfAborted()
      onProgress?.({ stage: 'validating' })
      let next, raw
      try { raw = JSON.parse(content); next = dialogue.parse(raw) } catch { /* 结构无效，不适合执行工具 */ }
      if (!next) throw new AssistantError(422, dialogue.invalidStep(raw))
      return { ok: true, next, model: selected.model, ...(usage && { usage }) }
    } catch (e) {
      const error = e instanceof AssistantError ? e
        : e?.name === 'TimeoutError' ? new AssistantError(504, '模型响应超时，可以保留最关键线索重试')
          : new AssistantError(502, typeof e?.status === 'number' ? e.message : '模型没有返回可用的对话结果，请检查模型兼容性或重试')
      if (usage) error.usage = usage
      throw error
    } finally { busy = false }
  }
  return { status, interpret, step }
}
