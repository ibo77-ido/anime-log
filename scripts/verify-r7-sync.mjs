/**
 * node scripts/verify-r7-sync.mjs  （可通过 PLAYWRIGHT_MODULE 指向已安装的 Playwright）
 * 两个 Chromium 临时资料目录 + 真实同步模块、Dexie、Node API。不启动 App 或自动轮询，
 * 不模拟响应，不使用现成服务、.env、dist 或个人口令。独立读 IndexedDB 核对九表。
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { withMediaServer } from './media-lab/service.mjs'
import { snapshot, snapshotTables } from './r7-browser.mjs'
import { journalKeys, checkedJournal } from '../shared/journal.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const stores = [...new Set([...snapshotTables, 'graves'])]
const key = 'isolated-' + randomUUID()
const filename = `logs/r7/sync-${Date.now()}-${process.pid}.json`
const report = {
  started: new Date().toISOString(), status: 'running', node: process.version,
  scope: '临时 Chromium A/B：Vite 直调产品持久层、手动同步和撤销；真实回环 HTTP，独立原生 IndexedDB 对账',
  excluded: ['App UI 与自动轮询', '产品手动同步不发 since>0 增量', '真机、常驻服务、公网、dist'],
  steps: [], http: [], errors: [], cleaned: false,
}
const format = e => String(e?.stack ?? e).replaceAll(key, '[测试口令]').slice(0, 3000)
const counts = rows => Object.fromEntries(stores.map(name => [name, rows[name].length]))
const sorted = rows => [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
// HTTP 不承载 undefined；保留空串、零、null 及全部嵌套字段，不丢弃时间戳。
const wire = value => JSON.parse(JSON.stringify(value))
const read = async device => wire(await snapshot(device.page, stores))
const rowsOf = data => {
  assert.equal(data.app, 'anime-log')
  assert.equal(data.version, 2)
  checkedJournal(data.journal)
  return Object.fromEntries(stores.map(name => [name, journalKeys.includes(name) ? data.journal[name] : data[name]]))
}
async function step(name, fn) {
  const item = { name, status: 'running' }
  report.steps.push(item)
  console.log(name)
  try {
    item.evidence = await fn()
    item.status = 'passed'
  } catch (err) {
    item.status = 'failed'
    throw err
  }
}

// 只提供模块和同源代理。空页不挂载 React、SW、外站预连接或开发 HMR。
async function driver(api, temp) {
  assert.match(api, /^http:\/\/127\.0\.0\.1:\d+$/)
  const cacheDir = join(temp, 'vite-cache')
  const vite = await createServer({
    root, configFile: false, envFile: false, publicDir: false, cacheDir, appType: 'custom', logLevel: 'error',
    resolve: { alias: { '@': join(root, 'src') } },
    optimizeDeps: { noDiscovery: true, include: ['dexie', 'react'] },
    server: { middlewareMode: true, watch: null, hmr: false, cors: false,
      fs: { allow: [join(root, 'src'), join(root, 'shared'), join(root, 'node_modules'), cacheDir] },
      proxy: { '^/api/sync/(pull|push)$': { target: api } } },
  })
  // Vite.listen() 会把 port: 0 解释成默认 5173，交给 Node 申请真正的动态端口。
  const server = httpServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; img-src data:")
      return res.end('<!doctype html><link rel="icon" href="data:,"><title>R7 sync</title>')
    }
    if ((req.method === 'GET' && /^\/(src|shared|node_modules|@fs|@id)\//.test(req.url)) ||
        (req.method === 'POST' && /^\/api\/sync\/(pull|push)$/.test(req.url))) return vite.middlewares(req, res)
    res.writeHead(403).end()
  })
  server.on('connect', (_, socket) => socket.destroy())
  const close = async () => {
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
    await vite.close()
  }
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { address, port } = server.address()
    assert.equal(address, '127.0.0.1')
    report.driver = `http://${address}:${port}`
    report.api = api
    return { close }
  } catch (err) { await close(); throw err }
}

// 仅观察真实请求/响应。口令和完整请求体不写日志。按浏览器发起顺序保留每个设备的收发记录。
async function observe(device, res) {
  const req = res.request(), action = new URL(res.url()).pathname.split('/').at(-1)
  const body = req.postDataJSON(), json = await res.json()
  assert(body.key === key, '只允许本次随机测试口令')
  assert.equal(body.since, 0)
  const data = action === 'push' ? body.data : json.data
  const rows = data ? rowsOf(data) : null
  if (action === 'pull') assert.equal(json.snapshotVersion, 2)
  else assert(rows, '推送必须带 v2 数据')
  assert.equal(json.ok, res.ok())
  if (!res.ok()) assert.equal(json.code, 'conflict')
  report.http.push({ device: device.id, action, status: res.status(), baseRev: body.baseRev, knownRev: body.rev,
    rev: json.rev, code: json.code, unchanged: json.unchanged, version: data?.version, counts: rows && counts(rows) })
  return { action, status: res.status(), rev: json.rev, baseRev: body.baseRev, rows, unchanged: json.unchanged }
}

async function launch(chromium, device, fresh) {
  const origin = report.driver
  const ctx = device.ctx = await chromium.launchPersistentContext(device.profile, {
    headless: true, serviceWorkers: 'block', acceptDownloads: false, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-domain-reliability',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--proxy-server=${origin}`, '--proxy-bypass-list=127.0.0.1'],
  })
  report.chromium = ctx.browser().version()
  const page = device.page = ctx.pages()[0] ?? await ctx.newPage()
  const error = reason => report.errors.push(`${device.id}: ${reason}`)
  page.on('pageerror', e => error(format(e)))
  page.on('crash', () => error('页面崩溃'))
  await ctx.routeWebSocket('**/*', ws => { error('非预期 WebSocket'); return ws.close() })
  await ctx.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin === origin) {
      if (req.method() === 'GET' && (url.pathname === '/' || /^\/(src|shared|node_modules|@fs|@id)\//.test(url.pathname))) return route.continue()
      if (req.method() === 'POST' && /^\/api\/sync\/(pull|push)$/.test(url.pathname)) {
        if (device.gate && url.pathname.endsWith('/push')) {
          const gate = device.gate
          device.gate = null
          gate.ready.resolve()
          await gate.release.promise
        }
        return route.continue()
      }
    }
    error('拒绝非预期请求 ' + req.method() + ' ' + (url.origin === origin ? url.pathname : url.protocol))
    return route.abort('blockedbyclient')
  })
  page.on('response', res => {
    const path = new URL(res.url()).pathname
    if (path.startsWith('/api/')) device.requests.push(observe(device, res).catch(err => { error(format(err)); return null }))
    else if (!res.ok()) error(`${res.status()} ${path}`)
  })
  await page.goto(origin + '/')
  if (!fresh) {
    assert(await page.evaluate(id => localStorage.getItem('r7-sync-profile') === id, device.id))
    return
  }
  await page.evaluate(async ({ key, id }) => {
    if (localStorage.length || (await indexedDB.databases()).length) throw new Error('拒绝写入非空资料目录')
    localStorage.setItem('r7-sync-profile', id)
    const load = name => import(location.origin + '/src/' + name + '.ts')
    const [db, sync, progress, media, network, states, trail] = await Promise.all([
      'db', 'lib/sync', 'lib/progress', 'lib/mediaStore', 'lib/workConnections', 'lib/crossLibraryStore', 'lib/trailStore',
    ].map(load))
    await db.db.open()
    sync.setSyncKey(key)
    window.r7 = { ...db, sync, progress, media, network, states, trail }
  }, { key, id: device.id })
  assert.deepEqual(await read(device), Object.fromEntries(stores.map(name => [name, []])))
}

