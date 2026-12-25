import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { Agent, fetch as fetchLocal } from 'undici'
import { createServer } from 'vite'

const script = fileURLToPath(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const path = /^\/api\/(bili|tencent|iqiyi|bgm)\/search\?kw=[^&]+(?:&typo=1)?$/
const now = () => new Date().toISOString()

if (process.argv[2] === '--serve') {
  const active = new AsyncLocalStorage()
  const makeServer = http.createServer
  process.on('disconnect', () => process.exit(0))
  http.createServer = (handle) => makeServer((req, res) => {
    const id = req.headers['x-search-eval']
    if (req.method !== 'GET' || !path.test(req.url) || typeof id !== 'string') return res.writeHead(404).end()
    const attempts = []
    res.once('close', () => process.send?.({ id, attempts }))
    active.run(attempts, () => handle(req, res))
  }).once('listening', function () { process.send({ port: this.address().port }) })
  const nativeFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    const target = new URL(url)
    const attempt = { host: target.hostname, path: target.pathname, method: options?.method ?? 'GET' }
    active.getStore().push(attempt)
    try {
      const res = await nativeFetch(url, options)
      attempt.status = res.status
      return res
    } catch (error) {
      attempt.error = error.cause?.code ?? error.name
      throw error
    }
  }
  await import(new URL('../server/index.mjs', import.meta.url))
} else {
  const { values } = parseArgs({ options: {
    replay: { type: 'boolean' }, 'replay-current': { type: 'boolean' }, out: { type: 'string' },
  } })
  const currentReplay = values['replay-current'] ?? false
  const replay = currentReplay || (values.replay ?? false)
  assert.ok(!(currentReplay && values.replay), '不能同时选择两种回放模式')
  const outputName = values.out ?? 'search-independent-holdout-live-20261203.jsonl'
  assert.match(outputName, /^search-independent-holdout-[a-z0-9-]+\.jsonl$/)
  const labels = readFileSync(join(root, 'logs/search-independent-holdout-labels-20261203.json'))
  const out = join(root, 'logs', outputName)
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const frozen = hash(labels)
  assert.equal(frozen, 'f89fcd4891785ae94221cba43b56c22a7f435e18b378b041899f001d297bab89', '冻结名单有变更')
  const { cases } = JSON.parse(labels)
  function engineHash() {
    const fingerprint = createHash('sha256')
    for (const dir of ['src/lib', 'server', 'shared']) {
      for (const file of readdirSync(join(root, dir), { withFileTypes: true, recursive: true }).filter((x) => x.isFile())
        .map((x) => join(x.parentPath, x.name)).sort()) {
        fingerprint.update(file.slice(root.length)).update('\0').update(readFileSync(file)).update('\0')
      }
    }
    return fingerprint.digest('hex')
  }
  const engine = engineHash()
  if (!existsSync(out)) {
    assert.ok(!replay, '没有实采日志可供回放')
    writeFileSync(out, `${JSON.stringify({ startedAt: now(), frozen, engine, network: '匿名、无代理环境变量/无索引；系统网络策略不变；每条重置源熔断' })}\n`, { flag: 'wx', flush: true })
  }
  const recording = readFileSync(out, 'utf8')
  const [header, ...rows] = recording.trimEnd().split('\n').map((line) => JSON.parse(line))
  assert.equal(header.frozen, frozen)
  if (currentReplay) {
    console.log('当前客户端回放原录制响应（不运行服务端或访问上游）：')
    console.log(JSON.stringify({ recordedEngine: header.engine, currentEngine: engine, recordingSha256: hash(recording), sameHash: header.engine === engine }))
  } else {
    assert.equal(header.engine, engine, '源代码与本次实采不一致；只比较旧响应请用 --replay-current')
  }
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, '日志包含重复条目')
  for (const row of rows) assert.equal(cases.find((x) => x.id === row.id)?.query, row.query)
  const pending = cases.filter((entry) => !rows.some((r) => r.id === entry.id))
  const liveFetch = globalThis.fetch
  const traces = new Map()
  const session = now()
  let attempts, missing, old, unexpected, child, exited, scratch, vite, agent, port
  let ordinal = 0
  try {
    if (!replay && pending.length) {
      scratch = mkdtempSync(join(tmpdir(), 'anime-log-search-holdout-'))
      child = fork(script, ['--serve'], { cwd: scratch, execArgv: [], windowsHide: true,
        env: { HOST: '127.0.0.1', PORT: '0', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } })
      exited = once(child, 'close')
      child.on('message', ({ id, attempts }) => { if (id) traces.set(id, attempts) })
      ;[{ port }] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(10000) }),
        exited.then(() => { throw new Error('隔离服务在监听前退出') })])
      assert.ok(port && port !== 5273)
      agent = new Agent()
      console.log(`隔离服务 ${port}；已完成 ${rows.length}/${cases.length}；逐条追加到 ${out}`)
    }
    if (replay || pending.length) {
      vite = await createServer({ root, configFile: false, envDir: false, mode: 'production', logLevel: 'silent',
        resolve: { alias: { '@': join(root, 'src') } }, server: { middlewareMode: true, hmr: false, watch: null } })
      const load = (name) => vite.ssrLoadModule(`/src/lib/${name}.ts`)
      const { searchSource, rankByRelevance, SEARCH_SOURCES } = await load('query')
      const { classify } = await load('importer')
      const { dedupeRemote } = await load('series')
      const { sourceItemKey } = await load('source')
      const { resetAllSources } = await load('sourceHealth')
      const { DEFAULT_ORDER } = await load('sourcePrefs')
      globalThis.fetch = async (url, { signal } = {}) => {
        if (typeof url !== 'string' || !path.test(url)) {
          unexpected = String(url)
          throw new Error('非搜索请求')
        }
        if (replay) {
          const page = old.get(url)?.shift()
          if (!page) { missing.push(url); throw new DOMException('缺录', 'UnrecordedPage') }
          attempts.push(page)
          if (page.error) throw new DOMException(page.error, page.error)
          return Response.json(page.body, { status: page.status })
        }
        const requestId = String(++ordinal)
        const page = { url, requestId }
        attempts.push(page)
        const begin = performance.now()
        try {
          const reply = await fetchLocal(`http://127.0.0.1:${port}${url}`, {
            signal, dispatcher: agent, headers: { 'x-search-eval': requestId },
          })
          page.status = reply.status
          page.body = await reply.json()
          return Response.json(page.body, { status: reply.status })
        } catch (error) {
          page.error = error.name
          throw error
        } finally {
          page.ms = Math.round(performance.now() - begin)
        }
      }
      async function run(entry) {
        attempts = []
        missing = []
        unexpected = null
        resetAllSources()
        const begin = performance.now()
        const signal = new AbortController().signal
        const res = await Promise.all(SEARCH_SOURCES.map((source) => searchSource(source, entry.query, signal)))
        assert.equal(unexpected, null, '未计划或未录制的请求')
        const source = Object.fromEntries(SEARCH_SOURCES.map((key, i) => [key, { error: res[i].error,
          partial: !!res[i].partialTimeout, usedQuery: res[i].usedQuery, ids: res[i].items.map(sourceItemKey) }]))
        const candidates = dedupeRemote(res.flatMap((r) => r.items))
        const ranked = rankByRelevance(candidates, entry.query).map((x) => ({
          id: sourceItemKey(x), title: x.title, year: x.yearSeason ?? null, original: x.originalTitle ?? null,
          total: x.totalEps ?? null, aired: x.airedEps ?? null, url: x.pageUrl ?? null,
        }))
        const row = classify(entry.query, candidates, null, DEFAULT_ORDER)
        return { id: entry.id, query: entry.query, source, ranked, picked: row.picked && !row.excluded ? sourceItemKey(row.picked) : null,
          status: row.status, ms: Math.round(performance.now() - begin) }
      }
      if (replay) {
        // 四源并发的全局到达顺序不稳定，只比每源内部的请求顺序。
        const trajectory = (pages) => SEARCH_SOURCES.map((source) => pages.filter(({ url }) =>
          url.startsWith(`/api/${source}/`)).map(({ url }) => url))
        const counts = { 一致: 0, 有变化: 0, 缺录不可比: 0 }
        for (const { attempts: pages, ms, session, ...expected } of rows) {
          old = Map.groupBy(pages, (page) => page.url)
          const { ms: ignored, ...result } = await run(expected)
          if (!currentReplay) {
            assert.deepEqual(missing, [], expected.query)
            assert.deepEqual(result, expected, expected.query)
            assert.deepEqual(trajectory(attempts), trajectory(pages), expected.query)
            continue
          }
          const changes = Object.keys(expected).filter((key) => !isDeepStrictEqual(result[key], expected[key]))
          if (!isDeepStrictEqual(trajectory(attempts), trajectory(pages))) changes.push('请求轨迹')
          const verdict = missing.length ? '缺录不可比' : changes.length ? '有变化' : '一致'
          counts[verdict] += 1
          const detail = missing.length ? `；缺录 ${missing.map(decodeURIComponent).join('、')}` :
            changes.length ? `；变化 ${changes.join('、')}；首位 ${expected.ranked[0]?.id ?? '-'} → ${result.ranked[0]?.id ?? '-'}；勾选 ${expected.picked ?? '-'} → ${result.picked ?? '-'}` : ''
          console.log(`${expected.id} ${expected.query}：${verdict}；请求 原 ${pages.length} / 回放 ${attempts.length}（缺录 ${missing.length}）${detail}`)
        }
        assert.equal(engineHash(), engine, '回放期间源码发生变化，本次输出不可作结论')
        if (currentReplay) console.log('当前客户端对照：', JSON.stringify(counts))
        else console.log(`同哈希离线回放一致：${rows.length}/${cases.length} 条，${rows.flatMap((r) => r.attempts).length} 次请求`)
      } else {
        for (const entry of pending) {
          const row = await run(entry)
          const deadline = performance.now() + 1200
          while (attempts.some((x) => !traces.has(x.requestId)) && performance.now() < deadline) await sleep(25)
          row.attempts = attempts.map((page) => ({ ...page, upstream: traces.get(page.requestId) ?? null }))
          row.session = session
          appendFileSync(out, `${JSON.stringify(row)}\n`, { flush: true })
          rows.push(row)
          console.log(`${rows.length}/${cases.length} ${entry.id} ${entry.query} ｜ 首位 ${row.ranked[0]?.id ?? '-'} ｜ 勾选 ${row.picked ?? '-'} ｜ 请求 ${attempts.length}`)
          if (entry !== pending.at(-1)) await sleep(500)
        }
      }
    }
  } finally {
    globalThis.fetch = liveFetch
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
    await exited
    await agent?.destroy()
    await vite?.close()
    if (scratch) rmdirSync(scratch)
  }
  const positives = rows.filter((r) => cases.find((e) => e.id === r.id).expected)
  const expectedId = (r) => cases.find((e) => e.id === r.id).expected
  const pages = rows.flatMap((r) => r.attempts)
  if (currentReplay) console.log('以下为原始实采统计，不是回放联网结果：')
  console.log(JSON.stringify({ collected: rows.length, total: cases.length, positives: positives.length,
    strictRecall: positives.filter((r) => r.ranked.some((x) => x.id === expectedId(r))).length,
    strictTop1: positives.filter((r) => r.ranked[0]?.id === expectedId(r)).length,
    checked: rows.filter((r) => r.picked).length, strictChecked: positives.filter((r) => r.picked === expectedId(r)).length,
    negativeChecked: rows.filter((r) => !expectedId(r) && r.picked).length,
    requests: pages.length, upstreamFetch: pages.reduce((n, p) => n + (p.upstream?.length ?? 0), 0),
    upstreamUnobserved: pages.filter((p) => p.upstream === null).length }, null, 2))
}
