class ProviderError extends Error {
  constructor(message) { super(message); this.status = 502 }
}

function checkResponse(response, purpose, cloud = false) {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new ProviderError(`${cloud ? '云端模型服务' : '本地服务'}无法${purpose}（HTTP ${response.status}）`)
  }
}

async function readJson(response, limit) {
  const reader = response.body?.getReader()
  if (!reader) throw new ProviderError('本地服务未返回内容')
  const decoder = new TextDecoder()
  let text = '', bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return JSON.parse(text + decoder.decode())
      bytes += value.byteLength
      if (bytes > limit) throw new ProviderError('本地服务响应过大')
      text += decoder.decode(value, { stream: true })
    }
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
}

function checkFinish(reason) {
  if (reason === 'length') throw new ProviderError('模型输出不完整')
  if (reason && reason !== 'stop') throw new ProviderError('模型没有完成结构化解析')
}

export function normalizeModelUsage(raw) {
  const nonnegative = n => Number.isSafeInteger(n) && n >= 0
  const input = raw?.prompt_tokens
  const output = raw?.completion_tokens
  if (!nonnegative(input) || !nonnegative(output)) return null
  const hit = raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens
  const miss = raw.prompt_cache_miss_tokens
  const cached = nonnegative(hit) && hit <= input && (miss === undefined || nonnegative(miss) && miss === input - hit) ? hit : null
  return { input, output, cached }
}

async function readCompletionStream(response, onProgress, onUsage) {
  const reader = response.body?.getReader()
  if (!reader) throw new ProviderError('本地模型没有返回响应流')
  const decoder = new TextDecoder()
  let buffer = '', raw = '', event = [], bytes = 0, finished = false, terminal = false, reportedAt = 0, finishReason, usage
  function line(value) {
    if (value.startsWith('data:')) event.push(value.slice(5).replace(/^ /, ''))
    if (value !== '' || !event.length || terminal) return
    const payload = event.join('\n')
    event = []
    if (payload === '[DONE]') { terminal = true; return }
    const data = JSON.parse(payload)
    if (data.error) throw new ProviderError('模型服务返回流式错误')
    usage = normalizeModelUsage(data.usage) ?? usage
    const choice = data.choices?.[0]
    if (choice?.finish_reason) { finishReason = choice.finish_reason; finished = true }
    const part = choice?.delta?.content
    if (typeof part === 'string' && part) {
      raw += part
      if (raw.length > 8192) throw new ProviderError('本地模型输出过长')
      if (Date.now() - reportedAt >= 80) {
        onProgress({ stage: 'receiving' })
        reportedAt = Date.now()
      }
    }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) { buffer += decoder.decode(); break }
      bytes += value.byteLength
      if (bytes > 256 * 1024) throw new ProviderError('本地模型响应过大')
      buffer += decoder.decode(value, { stream: true })
      let end
      while (!terminal && (end = buffer.indexOf('\n')) !== -1) {
        line(buffer.slice(0, end).replace(/\r$/, ''))
        buffer = buffer.slice(end + 1)
      }
      if (terminal) break
    }
    if (!terminal && buffer) line(buffer.replace(/\r$/, ''))
    if (!terminal) line('')
    if (usage) onUsage?.(usage)
    checkFinish(finishReason)
    if (!finished && !terminal) throw new ProviderError('本地模型响应流提前断开')
    if (!raw.trim()) throw new ProviderError('模型没有返回可用结果')
    return raw
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
}

export async function listChatModels(config, signal, fetchLocal = fetch) {
  const response = await fetchLocal(`${config.base}/models`, { redirect: 'error', signal })
  checkResponse(response, '读取模型列表')
  const body = await readJson(response, 512 * 1024)
  if (!Array.isArray(body?.data)) throw new ProviderError('本地服务的模型列表格式不受支持')
  return [...new Set(body.data.map(item => item?.id).filter(id => typeof id === 'string' && id.length > 0 && id.length <= 200))].slice(0, 100)
}

/** 传输适配层不执行动作；流中的原始文本只留在服务端，完整结果再进入业务校验。 */
export function createChatCompletionProvider(config, fetchLocal = fetch) {
  if (!config?.model) return null
  const deepseek = !!config.apiKey && new URL(config.base).hostname === 'api.deepseek.com'
  async function generate(instruction, text, signal, schema, onProgress, { maxTokens = 240, onUsage, dialogue = false, image, images } = {}) {
    const attachments = images ?? (image ? [image] : [])
    const stream = !!onProgress && config.streaming !== false
    const upstreamOptions = config.profile === 'qwen' ? { chat_template_kwargs: { enable_thinking: false } } : {}
    const response = await fetchLocal(`${config.base}/chat/completions`, {
      method: 'POST', redirect: 'error', signal, headers: { 'content-type': 'application/json', ...(config.apiKey && { Authorization: `Bearer ${config.apiKey}` }) },
      body: JSON.stringify({ model: config.model, stream, temperature: 0, max_tokens: maxTokens,
        ...upstreamOptions,
        ...(deepseek && dialogue && config.model === 'deepseek-flash' ? { thinking: { type: 'disabled' } } : {}),
        ...(deepseek && stream ? { stream_options: { include_usage: true } } : {}),
        messages: [{ role: 'system', content: instruction }, { role: 'user', content: attachments.length ? [{ type: 'text', text }, ...attachments.map(url => ({ type: 'image_url', image_url: { url } }))] : text }],
        // Cloud JSON mode does not assume that the endpoint accepts the registry's union schema.
        // The same local action validator still gates every result.
        response_format: config.responseFormat === 'json_object' ? { type: 'json_object' }
          : { type: 'json_schema', json_schema: { name: 'anime_log_intent', strict: true, schema } },
      }),
    })
    checkResponse(response, '完成模型请求', !!config.apiKey)
    if (stream && response.headers.get('content-type')?.includes('text/event-stream')) return readCompletionStream(response, onProgress, onUsage)
    const data = await readJson(response, 128 * 1024)
    if (!data || data.error) throw new ProviderError('模型服务返回错误，未执行工具')
    const usage = normalizeModelUsage(data.usage)
    if (usage) onUsage?.(usage)
    const choice = data.choices?.[0]
    checkFinish(choice?.finish_reason)
    const result = choice?.message?.content
    if (typeof result !== 'string' || !result.trim() || result.length > 8192) throw new ProviderError('模型没有返回可用结果')
    return result
  }
  return { model: config.model, generate }
}
