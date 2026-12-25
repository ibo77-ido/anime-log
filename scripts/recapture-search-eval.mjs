import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Agent, fetch as fetchLocal } from 'undici'

const script = fileURLToPath(import.meta.url)
const logs = fileURLToPath(new URL('../logs/', import.meta.url))
const server = new URL('../server/index.mjs', import.meta.url)
const origins = ['https://bgmapi.anibt.net', 'https://api.bgmapi.com']
const delayMs = 750
const timeoutMs = 20_000
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const now = () => new Date().toISOString()

if (process.argv[2] === '--serve') {
  assert.ok(process.send)
  const allowed = new Set(JSON.parse(process.argv[3]))
  const active = new AsyncLocalStorage()
  const createServer = http.createServer
  http.createServer = (handle) => createServer((req, res) => {
    if (req.method !== 'GET' || !allowed.has(req.url)) return res.writeHead(404).end()
    const attempts = []
    res.once('close', () => process.send({ url: req.url, attempts }))
    active.run(attempts, () => handle(req, res))
  }).once('listening', function () {
    process.send({ port: this.address().port })
  })
  const fetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    const target = new URL(url)
    assert.ok(origins.includes(target.origin), 'Unexpected upstream')
    const attempt = { origin: target.origin, path: target.pathname, method: options?.method ?? 'GET', startedAt: now() }
    active.getStore().push(attempt)
    try {
      const response = await fetch(url, options)
      attempt.status = response.status
      attempt.responseOrigin = new URL(response.url).origin
      return response
    } catch (error) {
      attempt.error = { name: error.name, code: error.cause?.code ?? null }
      throw error
    } finally {
      attempt.endedAt = now()
    }
  }
  await import(server.href)
} else {
  const suffix = '20261203'
  const reportPath = process.argv[2] ?? join(logs, `search-eval-paired-scope-${suffix}.json`)
  const reportBytes = readFileSync(reportPath)
  const report = JSON.parse(reportBytes)
  const gaps = ({ rows }) => rows.flatMap(({ query, group, fixture, attempts }) => attempts
    .filter(({ outcome }) => outcome === '\u672a\u5f55\u5236').map(({ url }) => ({ query, group, fixture, url })))
  const missing = [...new Map([...gaps(report.before), ...gaps(report.after)].map((gap) => [`${gap.query}\n${gap.url}`, gap])).values()]
  assert.ok(missing.length && missing.length <= 40, 'Expected a small set of missing pages')
  assert.ok(missing.every(({ url }) => /^\/api\/bgm\/search\?kw=[^&]+(?:&typo=1)?$/.test(url)))
  const locked = Object.fromEntries(Object.entries(report.inputs).map(([fixture, hash]) =>
    [join(logs, `search-${fixture}-${suffix}.json`), hash]))
  locked[join(logs, `search-eval-engine-before-${suffix}.zip`)] = report.archiveHash
  locked[reportPath] = sha256(reportBytes)
  const checkLocks = () => Object.entries(locked).every(([path, hash]) => sha256(readFileSync(path)) === hash)
  assert.ok(checkLocks(), 'Locked input hash mismatch')
  const oldPages = Object.fromEntries(Object.keys(report.inputs).map((fixture) =>
    [fixture, JSON.parse(readFileSync(join(logs, `search-${fixture}-${suffix}.json`))).pages]))
  assert.ok(missing.every(({ fixture, url }) => !Object.hasOwn(oldPages[fixture], url)))

  const service = { entry: 'server/index.mjs', entrySha256: sha256(readFileSync(server)), origins, port: null,
    host: '127.0.0.1', catalog: false, inheritedProxyEnv: false, maxConcurrentLocalRequests: 1, delayMs, timeoutMs }
  const snapshot = { startedAt: now(), inputReportSha256: locked[reportPath], service,
    ...(report.cohort ? { previousSupplement: report.cohort } : {}),
    pairedWithLockedBatch: false, inventory: missing, records: [] }
  const scratch = mkdtempSync(join(logs, '.search-recapture-'))
  const child = fork(script, ['--serve', JSON.stringify(missing.map(({ url }) => url))], {
    cwd: scratch, execArgv: [], windowsHide: true, env: { HOST: service.host, PORT: '0', ANIME_LOG_BGM_API: origins[0],
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
  })
  const exited = new Promise((resolve) => child.once('close', resolve))
  const direct = new Agent()
  const traces = new Map()
  child.on('message', (message) => {
    if (message.url) traces.set(message.url, message.attempts)
  })
  try {
    const [{ port }] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(10_000) }),
      exited.then(() => { throw new Error('Isolated server exited before listening') }),
    ])
    assert.ok(Number.isInteger(port) && port > 0 && port !== 5273)
    service.port = port
    for (const gap of missing) {
      const { url } = gap
      const record = { ...gap, startedAt: now(), status: null, json: null }
      try {
        const response = await fetchLocal(`http://${service.host}:${port}${url}`, {
          dispatcher: direct, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        })
        record.status = response.status
        record.json = await response.json()
      } catch (error) {
        record.error = { name: error.name, code: error.cause?.code ?? null, message: error.message }
      }
      record.endedAt = now()
      await sleep(delayMs)
      record.upstream = traces.get(url) ?? null
      const { json } = record
      const valid = record.status === 200 && json?.ok === true && Array.isArray(json.items) && json.count === json.items.length &&
        json.items.every((item) => item.source === 'bgm' && Number.isSafeInteger(item.seasonId))
      record.count = valid ? json.count : null
      // Typo mode can return an empty page even when its upstream probes failed.
      record.outcome = !valid ? (record.status === null ? 'transport-error' : 'api-error')
        : !record.upstream?.some(({ status }) => status >= 200 && status < 300) || (url.endsWith('&typo=1') && !record.count)
          ? 'unverified' : record.count ? 'success' : 'success-empty'
      record.success = ['success', 'success-empty'].includes(record.outcome)
      record.otherLockedRecordings = Object.entries(oldPages).flatMap(([fixture, pages]) => {
        if (!Object.hasOwn(pages, url)) return []
        const page = pages[url]
        const body = page.json ?? page.j
        return [{ fixture, status: page.status ?? null, oldCount: body?.items?.length ?? null,
          sameBody: isDeepStrictEqual(body, json), sameOrderedIds: valid && Array.isArray(body?.items) &&
            isDeepStrictEqual(body.items.map((item) => item.seasonId), json.items.map((item) => item.seasonId)) }]
      })
      snapshot.records.push(record)
      console.log(`${snapshot.records.length}/${missing.length} ${record.outcome} ${record.status ?? '-'} ${record.count ?? '-'} ${gap.query}`)
    }
  } catch (error) {
    snapshot.runError = { name: error.name, message: error.message }
    process.exitCode = 1
  } finally {
    if (child.exitCode === null) child.kill()
    await exited
    await direct.destroy()
    rmdirSync(scratch)
  }
  snapshot.endedAt = now()
  snapshot.lockedInputsUnchanged = checkLocks()
  const out = join(logs, `search-eval-recapture-${snapshot.startedAt.replace(/[:.]/g, '-')}.json`)
  writeFileSync(out, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx' })
  console.log(out)
  assert.ok(snapshot.lockedInputsUnchanged, 'Locked inputs changed during capture')
}