async function sync(device, pullOnly = false) {
  const first = device.requests.length
  await device.page.evaluate(async pullOnly => {
    const { sync } = window.r7
    if (pullOnly) await sync.pullAndMerge()
    else await sync.syncNow()
    const state = sync.getSyncState()
    if (state.running || state.error) throw new Error('同步状态异常：' + state.error)
  }, pullOnly)
  const trace = await Promise.all(device.requests.slice(first))
  assert.deepEqual(report.errors, [])
  return trace
}

function traceIs(trace, ...expected) {
  assert.deepEqual(trace.map(t => [t.action, t.status, t.rev, t.baseRev].filter(x => x !== undefined).join(':')), expected)
}

async function advance(device, toEp, from) {
  const change = await device.page.evaluate(async toEp => {
    const { db, progress } = window.r7
    const season = await db.seasons.toCollection().first()
    return progress.applyProgress({ seasonId: season.id, source: 'tap', toEp, expectedVersion: season.progressAt })
  }, toEp)
  assert.deepEqual([change?.from, change?.to], [from, toEp])
  return change.logId
}

async function rejectStaleUndo(device, logId, expected) {
  const log = expected.logs.find(row => row.id === logId)
  assert(log && expected.seasons[0].progressAt > log.at)
  assert.deepEqual(await read(device), expected)
  const before = device.requests.length
  assert.equal(await device.page.evaluate(id => window.r7.progress.undoLog(id), logId), false)
  assert.deepEqual(await read(device), expected)
  assert.equal(device.requests.length, before)
  return { oldTarget: log.toEp, oldAt: log.at, current: expected.seasons[0].watchedEps,
    progressAt: expected.seasons[0].progressAt, undo: false, unchangedTables: stores.length }
}

