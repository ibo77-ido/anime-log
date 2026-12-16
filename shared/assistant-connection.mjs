export function parseAssistantConnection(value, { trusted = false, requireModel = true } = {}) {
  if (!value || typeof value.base !== 'string' || value.base.length > 200) return null
  const profile = value.profile ?? 'standard'
  if (!['qwen', 'standard'].includes(profile) || (value.streaming !== undefined && typeof value.streaming !== 'boolean')) return null
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  if ((requireModel && !model) || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)) return null
  try {
    const url = new URL(value.base.trim())
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      (trusted && /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(url.hostname))
    if (url.protocol !== 'http:' || !local || url.username || url.password || url.search || url.hash ||
        !/^\/(?:v1\/?)?$/.test(url.pathname)) return null
    return { base: url.origin + '/v1', model, profile, streaming: value.streaming !== false }
  } catch { return null }
}
