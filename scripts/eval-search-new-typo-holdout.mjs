import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fetch as fetchLocal } from 'undici'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const endpoint = /^\/api\/(bili|tencent)\/search\?kw=[^&]+$/
const nativeFetch = globalThis.fetch
const now = () => new Date().toISOString()

async function serve() {
  const active = new AsyncLocalStorage()
  const makeServer = http.createServer
  process.on('disconnect', () => process.exit(0))
  http.createServer = (handle) => makeServer((req, res) => {
    const id = req.headers['x-holdout-id']
    if (req.method !== 'GET' || !endpoint.test(req.url) || typeof id !== 'string') return res.writeHead(404).end()
    const upstream = []
    res.once('close', () => process.send?.({ id, upstream }))
    active.run(upstream, () => handle(req, res))
  }).once('listening', function () { process.send({ port: this.address().port }) })
  globalThis.fetch = async (url, options) => {
    const target = new URL(url)
    const entry = { host: target.host, path: target.pathname, method: options?.method ?? 'GET' }
    active.getStore().push(entry)
    const start = performance.now()
    try {
      const response = await nativeFetch(url, options)
      entry.status = response.status
      return response
    } catch (error) {
      entry.error = error.cause?.code ?? error.name
      throw error
    } finally {
      entry.ms = Math.round(performance.now() - start)
    }
  }
  await import('../server/index.mjs')
}

function sourceHash() {
  const hash = createHash('sha256')
  for (const dir of ['src/lib', 'server', 'shared']) {
    const base = join(root, dir)
    const files = readdirSync(base, { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile()).map((file) => join(file.parentPath, file.name)).sort()
    for (const file of files) hash.update(file.slice(root.length)).update('\0').update(readFileSync(file)).update('\0')
  }
  return hash.digest('hex')
}

async function run() {
  assert.equal(process.argv[2], '--live', '使用 --live 执行一次冻结样本实采')
  const labels = readFileSync(join(root, 'logs/search-new-typo-holdout-labels-20261203.json'))
  const labelHash = createHash('sha256').update(labels).digest('hex')
  assert.equal(labelHash, 'bdfe64b235653a26d2e402b65f35385c7f7bb6255c1f4865846c89f108cb0e5a')
  const { cases } = JSON.parse(labels)
  const out = join(root, 'logs/search-new-typo-holdout-live-20261203.jsonl')
  const engine = sourceHash()
  const scratch = mkdtempSync(join(tmpdir(), 'anime-log-typo-holdout-'))
  const traces = new Map()
  const running = new Map()
  let child, exited, vite, seq = 0
  try {
    child = fork(fileURLToPath(import.meta.url), ['--serve'], { cwd: scratch, execArgv: [], windowsHide: true,
      env: { HOST: '127.0.0.1', PORT: '0', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } })
    exited = once(child, 'close')
    child.on('message', ({ id, upstream }) => { if (id) traces.set(id, upstream) })
    const [{ port }] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(10000) }),
      exited.then(() => { throw new Error('隔离服务提前退出') })])
    assert.ok(port && port !== 5273)
    vite = await createServer({ root, configFile: false, envDir: false, mode: 'production', logLevel: 'silent',
      resolve: { alias: { '@': join(root, 'src') } }, server: { middlewareMode: true, hmr: false, watch: null } })
    const load = (name) => vite.ssrLoadModule(`/src/lib/${name}.ts`)
    const { looseQueries, searchSource, rankByRelevance } = await load('query')
    const { sourceItemKey } = await load('source')
    const { classify } = await load('importer')
    const { dedupeRemote } = await load('series')
    const { DEFAULT_ORDER } = await load('sourcePrefs')
    const { resetAllSources } = await load('sourceHealth')
    const describe = (item) => ({ id: sourceItemKey(item), title: item.title, probe: !!item.fromTypoProbe, page: item.pageUrl })
    writeFileSync(out, `${JSON.stringify({ startedAt: now(), labelHash, engine, port,
      scope: '匿名，环回临时端口，每条只访问待测源，源内串行' })}\n`, { flag: 'wx' })
    console.log(`隔离端口 ${port}，样本 ${cases.length} 条`)
    globalThis.fetch = async (url, { signal } = {}) => {
      const match = typeof url === 'string' && endpoint.exec(url)
      assert.ok(match && running.has(match[1]), '未计划的请求')
      const current = running.get(match[1])
      const term = new URL(url, 'http://127.0.0.1').searchParams.get('kw')
      const request = { term, id: String(++seq), probe: !current.variants.includes(term) }
      current.requests.push(request)
      const start = performance.now()
      try {
        const response = await fetchLocal(`http://127.0.0.1:${port}${url}`, {
          signal, headers: { 'x-holdout-id': request.id },
        })
        request.status = response.status
        request.body = await response.json()
        return Response.json(request.body, { status: request.status })
      } catch (error) {
        request.error = error.name
        throw error
      } finally {
        request.ms = Math.round(performance.now() - start)
      }
    }
    const collect = async (entry) => {
      resetAllSources()
      const current = { variants: looseQueries(entry.query).slice(0, 4), requests: [] }
      running.set(entry.source, current)
      const start = performance.now()
      const result = await searchSource(entry.source, entry.query, new AbortController().signal)
      const items = dedupeRemote(result.items)
      const ranked = rankByRelevance(items, entry.query).map(describe)
      const imported = classify(entry.query, items, null, DEFAULT_ORDER)
      const elapsedMs = Math.round(performance.now() - start)
      const limit = performance.now() + 1100
      while (current.requests.some(({ id }) => !traces.has(id)) && performance.now() < limit) await sleep(20)
      const requests = current.requests.map((request) => ({ ...request, upstream: traces.get(request.id) ?? null }))
      const complete = !result.error && requests.length > 0 && requests.every((r) => r.body?.ok && Array.isArray(r.body.items))
      const expectedHit = entry.expected !== null && ranked.some((item) => item.id === entry.expected)
      const picked = imported.picked ? describe(imported.picked) : null
      const row = { ...entry, ...current, requests, complete, expectedHit, elapsedMs, usedQuery: result.usedQuery,
        error: result.error, ranked, importStatus: imported.status, picked,
        importCandidates: imported.candidates.map(({ item, score }) => ({ ...describe(item), score })) }
      appendFileSync(out, `${JSON.stringify(row)}\n`, { flush: true })
      console.log(`${entry.id} ${entry.query} | ${complete ? '查完' : '未查完'} | 首位 ${ranked[0]?.title ?? '无'} | 勾选 ${picked?.title ?? '无'}` +
        ` | 请求 ${requests.length} 含补查 ${requests.filter((request) => request.probe).length}` +
        (result.error ? ` | ${result.error}` : ''))
    }
    const results = await Promise.allSettled([...Map.groupBy(cases, (entry) => entry.source).values()].map(async (entries) => {
      for (const entry of entries) {
        await collect(entry)
        if (entry !== entries.at(-1)) await sleep(750)
      }
    }))
    for (const result of results) if (result.status === 'rejected') throw result.reason
    assert.equal(sourceHash(), engine, '实采期间源码有变，不能当成同一版本')
    appendFileSync(out, `${JSON.stringify({ finishedAt: now(), engine })}\n`, { flush: true })
  } finally {
    globalThis.fetch = nativeFetch
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
    await exited
    await vite?.close()
    rmdirSync(scratch)
  }
}

await (process.argv[2] === '--serve' ? serve() : run())
