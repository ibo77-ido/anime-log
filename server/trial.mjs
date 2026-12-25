const trialStatic = /^\/(?:index\.html|manifest\.webmanifest|apple-touch-icon\.png|icon-(?:192|512)\.png|assets\/[\w.-]+\.(?:js|css))?$/
const trialApi = new Set([
  '/api/health', '/api/bili/search', '/api/bgm/search', '/api/iqiyi/search',
  '/api/youku/show', '/api/tencent/search', '/api/tencent/show',
  '/api/bili/season', '/api/bgm/subject', '/api/bgm/tags', '/api/bgm/meta', '/api/img',
])

let windowStart = 0
let requests = 0
let active = 0

export function allowTrialRequest(req, res, url) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")

  if (req.method !== 'GET' || (!trialStatic.test(url.pathname) && !trialApi.has(url.pathname))) {
    return reject(res, 404, '试用版不开放这个入口')
  }
  if (trialApi.has(url.pathname) && url.pathname !== '/api/health') {
    if (url.search.length > 1500) return reject(res, 400, '请求参数过长')
    const now = Date.now()
    if (now - windowStart >= 60_000) {
      windowStart = now
      requests = 0
    }
    if (requests >= 400 || active >= 40) return reject(res, 429, '试用服务繁忙，请稍后重试')
    requests += 1
    active += 1
    res.once('close', () => { active -= 1 })
  }
  return true
}

function reject(res, status, error) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ ok: false, error }))
  return false
}