async function exercise(a, b) {
  let initial, left, right, oldLog, merged, final
  await step('A 建动画、小说、跨媒介关系和计划；v2 首推，B 仍为空库', async () => {
    await a.page.evaluate(async () => {
      const { createWork, progress, media, network, states } = window.r7
      const { season } = await createWork({ title: '潮线动画', totalEps: 12, airedEps: 12 })
      await progress.applyProgress({ seasonId: season.id, source: 'tap', toEp: 3 })
      const book = await media.saveRecord({ ...media.draftRecord('novel', '潮线手记'), edition: '修订版', author: '虚构作者' })
      const novel = await media.changeRecord(book, { action: 'progress', commandId: 'read_1',
        occurredAt: new Date(2024, 0, 3, 12).getTime(), position: { ...book.position, volume: '第一卷', chapter: '潮汐', number: 4, page: 17 } })
      const from = `season:${season.id}`, to = `record:${book.id}`
      await network.saveRelation({ id: 'edge_1', from, to, kind: 'adaptation', status: 'confirmed', source: 'user',
        evidence: '本人核对', scope: '第一卷', updatedAt: Date.now() })
      await network.setPlan(to, '2026-12-27')
      await states.setRecordStates([{ row: novel }], { intent: 'doing', release: 'ongoing' })
    })
    initial = await read(a)
    for (const name of stores) assert.equal(initial[name].length, name === 'graves' ? 0 : 1, name)
    assert.equal(initial.seasons[0].watchedEps, 3)
    assert.equal(initial.recordEvents[0].after.page, 17)
    assert.equal(initial.recordEvents[0].recordedAt, undefined)
    const trace = await sync(a)
    traceIs(trace, 'pull:200:0', 'push:200:1:0')
    assert.equal(trace[0].rows, null)
    assert.deepEqual(trace[1].rows, initial)
    assert(Object.values(await read(b)).every(rows => !rows.length))
    return { rev: 1, A: counts(initial), B: '独立空库' }
  })
  await step('B 从 API 拉取 A 的 v2；逐字段对照发端、HTTP 和原生 IndexedDB', async () => {
    const trace = await sync(b, true)
    traceIs(trace, 'pull:200:1')
    assert.deepEqual(trace[0].rows, initial)
    assert.deepEqual(await read(b), initial)
    return { rev: 1, tables: stores }
  })
  await step('同一基线分叉：A 3→5 并改关联，B 3→7 并改日期、进度、意愿和计划', async () => {
    oldLog = await advance(a, 5, 3)
    await a.page.evaluate(async () => {
      const { db, network } = window.r7
      const old = await db.relations.get('edge_1')
      await network.saveRelation({ ...old, evidence: '复核分卷', scope: '第一卷，第 1–4 章', updatedAt: Math.max(Date.now(), old.updatedAt + 1) }, old)
      await network.setPlan(old.from, '2026-12-28')
    })
    left = await read(a)
    await b.page.waitForFunction(at => Date.now() > at, left.seasons[0].progressAt, { timeout: 3000 })
    await advance(b, 7, 3)
    await b.page.evaluate(async () => {
      const { db, media, trail, states, network } = window.r7
      const event = await db.recordEvents.get('read_1'), row = await db.mediaShelf.get(event.recordId)
      await trail.correctTrailDate({ kind: 'shelf', row, event }, '2024-02-02')
      const next = await media.changeRecord(row, { action: 'progress', commandId: 'read_2',
        position: { ...row.position, number: 5, chapter: '归航', page: 9 } })
      await media.changeRecord(next, { action: 'progress', commandId: 'read_3', position: row.position, undo: true })
      await states.setRecordStates([{ row, previous: await db.recordStates.get(row.id) }], { intent: 'hold' })
      await network.setPlan(`record:${row.id}`, '2026-12-27', true)
      await network.setPlan(`record:${row.id}`, '2026-12-29')
    })
    right = await read(b)
    assert(right.seasons[0].progressAt > left.seasons[0].progressAt)
    assert.deepEqual([left.logs.length, right.logs.length, left.personalPlans.length, right.personalPlans.length], [2, 2, 2, 2])
    assert.equal(left.relations[0].scope, '第一卷，第 1–4 章')
    assert.deepEqual(right.relations, initial.relations)
    const [corrected, moved, undone] = right.recordEvents
    assert.equal(corrected.recordedAt, initial.recordEvents[0].updatedAt)
    assert.equal(corrected.occurredAt, Date.parse('2024-02-02T12:00:00+08:00'))
    assert.deepEqual(corrected.after, initial.recordEvents[0].after)
    assert.equal(undone.undoOf, moved.id)
    assert.deepEqual(undone.before, moved.after)
    assert.deepEqual(undone.after, moved.before)
    assert.equal(right.recordStates[0].intent, 'hold')
    assert(right.personalPlans.some(p => p.id === initial.personalPlans[0].id && p.deletedAt === p.updatedAt))
    // 独立构造预期，不能用 mergeSnapshot / mergeJournal 自己证明合并正确。
    merged = { ...right, relations: left.relations, logs: sorted([...right.logs, left.logs.find(l => l.id === oldLog)]),
      personalPlans: sorted([...right.personalPlans, left.personalPlans.find(p => p.target === left.relations[0].from)]) }
    return { A: left.seasons[0].watchedEps, B: right.seasons[0].watchedEps, recordedAt: corrected.recordedAt, undoOf: undone.undoOf }
  })
  await step('B 首推仅延迟放行，A 先提交；B 收到真实 409 后由产品自动重拉合并重推', async () => {
    const gate = b.gate = { ready: Promise.withResolvers(), release: Promise.withResolvers() }
    const pending = sync(b)
    let timeout
    try {
      await Promise.race([gate.ready.promise, pending.then(() => assert.fail('B 未经过推送屏障')),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('未捕获 B 推送')), 8000) })])
      const trace = await sync(a)
      traceIs(trace, 'pull:200:1', 'push:200:2:1')
      assert.deepEqual(trace[0].rows, initial)
      assert.deepEqual(trace[1].rows, left)
    } finally {
      clearTimeout(timeout)
      gate.release.resolve()
      await pending.catch(() => {})
    }
    const trace = await pending
    traceIs(trace, 'pull:200:1', 'push:409:2:1', 'pull:200:2', 'push:200:3:2')
    assert.deepEqual(trace.map(t => t.rows), [initial, right, left, merged])
    assert.deepEqual(await read(b), merged)
    const back = await sync(a, true)
    traceIs(back, 'pull:200:3')
    assert.deepEqual(back[0].rows, merged)
    assert.deepEqual(await read(a), merged)
    return { rev: 3, retries: 1, tables: counts(merged), relation: merged.relations[0], plans: merged.personalPlans }
  })
  await step('A 拒绝撤销冲突前的第 5 集日志，不改九表', () => rejectStaleUndo(a, oldLog, merged))
  await step('B 7→5 回到相同集数，A 仍因版本过期拒绝旧撤销', async () => {
    await advance(b, 5, 7)
    const back = await read(b)
    const trace = await sync(b)
    traceIs(trace, 'pull:200:3', 'push:200:4:3')
    assert.deepEqual(trace[0].rows, merged)
    assert.deepEqual(trace[1].rows, back)
    const incoming = await sync(a, true)
    traceIs(incoming, 'pull:200:4')
    assert.deepEqual(incoming[0].rows, back)
    return rejectStaleUndo(a, oldLog, back)
  })
  await step('A 5→8 反向同步给 B，重复拉取不重放，关系、事件、计划与状态逐字段保持', async () => {
    await advance(a, 8, 5)
    final = await read(a)
    for (const name of [...journalKeys, 'mediaShelf']) assert.deepEqual(final[name], merged[name], name)
    assert.equal(final.logs.length, 5)
    assert.equal(final.seasons[0].watchedEps, 8)
    const trace = await sync(a)
    traceIs(trace, 'pull:200:4', 'push:200:5:4')
    assert.deepEqual(trace[1].rows, final)
    const pull = await sync(b, true)
    traceIs(pull, 'pull:200:5')
    assert.deepEqual(pull[0].rows, final)
    assert.deepEqual(await read(b), final)
    const repeat = await sync(b, true)
    traceIs(repeat, 'pull:200:5')
    assert.equal(repeat[0].unchanged, true)
    assert.equal(repeat[0].rows, null)
    assert.deepEqual(await read(b), final)
    return { rev: 5, episodes: 8, counts: counts(final), events: final.recordEvents, state: final.recordStates[0] }
  })
  return final
}

