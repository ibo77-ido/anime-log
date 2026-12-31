import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { writeFileSync, mkdirSync } from 'node:fs'
import { probes } from './cases.mjs'

// 主动执行时只查固定公开样本。单源串行，不重试，不跟随重定向，不携带本机凭据。
export async function check(probe, request = fetch) {
  const type = { 小说: [1], 漫画: [1], 电影: [2, 6] }[probe.kind] ?? [6]
  const start = performance.now()
  const done = (state, details = {}) => ({ ...probe, state, ms: Math.round(performance.now() - start), ...details })
  try {
    const response = await request('https://api.bgm.tv/v0/search/subjects?limit=10', {
      method: 'POST', signal: AbortSignal.timeout(5000), redirect: 'manual', credentials: 'omit',
      headers: { 'User-Agent': 'ibo77-ido/anime-log/0.4.0-rc.2 (https://github.com/ibo77-ido/anime-log)',
        'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ keyword: probe.query, filter: { type, nsfw: false } }),
    })
    const http = response.status
    if (http !== 200) {
      await response.body?.cancel()
      return done([401, 403, 429].includes(http) ? 'blocked' : 'http', { http })
    }
    const text = await response.text()
    if (/验证码|安全验证|访问异常|just a moment|captcha/i.test(text.slice(0, 2000)) && !text.trimStart().startsWith('{')) return done('blocked', { http })
    let data
    try { data = JSON.parse(text) } catch { return done('invalid', { http }) }
    if (!Array.isArray(data?.data) || data.error || (data.code != null && ![0, 200].includes(data.code)) || data.data.some(item => !Number.isSafeInteger(item?.id) || item.id < 1 ||
        !type.includes(item.type) || item.nsfw === true || ![item.name, item.name_cn].some(s => typeof s === 'string' && s.trim()))) return done('invalid', { http })
    const ids = data.data.slice(0, 10).map(item => String(item.id))
    const rank = ids.indexOf(probe.target) + 1
    return done(ids.length ? 'ok' : 'empty', { http, ids, rank: probe.target ? rank || null : null })
  } catch (e) {
    return done(e.name === 'TimeoutError' ? 'timeout' : 'network', { code: e.cause?.code })
  }
}
export async function runChecks(lookup = check, pause = wait) {
  const results = []
  let stopped = false, failures = 0
  for (const probe of probes) {
    if (stopped) { results.push({ ...probe, state: 'not-run' }); continue }
    if (results.length) await pause(1500)
    const row = await lookup(probe)
    results.push(row)
    failures = ['ok', 'empty'].includes(row.state) ? 0 : failures + 1
    stopped = row.state === 'blocked' || row.state === 'invalid' || failures >= 2
  }
  return results
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' } } })
  if (!values.live) console.log('未联网。显式传入 --live 才会访问 Bangumi（6 个公开原词，另测 1 个别名）。')
  else {
    const started = new Date().toISOString()
    const results = await runChecks()
    console.table(results.map(({ kind, query, state, ms, rank, target, code, http, alias }) => ({ kind, query, state, ms, status: code ?? http, rank: !target ? '未标 ID' : rank, alias: !!alias })))
    mkdirSync('logs/media-lab', { recursive: true })
    const path = `logs/media-lab/bgm-${started.replace(/[:.]/g, '-')}.json`
    writeFileSync(path, JSON.stringify({ started, platform: process.platform, runtime: process.version, results }, null, 2), { flag: 'wx' })
    console.log('单机源站观察，非产品验收：', path)
    if (results.some(row => !['ok', 'empty'].includes(row.state))) process.exitCode = 1
  }
}