async function run(chromium, api, temp) {
  const devices = await Promise.all(['A', 'B'].map(async id => ({ id, requests: [], profile: await mkdtemp(join(temp, id + '-')) })))
  const vite = await driver(api, temp)
  async function closeDevices() {
    const results = await Promise.allSettled(devices.map(device => device.ctx?.close()))
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
  try {
    await step('启动两个独立空白 Chromium 资料库', async () => {
      assert.notEqual(devices[0].profile, devices[1].profile)
      for (const device of devices) await launch(chromium, device, true)
      return { profiles: 2, version: report.chromium, requests: report.http.length }
    })
    const expected = await exercise(...devices)
    await step('关闭并重启两个资料目录，不加载产品模块、不拉云端，直接核对九表', async () => {
      await closeDevices()
      const requests = report.http.length
      for (const device of devices) {
        await launch(chromium, device, false)
        assert.deepEqual(await read(device), expected)
      }
      assert.equal(report.http.length, requests)
      return { reopens: 2, syncRequests: 0, counts: counts(expected), sha256: createHash('sha256').update(JSON.stringify(expected)).digest('hex') }
    })
  } finally {
    try { await closeDevices() } finally { await vite.close() }
  }
  assert.deepEqual(report.errors, [])
}

let temp
try {
  // 限定本 CLI 及其临时子进程，不读取开发者配置或继承代理、助手和远程同步选项。
  for (const name of Object.keys(process.env)) {
    if (/^(?:ANIME_LOG_|WEREAD_|VITE_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NODE_USE_ENV_PROXY$)/i.test(name)) delete process.env[name]
  }
  process.env.ANIME_LOG_PUBLIC_SYNC = '0'
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
  await withMediaServer(async (api, cwd) => {
    temp = cwd
    await run(chromium, api, temp)
  })
  report.status = 'passed'
} catch (err) {
  report.status = 'failed'
  report.failure = format(err)
  console.error(report.failure)
} finally {
  if (temp) report.cleaned = await stat(temp).then(() => false, err => err.code === 'ENOENT')
  if (!report.cleaned || report.errors.length) report.status = 'failed'
  if (report.status !== 'passed') process.exitCode = 1
  report.finished = new Date().toISOString()
  await mkdir(join(root, 'logs/r7'), { recursive: true })
  await writeFile(join(root, filename), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log(report.status, filename, 'cleaned:', report.cleaned)
}
