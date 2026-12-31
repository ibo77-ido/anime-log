import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const dist = process.env.R7_DIST || 'dist'
assert.ok(['dist', 'logs/r7/releasedist'].includes(dist), 'R7_DIST 只允许 dist 或 logs/r7/releasedist')
const source = path.join(root, dist)
assert.equal(await fs.realpath(source), source, '禁止从重定向目录加载构建')
const temp = await fs.realpath(os.tmpdir())
const cwd = await fs.mkdtemp(path.join(temp, 'anime-log-release-'))
let server, browser, base
let passed = 0, failed = 0
const blocked = []
// 不继承用户的代理、凭据、模型配置、服务地址和持久化目录。两个子进程只使用临时目录。
const isolatedEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|LANG|TZ)$/i.test(k))),
  HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TMP: cwd, TEMP: cwd, TMPDIR: cwd }

// 同时限制 undici 的 directAgent 和全局 fetch。只允许连接本次启动的 HTTP 模型替身，
// 包括封面缓存意外未命中、代理退路和重定向在内的其他连接都在 DNS 解析之前拒绝。
function restrictConnections(port) {
  const code = `
    import { Socket } from 'node:net'
    const connect = Socket.prototype.connect
    Socket.prototype.connect = function (...args) {
      const options = Array.isArray(args[0]) ? args[0][0] : args[0]
      if (options?.host !== '127.0.0.1' || Number(options.port) !== ${port} || options.path) {
        process.send('blocked')
        throw new Error('发版验收禁止访问非本次模型端口')
      }
      return connect.apply(this, args)
    }
  `
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
}

// Node 侧的协议断言只能访问本次服务（不能跟随重定向）。
function fetch(url, init) {
  assert.equal(new URL(url).origin, base)
  return globalThis.fetch(url, { ...init, redirect: 'error' })
}

const isolatedContexts = new WeakSet()
async function isolate(context) {
  if (isolatedContexts.has(context)) return
  isolatedContexts.add(context)
  await context.routeWebSocket('**/*', ws => {
    blocked.push('WebSocket')
    return ws.close()
  })
  await context.route('**/*', async route => {
    const req = route.request()
    const { origin, pathname } = new URL(req.url())
    if (origin === base) {
      if (pathname === '/' && req.method() === 'GET') {
        const response = await route.fetch({ maxRedirects: 0 })
        const body = (await response.text()).replace(/<link\b[^>]*rel="(?:dns-prefetch|preconnect)"[^>]*>/gi, '')
        return route.fulfill({ response, body })
      }
      if (req.method() === 'GET' && /^\/(?:assets\/[\w.-]+|[\w.-]+\.(?:png|webmanifest|svg|ico))$/.test(pathname)) return route.continue()
      if (/^\/api\/(?:sync\/(?:push|pull)|assistant\/(?:status|cloud-settings|models|test|step|interpret)|health)$/.test(pathname)) return route.continue()
      if (pathname === '/api/platform/schedule') return route.fulfill({ json: { ok: true, fetchedAt: stamp, dates: [], items: [] } })
    }
    blocked.push(origin === base ? pathname : '非本次服务')
    return route.abort('blockedbyclient')
  })
}

async function check(name, run) {
  if (process.env.ANIME_LOG_RELEASE_CHECK && !name.includes(process.env.ANIME_LOG_RELEASE_CHECK)) return
  try {
    await run()
    passed++
    console.log(`通过：${name}`)
  } catch (e) {
    failed += 1
    console.error(`失败：${name}\n${e.stack || e}`)
  }
}

async function post(route, data) {
  const res = await fetch(`${base}/api/sync/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  })
  return { status: res.status, body: await res.json() }
}

const title = '发版验收甲'
const importTitle = '发版导入乙'
const key = 'release-regression-only'
const seasonId = 's_release'
const workId = 'w_release'
const stamp = Date.now()
const snapshot = {
  app: 'anime-log', version: 1, exportedAt: stamp,
  works: [{ id: workId, title, type: 'tv', createdAt: stamp, updatedAt: stamp, coverSeed: title,
    titleOriginal: null, aliases: [], coverUrl: null, pinned: false, deletedAt: null, yearSeason: null }],
  seasons: [{ id: seasonId, workId, label: '第 1 季', order: 1, totalEps: 12, airedEps: 12,
    watchedEps: 1, status: 'watching', startedAt: stamp, lastWatchedAt: stamp, updatedAt: stamp }],
  logs: [], graves: [],
}

const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const listRow = (page, name = title) => page.locator('.row').filter({ hasText: name })
const destination = (page, name) => button(page.getByRole('navigation', { name: '主导航' }), name)

async function filters(page, action = 'click') {
  await button(page, '筛选和排序')[action]()
  const dialog = page.getByRole('dialog', { name: '筛选和排序' })
  await dialog.waitFor()
  return dialog
}

async function chooseFilters(page, { status, type }, action = 'click') {
  const dialog = await filters(page, action)
  if (status) {
    const tab = dialog.locator('.tab').filter({ has: page.getByText(status, { exact: true }) })
    await tab[action]()
    assert.equal(await tab.getAttribute('aria-pressed'), 'true')
  }
  if (type) {
    const chip = button(dialog.getByRole('group', { name: '作品类型' }), type)
    await chip[action]()
    assert.equal(await chip.getAttribute('aria-pressed'), 'true')
  }
  await button(dialog, '关闭筛选')[action]()
  await dialog.waitFor({ state: 'hidden' })
}

// 首页只查本地；跨源候选必须由用户显式进入动画快速搜索。
async function quickSearch(page, action = 'click') {
  const input = page.getByRole('textbox', { name: '搜索番库与来源' })
  if (!await input.isVisible()) {
    await destination(page, '发现')[action]()
    await button(page.locator('.dc'), '动画快速搜索')[action]()
  }
  await input.waitFor()
  return input
}

// 快搜输入保留在本机，显式提交后沿用原来的换词、熔断、选版和取消断言。
async function submitQuick(input, title) {
  await input.fill(title)
  await input.press('Enter')
}

async function weeklyPanel(page, panel, action = 'click') {
  const weekly = page.locator('.weekly-page')
  await weekly.waitFor()
  const toggle = weekly.locator(`[aria-controls="${panel}"]`)
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') {
    await toggle[action]()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  }
}

async function sourceIssue(weekly, text) {
  const message = weekly.getByText(text, { exact: true })
  await message.waitFor({ state: 'attached' })
  const summary = weekly.locator('details.r7-source-issues:not([open])').filter({ hasText: text }).locator('summary')
  if (await summary.isVisible()) await summary.tap()
  await message.waitFor()
}

async function newPage(options = {}, context) {
  const page = context ? await context.newPage() : await browser.newPage({ ...options, serviceWorkers: 'block' })
  await isolate(page.context())
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(/\/api\/(?:bili|iqiyi|bgm|tencent)\//, (route) => {
    const url = new URL(route.request().url())
    const found = url.pathname === '/api/bili/search' && url.searchParams.get('kw') === importTitle
    const item = { title: importTitle, seasonId: 900001, source: 'bili', type: 'tv', totalEps: 12, airedEps: 12 }
    const json = found ? { ok: true, items: [item] }
      : url.pathname.endsWith('/subject') ? { ok: true, ...item }
      : url.pathname.endsWith('/meta') ? { ok: true, items: {}, failed: [] }
      : { ok: true, items: [] }
    return route.fulfill({ json })
  })
  await page.goto(base)
  await destination(page, '作品库').waitFor()
  await button(page, '筛选和排序').waitFor()
  return { page, errors }
}

async function useRuleMode(page) {
  await page.evaluate(() => localStorage.setItem('anime-log-assistant-model-v1', JSON.stringify({ mode: 'off',
    connection: { base: 'http://127.0.0.1:8020/v1', model: '', profile: 'standard', streaming: true } })))
}

// 仅用于模拟端点的两轮流程：验证默认保护为 1，再在独立浏览器中明确授权纠错或查证后的第二次请求。
async function allowTwoMockCalls(settings) {
  const limit = settings.getByLabel(/其中允许的云端请求次数/)
  assert.equal(await limit.inputValue(), '1')
  await limit.fill('2')
  await button(settings, '保存隐私与预算').click()
  await settings.getByText('已保存到此设备。新设置适用于接下来的提问。').waitFor()
}
async function openSettings(page, name) {
  await button(page.getByRole('navigation', { name: '入口' }), '设置').click()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('tab', { name, exact: true }).click()
  return settings
}

const moveDialog = (page) => page.locator('dialog.move-wizard')

async function chooseBackup(page, file) {
  const wizard = moveDialog(page)
  const choose = wizard.getByRole('button', { name: /^(选择备份文件|换一份备份)$/ })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose.click()])
  await chooser.setFiles(file)
  return wizard
}

const jsonFile = (data) => ({ name: 'release.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })

async function restore(page, data = snapshot) {
  const settings = await openSettings(page, '数据')
  await button(settings.locator('.data-sheet'), '恢复').click()
  const wizard = await chooseBackup(page, jsonFile(data))
  await button(wizard, '查看恢复预览').click()
  await button(wizard, '确认恢复').click()
  await wizard.getByRole('table', { name: '搬家核对结果' }).waitFor()
  await button(wizard, '关闭搬家向导').click()
  await button(settings, '关闭设置').click()
  if (data === snapshot) await listRow(page).waitFor()
}

// 本次运行独享的协议替身；不探测本机模型，不读取用户模型设置。
const fakeModel = '本地小模型甲'
const modelRequests = []
const localModel = createServer(async (req, res) => {
  if (req.url === '/v1/models') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: fakeModel }, { id: '本地小模型乙' }] }))
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  const chunks = []
  for await (const bytes of req) chunks.push(bytes)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  modelRequests.push(body)
  const text = body.messages[1].content
  let intent
  if (text.includes('这是连接测试')) intent = { kind: 'answer', args: { message: '番账模型连接成功', sources: null } }
  else if (text === '我的番库里有没有葬送的芙莉莲这部动画？') intent = { kind: 'search', args: { title: '葬送的芙莉莲', season: null } }
  else if (text === '明天只空出四十分钟，帮我看下能追哪几部') intent = { kind: 'watchArrangement', args: { weekday: null, when: 'tomorrow', minutes: 40, priority: 'updates' } }
  else if (text.includes('我想知道有无葬送的芙莉莲')) intent = { kind: 'answer', args: { message: '我可以帮你查葬送的芙莉莲。', sources: null } }
  else return res.writeHead(400).end()
  const raw = JSON.stringify(intent)
  if (!body.stream) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: raw } }] }))
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: raw.slice(0, 22), reasoning_content: '内部草稿不应出现' } }] }) + '\n\n')
  const timer = setTimeout(() => res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: raw.slice(22) }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'),
    text.includes('停止测试') ? 5000 : 350)
  res.on('close', () => clearTimeout(timer))
})

try {
  await fs.cp(source, path.join(cwd, 'dist'), { recursive: true, filter: async file => {
    assert.ok(!(await fs.lstat(file)).isSymbolicLink(), '产物不能包含链接')
    return true
  } })
  localModel.listen(0, '127.0.0.1')
  await once(localModel, 'listening')
  const port = localModel.address().port
  const service = 'http://127.0.0.1:' + port + '/v1'
  server = spawn(process.execPath, ['--import', restrictConnections(port), path.join(root, 'server', 'index.mjs')], {
    cwd, env: { ...isolatedEnv, HOST: '127.0.0.1', PORT: '0', ANIME_LOG_ENABLE_DUMP: '0', ANIME_LOG_PUBLIC_SYNC: '0',
      ANIME_LOG_AI_SETTINGS_FILE: path.join(cwd, 'release-cloud.dpapi'), ANIME_LOG_AI_URL: service, ANIME_LOG_AI_MODEL: fakeModel },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'], windowsHide: true,
  })
  server.on('message', message => { if (message === 'blocked') blocked.push('服务端出站') })
  const timeout = setTimeout(() => server.kill(), 5000)
  try {
    for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
      base = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (base) break
    }
  } finally { clearTimeout(timeout) }
  assert.ok(base, '生产服务没启动')

  await check('生产入口、清单、丢失静态文件和诊断默认关闭', async () => {
    const entry = await fetch(base)
    assert.equal(entry.status, 200)
    assert.equal(entry.headers.get('cache-control'), 'no-store')
    const asset = (await entry.text()).match(/src="(\/assets\/[^" ]+\.js)"/)?.[1]
    assert.ok(asset)
    const plain = await fetch(base + asset, { headers: { 'accept-encoding': 'gzip;q=0' } })
    const compressed = await fetch(base + asset, { headers: { 'accept-encoding': 'gzip' } })
    assert.equal(plain.headers.get('content-encoding'), null)
    assert.equal(compressed.headers.get('content-encoding'), 'gzip')
    assert.equal(compressed.headers.get('vary'), 'Accept-Encoding')
    assert.match(compressed.headers.get('cache-control'), /immutable/)
    assert.ok(Number(compressed.headers.get('content-length')) < Number(plain.headers.get('content-length')))
    assert.equal(await compressed.text(), await plain.text())
    assert.match((await fetch(`${base}/manifest.webmanifest`)).headers.get('content-type'), /application\/manifest\+json/)
    assert.equal((await fetch(`${base}/assets/missing.js`)).status, 404)
    assert.equal((await fetch(`${base}/dump.html`)).status, 404)
  })
  await check('同步协议：版本冲突、空响应、增量合并、坏文件只读恢复', async () => {
    const key = 'release-http-only'
    assert.equal((await post('push', { key, data: snapshot, baseRev: 0 })).body.rev, 1)
    assert.equal((await post('push', { key, data: snapshot, baseRev: 0 })).status, 409)
    const unchanged = await post('pull', { key, rev: 1 })
    assert.equal(unchanged.body.unchanged, true)
    const recent = { ...snapshot.works[0], id: 'w_recent', updatedAt: stamp + 1 }
    const delta = { ...snapshot, works: [recent], seasons: [] }
    assert.equal((await post('push', { key, data: delta, since: stamp, baseRev: 1 })).body.rev, 2)
    assert.deepEqual((await post('pull', { key, since: stamp })).body.data.works, [recent])
    assert.equal((await post('pull', { key })).body.data.seasons.length, 1)
    const scheduleKey = 'weekly-calendar-http-only'
    const schedule = { ...snapshot.seasons[0], airingWeekday: 4, airingWeekdayAt: stamp + 2 }
    assert.equal((await post('push', { key: scheduleKey, data: { ...snapshot, seasons: [schedule] }, baseRev: 0 })).status, 200)
    assert.deepEqual((await post('pull', { key: scheduleKey, since: stamp + 1 })).body.data.seasons, [schedule])
    const file = path.join(cwd, 'data', 'sync', createHash('sha256').update('anime-log:' + key).digest('hex').slice(0, 32) + '.json')
    await fs.writeFile(file, '{')
    const fallback = await post('pull', { key, rev: 1, since: stamp })
    assert.equal(fallback.body.data.works[0].id, workId)
    assert.equal((await post('push', { key, data: snapshot, baseRev: 1 })).status, 502)
    assert.equal(await fs.readFile(file, 'utf8'), '{')
    assert.equal(JSON.parse(await fs.readFile(file + '.bak', 'utf8')).rev, 1)
  })

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, env: isolatedEnv,
    args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
  console.log('临时库 · Chromium', browser.version(), dist, (await fs.readFile(path.join(cwd, 'dist', 'index.html'), 'utf8')).match(/src="(\/assets\/[^" ]+\.js)"/)?.[1])
  await check('换设备搬家：从旧浏览器实际下载，320px 新设备恢复并复核进度', async () => {
    const old = await newPage({ viewport: { width: 1100, height: 760 }, serviceWorkers: 'block' })
    const fresh = await newPage({ viewport: { width: 320, height: 568 }, serviceWorkers: 'block' })
    const at = stamp + 100
    const data = {
      ...snapshot,
      seasons: [{ ...snapshot.seasons[0], watchedEps: 3, status: 'watching', progressAt: at,
        resume: { episode: 4, seconds: 28 }, resumeAt: at, airingWeekday: 3, airingWeekdayAt: at }],
      logs: [{ id: 'log_move', seasonId, at, fromEp: 1, toEp: 3, source: 'input', watchedAt: at }],
    }
    try {
      await restore(old.page, data)
      const settings = await openSettings(old.page, '数据')
      await button(settings, '开始搬家').click()
      const source = moveDialog(old.page)
      await source.getByRole('button', { name: /我在旧设备/ }).click()
      const [download] = await Promise.all([
        old.page.waitForEvent('download'), button(source, '下载番账备份').click(),
      ])
      assert.match(download.suggestedFilename(), /^番账备份-.+\.json$/)
      const file = path.join(cwd, download.suggestedFilename())
      await download.saveAs(file)
      const json = JSON.parse(await fs.readFile(file, 'utf8'))
      assert.match(json.checksum, /^fnv1a32:/)
      assert.equal(json.seasons[0].watchedEps, 3)
      await source.getByText('已发起下载', { exact: true }).waitFor()

      await button(fresh.page, '从备份恢复').click()
      const receive = await chooseBackup(fresh.page, jsonFile({ ...json, exportedAt: json.exportedAt + 1 }))
      await receive.getByRole('alert').filter({ hasText: '文件校验值不匹配' }).waitFor()
      assert.equal(await button(receive, '查看恢复预览').isDisabled(), true)
      await chooseBackup(fresh.page, file)
      await receive.getByText('文件完整性与结构检查通过。', { exact: true }).waitFor()
      await button(receive, '查看恢复预览').click()
      await button(receive, '确认恢复').waitFor()
      await button(receive, '关闭搬家向导').click()
      await button(fresh.page, '从备份恢复').click()
      await chooseBackup(fresh.page, file)
      await button(receive, '查看恢复预览').click()
      await button(receive, '确认恢复').click()
      await receive.getByText(/搬家完成/).waitFor()
      const table = receive.getByRole('table', { name: '搬家核对结果' })
      assert.deepEqual(await table.getByRole('cell').allTextContents(), ['1','1','1 / 1','1','1','1 / 1','1','1','1 / 1','0','0','0 / 0'])
      assert.equal(await receive.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), true)
      await button(receive, '打开番库').click()
      await listRow(fresh.page).waitFor()
      await fresh.page.reload()
      const settingsAfter = await openSettings(fresh.page, '数据')
      await button(settingsAfter, '恢复').click()
      await chooseBackup(fresh.page, file)
      await button(receive, '查看恢复预览').click()
      await button(receive, '确认合并').click()
      await receive.getByText(/搬家完成/).waitFor()
      assert.deepEqual(await table.getByRole('cell').allTextContents(), ['0','1','1 / 1','0','1','1 / 1','0','1','1 / 1','0','0','0 / 0'])
      await button(source, '关闭搬家向导').click()
      await button(settings, '关闭设置').click()
      await listRow(old.page).waitFor()
      assert.deepEqual([...old.errors, ...fresh.errors], [])
    } finally {
      await Promise.all([old.page.close(), fresh.page.close()])
    }
  })

  await check('换设备搬家：保留本机新进度，单季与日志移除必须单独确认', async () => {
    const { page, errors } = await newPage({ viewport: { width: 1100, height: 760 }, serviceWorkers: 'block' })
    const first = { ...snapshot.seasons[0], watchedEps: 7, progressAt: stamp + 100 }
    const second = { ...snapshot.seasons[0], id: 's_removed_by_move', label: '第 2 季', order: 2 }
    const log = { id: 'log_removed_by_move', seasonId: second.id, at: stamp, fromEp: 1, toEp: 1, source: 'tap' }
    try {
      await restore(page, { ...snapshot, seasons: [first, second], logs: [log] })
      const settings = await openSettings(page, '数据')
      await button(settings, '恢复').click()
      const wizard = await chooseBackup(page, jsonFile({
        ...snapshot, graves: [{ id: second.id, at: stamp + 200, kind: 'season' }],
      }))
      await wizard.getByText(/旧备份结构检查通过/).waitFor()
      await button(wizard, '查看恢复预览').click()
      await wizard.getByText('保留本机观看进度（1）').click()
      await wizard.getByText(/保留本机已看 7 集/).waitFor()
      await wizard.getByText('移除的季度（1）').waitFor()
      await wizard.getByText('移除的观看记录（1）').waitFor()
      const confirm = button(wizard, '确认合并')
      assert.equal(await confirm.isDisabled(), true)
      await wizard.getByRole('checkbox').check()
      await confirm.click()
      await wizard.getByText(/搬家完成/).waitFor()
      assert.deepEqual(await wizard.getByRole('table', { name: '搬家核对结果' }).getByRole('cell').allTextContents(),
        ['0','1','1 / 1','0','1','1 / 1','0','0','0 / 0','0','0','0 / 0'])
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })

  await check('全局助手：跨宽度草稿、四轮引用、真实月计划确认撤销、记忆与回顾',async()=>{
    const {page,errors}=await newPage({viewport:{width:1440,height:860},serviceWorkers:'block'})
    const data={...snapshot,works:[],seasons:[]}
    const helper=page.getByRole('dialog',{name:'番账 AI 助手'})
    const input=helper.getByRole('textbox',{name:'发给番账 AI 助手'})
    const ask=async text=>{await input.fill(text);await input.press('Enter');await helper.locator('.assistant-question').filter({hasText:text}).waitFor()}
    const plans=()=>page.evaluate(()=>new Promise((resolve,reject)=>{
      const read=indexedDB.open('anime-log');read.onerror=()=>reject(read.error);read.onsuccess=()=>{
        const store=read.result.transaction('monthPlans').objectStore('monthPlans').getAll()
        store.onsuccess=()=>{read.result.close();resolve(store.result.map(r=>r.seasonId).sort())};store.onerror=()=>reject(store.error)
      }
    }))
    try{
      for(let i=1;i<=8;i++){
        data.works.push({...snapshot.works[0],id:`gw${i}`,title:`月光列车${i}`,origin:'cn'})
        data.seasons.push({...snapshot.seasons[0],id:`gs${i}`,workId:`gw${i}`,totalEps:i===8?14:10,airedEps:i===8?14:10})
      }
      await restore(page,data); await useRuleMode(page)
      await button(page,'AI 助手').click();await input.fill('保留我的草稿')
      for(const width of [320,390,650,651,939,940,1280,1439,1440,1920]){
        await page.setViewportSize({width,height:800})
        await page.waitForFunction(expected=>document.querySelector('.assistant-dialog[open]')?.dataset.layout===expected,width<=650?'phone':width<940?'drawer':'dock')
        assert.equal(await input.inputValue(),'保留我的草稿')
        assert.ok(await helper.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && document.documentElement.scrollWidth<=window.innerWidth+1),`宽度${width}出现横向溢出`)
      }
      await button(helper,'关闭 AI 助手').click();await button(page,'AI 助手').click()
      assert.equal(await input.inputValue(),'保留我的草稿')
      await ask('全库找已完结但我没看完的国漫'); await helper.getByText('共 8 季 · 当前 1–5',{exact:true}).waitFor()
      await ask('只保留10集以内的');await helper.getByText('共 7 季 · 当前 1–5',{exact:true}).waitFor()
      await ask('前三个加月计划');await button(helper,'预览加入月计划 · 3 季').waitFor()
      await ask('第二个换成第四个');await helper.locator('.ins-picked').filter({hasText:'月光列车4'}).waitFor()
      assert.deepEqual(await plans(),[])
      await button(helper,'预览加入月计划 · 3 季').click();await button(helper,'确认 3 季').click()
      await button(helper,'仅移出本次新增 3 季').waitFor();assert.deepEqual(await plans(),['gs1','gs3','gs4'])
      await button(helper,'仅移出本次新增 3 季').click();await button(helper,'确认撤销').click();await helper.locator('.at-receipt').getByText(/已撤销/).waitFor()
      assert.deepEqual(await plans(),[])
      await button(helper,'对话').click();await ask('记住：优先国漫');await button(helper,'查看记忆').click();await button(helper,'保存偏好').click()
      await helper.getByText('偏好已保存在本机。').waitFor();await button(helper,'对话').click()
      await ask('本月回顾');await button(helper,'长图预览').click()
      for (const label of ['隐藏作品名','隐藏个人备注','隐藏精确日期']) assert.ok(await helper.getByLabel(label).isChecked())
      await helper.getByLabel('隐藏个人备注').uncheck()
      const note=helper.getByLabel(/本次分享的个人备注/)
      const canvas=helper.locator('.ar-preview canvas')
      const png=()=>canvas.evaluate(el=>el.toDataURL('image/png').split(',')[1])
      await note.fill('想看〔作品〕')
      const masked=await png()
      await note.fill('想看月光列车8') // 当期没有观看日志，不能仅用当期榜单脱敏。
      assert.ok((await png())===masked,'备注中的非榜单片名没有隐藏')
      const [image]=await Promise.all([page.waitForEvent('download'),button(helper,'确认保存 PNG').click()])
      assert.equal(image.suggestedFilename(),'番账-观看回顾.png')
      const saved=await fs.readFile(await image.path())
      assert.ok(saved.length>1000 && saved.equals(Buffer.from(masked,'base64')),'下载 PNG 和脱敏预览不符')
      await helper.getByLabel('隐藏作品名').uncheck()
      assert.ok((await png())!==masked,'主动显示标题后备注应发生变化')
      await button(helper,'关闭预览').click()
      await ask('本周观看安排，平日60分钟，周末120分钟');await button(helper,'保存草稿').click();await button(helper,'确认保存').click()
      await helper.getByText('已保存到本机，仅保存这份安排。').waitFor();assert.deepEqual(await plans(),[])
      assert.deepEqual(errors,[])
    }catch(error){console.log('全局助手诊断：',await helper.innerText({timeout:1500}).catch(()=>''),errors);throw error}
    finally{await page.context().close()}
  })

  await check('AI 助手：手机入口、简报、同名季度确认、记集与手动排期', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 740 }, serviceWorkers: 'block' })
    const title = '灵笼'
    const second = { ...snapshot.seasons[0], id: 's_assistant_two', label: '第 2 季', order: 2, watchedEps: 3 }
    const testData = { ...snapshot, works: [{ ...snapshot.works[0], title }], seasons: [snapshot.seasons[0], second] }
    try {
      await page.clock.setFixedTime(new Date('2026-12-14T10:00:00+08:00'))
      await restore(page, testData)
      await useRuleMode(page)
      await page.route('**/api/platform/schedule?*', route => route.fulfill({ json: { ok: true, fetchedAt: stamp, items: [] } }))
      await button(page, 'AI 助手').click()
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      const ask = async (text) => { await input.fill(text); await input.press('Enter') }
      await helper.getByRole('heading', { name: '上次记到' }).waitFor()
      await ask('搜灵笼第二季')
      await helper.getByText('番库里的匹配', { exact: true }).waitFor()
      assert.equal(await helper.locator('.assistant-reply .assistant-row').count(), 1)
      await ask('灵笼加一集')
      await helper.getByText('请选择要修改的季度', { exact: true }).waitFor()
      assert.equal(await helper.locator('.assistant-reply .assistant-row').count(), 2)
      await helper.locator('.assistant-reply .assistant-row').filter({ hasText: '第 2 季' }).click()
      await helper.getByText('已看 3 集 → 4 集').waitFor()
      await button(helper, '取消').click()
      await helper.getByText('已取消修改').waitFor()
      await ask('灵笼第二季加一集')
      await helper.getByText('已看 3 集 → 4 集').waitFor()
      await button(helper, '确认修改').click()
      await helper.getByText(/灵笼.*已看 4 集/).waitFor()
      await button(helper, '撤销记集').click()
      await helper.getByText('已撤销本次记集', { exact: true }).waitFor()
      await ask('把灵笼第二季的更新日改成星期三')
      await helper.getByText(/自动排期 → 周三/).waitFor()
      await button(helper, '确认修改').click()
      await helper.getByText(/灵笼.*周三/).waitFor()
      await ask('周三我的排期')
      await helper.getByText('手动排期', { exact: true }).waitFor()
      assert.equal(await helper.evaluate(el => el.scrollWidth <= el.clientWidth), true)
      await button(helper, '关闭 AI 助手').click()
      await destination(page, '日程').click()
      await page.locator('.weekly-page').waitFor()
      await button(page.getByRole('navigation', { name: '入口' }), 'AI 助手').click()
      await helper.waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })

  await check('AI 助手：末集刷新后结算、下一季联动、撤销与跨标签页冲突', async () => {
    const context = await browser.newContext({ viewport: { width: 360, height: 740 }, serviceWorkers: 'block' })
    const { page, errors } = await newPage({}, context)
    const second = { ...snapshot.seasons[0], id: 's_release_next', order: 2, label: '第 2 季', watchedEps: 0, status: 'wish' }
    const terminal = { ...snapshot.seasons[0], watchedEps: 11 }
    const title = '末集验收番'
    const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
    const ask = async (text) => {
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      await input.fill(text)
      await input.press('Enter')
    }
    try {
      await restore(page, { ...snapshot, works: [{ ...snapshot.works[0], title }], seasons: [terminal, second] })
      await useRuleMode(page)
      await button(page, 'AI 助手').click()
      await ask(`${title}第一季加一集`)
      await helper.getByText(/等待 3 秒转为看完/).waitFor()
      await button(helper, '确认修改').click()
      await helper.getByText(/已看 12 集/).waitFor()
      await page.reload()
      await button(page, 'AI 助手').click()
      await button(helper, '对话').click()
      await helper.getByText('最近操作', { exact: true }).click()
      await helper.getByText(/已看 12 集/).waitFor()
      const inspect = () => page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('anime-log')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const connection = request.result
          const tx = connection.transaction('seasons')
          const all = tx.objectStore('seasons').getAll()
          tx.oncomplete = () => { connection.close(); resolve(Object.fromEntries(all.result.map(s => [s.id, [s.status, s.watchedEps]]))) }
          tx.onerror = () => { connection.close(); reject(tx.error) }
        }
      }))
      for (let attempt = 0; attempt < 30; attempt++) {
        if ((await inspect())[seasonId]?.[0] === 'done') break
        await sleep(150)
      }
      assert.deepEqual(await inspect(), { [seasonId]: ['done', 12], [second.id]: ['watching', 0] })
      await button(helper, '撤销这次记集').click()
      await helper.getByText('已撤销本次记集', { exact: true }).waitFor()
      assert.deepEqual(await inspect(), { [seasonId]: ['watching', 11], [second.id]: ['wish', 0] })
      await ask(`${title}第一季减一集`)
      await helper.getByText('已看 11 集 → 10 集', { exact: true }).waitFor()
      const { page: another, errors: otherErrors } = await newPage({}, context)
      try {
        await button(another, 'AI 助手').click()
        const otherHelper = another.getByRole('dialog', { name: '番账 AI 助手' })
        const otherInput = otherHelper.getByRole('textbox', { name: '发给番账 AI 助手' })
        await otherInput.fill(`${title}第一季减两集`)
        await otherInput.press('Enter')
        await button(otherHelper, '确认修改').click()
        await otherHelper.getByText(/已看 9 集/).waitFor()
        await button(helper, '确认修改').click()
        await helper.getByText('进度或可观看集数已改变，请获取新的预览', { exact: true }).waitFor()
        assert.deepEqual((await inspect())[seasonId], ['watching', 9])
        // 在第一窗口触发结算，再在另一窗口给联动季记集。快捷撤销不能只撤销前季。
        await ask(`${title}第一季加三集`)
        await button(helper, '确认修改').click()
        await helper.getByText(/已转到在追/).waitFor()
        await otherInput.fill(`${title}第二季加一集`)
        await otherInput.press('Enter')
        await button(otherHelper, '确认修改').click()
        await button(otherHelper, '撤销记集').waitFor()
        const expected = { [seasonId]: ['done', 12], [second.id]: ['watching', 1] }
        assert.deepEqual(await inspect(), expected)
        await button(helper,'撤销记集').click()
        await helper.getByText('联动的下一季已变化，请到详情核对。',{exact:true}).waitFor()
        assert.deepEqual(await inspect(), expected)
        assert.deepEqual(otherErrors, [])
      } finally { await another.close() }
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await check('AI 基础设置：发现切换模型、流式反馈、停止后编辑及仅规则模式', async () => {
    modelRequests.length = 0
    let page
    try {
      const opened = await newPage({ viewport: { width: 320, height: 700 }, serviceWorkers: 'block' })
      page = opened.page
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      const settings = page.getByRole('dialog', { name: '设置', exact: true })
      const openAI = () => button(page.getByRole('navigation', { name: '入口' }), 'AI 助手').click()
      await openAI()
      await button(helper, 'AI 模型设置').click()
      await settings.getByLabel('使用方式').selectOption('custom')
      await settings.getByLabel('本机服务地址').fill(service)
      await button(settings, '获取模型列表').click()
      await settings.getByLabel('发现的模型').selectOption('本地小模型乙')
      await button(settings, '测试文字连接').click()
      await settings.getByText(/文字连接通过 · 本地小模型乙 · 收到流式响应/).waitFor()
      await button(settings, '保存 AI 设置').click()
      await settings.getByText(/已保存到当前浏览器/).waitFor()
      assert.ok(await settings.evaluate(el => el.scrollWidth <= el.clientWidth))
      await button(settings, '关闭设置').click()
      await helper.waitFor()
      await helper.getByText('本地小模型乙', { exact: true }).waitFor()
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      const stoppedText = '停止测试：我想知道有无葬送的芙莉莲'
      await input.fill(stoppedText)
      await input.press('Enter')
      await helper.getByText('正在接收模型响应…', { exact: true }).waitFor()
      await button(helper, '停止').click()
      await helper.getByText(/已停止。没有提交/).waitFor()
      assert.equal(await input.inputValue(), stoppedText)
      assert.equal(await helper.getByText('内部草稿不应出现').count(), 0)
      await input.fill('我想知道有无葬送的芙莉莲')
      await input.press('Enter')
      await helper.getByText('我可以帮你查葬送的芙莉莲。', { exact: true }).waitFor()
      assert.ok(modelRequests.every(item => item.model === '本地小模型乙' && item.stream === true))
      await button(helper, 'AI 模型设置').click()
      await settings.getByLabel('使用方式').selectOption('off')
      await button(settings, '保存 AI 设置').click()
      await button(settings, '关闭设置').click()
      await helper.waitFor()
      const calls = modelRequests.length
      await input.fill('搜葬送的芙莉莲')
      await input.press('Enter')
      await helper.getByRole('heading', { name: '番库中未找到匹配的季度' }).waitFor()
      assert.equal(modelRequests.length, calls)
      assert.deepEqual(opened.errors, [])
    } finally {
      await page?.context().close()
    }
  })

  await check('AI 基础设置：显式切到云端，关闭流式，测试与使用均按所选模式发送', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 700 }, serviceWorkers: 'block' })
    try {
      await page.route('**/api/assistant/status', route => route.fulfill({ json: { ok: true, configured: false, model: null, cloudModel: '云端验收模型' } }))
      const requests = []
      await page.route('**/api/assistant/test', route => {
        requests.push(route.request().postDataJSON())
        return route.fulfill({ json: { ok: true, model: '云端验收模型', streamed: false, milliseconds: 98, usage: { input: 950, output: 24, cached: 760 } } })
      })
      await page.route('**/api/assistant/step', route => {
        const body = route.request().postDataJSON()
        requests.push({ ...body, accept: route.request().headers().accept })
        if (!body.correction) return route.fulfill({ status: 422, json: { ok: false, error: '测试矫正', usage: { input: 600, output: 12, cached: 0 } } })
        return route.fulfill({ json: { ok: true, model: '云端验收模型', next: { kind: 'answer', args: { message: '这是云端测试回答。', sources: null } }, usage: { input: 900, output: 28, cached: 768 } } })
      })
      const settings = await openSettings(page, 'AI 助手')
      await allowTwoMockCalls(settings)
      await settings.getByRole('option', { name: '云端模型 · 云端验收模型' }).waitFor({ state: 'attached' })
      await settings.getByLabel('使用方式').selectOption('cloud')
      await settings.getByRole('note').getByText(/请求文字会发给所选服务商/).waitFor()
      await settings.getByRole('checkbox', { name: '启用流式响应' }).uncheck()
      await button(settings, '测试文字连接').click()
      await settings.getByText('文字连接通过 · 云端验收模型 · 收到完整响应 · 98 ms · 输入缓存命中 80%（760 / 950） · 输入 950 / 输出 24 tokens').waitFor()
      assert.deepEqual(requests[0], { engine: 'cloud', streaming: false })
      await button(settings, '保存 AI 设置').click()
      await button(settings, '关闭设置').click()
      await button(page, 'AI 助手').click()
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      await helper.getByText('云端 · 云端验收模型').waitFor()
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      await input.fill('测试一下有没有这部番')
      await input.press('Enter')
      await helper.getByText('这是云端测试回答。').waitFor()
      await helper.getByText('缓存命中 51.2%', { exact: true }).click()
      await helper.getByText('1,500 / 40 tokens', { exact: true }).waitFor()
      await helper.getByText('768 / 732 tokens', { exact: true }).waitFor()
      await helper.getByText('2 次', { exact: true }).waitFor()
      assert.ok(requests[2].correction.includes('测试矫正'))
      assert.equal(requests[1].engine, 'cloud')
      assert.equal(requests[1].accept, 'application/json')
      assert.equal(requests[1].modelConfig, undefined)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 应用动作：一句话收录、截图粘贴及多来源匹配与去重', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 720 }, serviceWorkers: 'block' })
    const textTitle = '验收文字收录专用番'
    const imageTitle = '验收截图收录专用番'
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQXcAAAAASUVORK5CYII='
    const inputs = []
    try {
      await restore(page, { ...snapshot, seasons: [{ ...snapshot.seasons[0], source: 'bgm', sourceId: 19000, sourceTitle: title }] })
      for (const [keyword, id] of [[textTitle, 19001], [imageTitle, 19002]]) {
        await page.route(url => url.pathname === '/api/bgm/search' && url.searchParams.get('kw') === keyword,
          route => route.fulfill({ json: { ok: true, items: [{ title: keyword, seasonId: id, source: 'bgm', type: 'tv', totalEps: 12, airedEps: 12 }] } }))
      }
      await page.route('**/api/assistant/status', route => route.fulfill({ json: { ok: true, model: '验收模型', appActions: true, imageInput: true } }))
      await page.route('**/api/assistant/step', route => {
        const input = route.request().postDataJSON()
        inputs.push(input)
        const works = input.image ? [{ title: imageTitle, watched: null, status: 'wish' }]
          : [{ title: textTitle, watched: 3, status: 'watching' }, { title, watched: null, status: null }]
        return route.fulfill({ json: { ok: true, next: { kind: 'collect_works', args: { works } } } })
      })
      await button(page, 'AI 助手').click()
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      async function readCollection(count) {
        const [works, seasons] = await page.evaluate(() => new Promise((resolve, reject) => {
          const request = indexedDB.open('anime-log')
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction(['works', 'seasons'], 'readonly')
            const works = tx.objectStore('works').getAll()
            const seasons = tx.objectStore('seasons').getAll()
            tx.oncomplete = () => { db.close(); resolve([works.result, seasons.result]) }
            tx.onerror = () => { db.close(); reject(tx.error) }
          }
        }))
        assert.equal(works.length, count)
        return seasons
      }
      await input.fill(`把《${textTitle}》设为在追，已经看了三集。还有《${title}》也放到番库。`)
      await input.press('Enter')
      await helper.getByText('待核对收录 · 2 部').waitFor()
      await helper.getByText(/已在库/).waitFor()
      await helper.getByText('在追 · 已看 3 集', { exact: true }).waitFor()
      await readCollection(1)
      await button(helper, '收录 1 部').click()
      await helper.locator('.assistant-reply').getByText('已收录 1 个条目。', { exact: true }).waitFor()
      const tracked = (await readCollection(2)).find(season => season.sourceId === 19001)
      assert.equal(tracked?.status, 'watching')
      assert.equal(tracked?.watchedEps, 3)
      await input.evaluate((el, encoded) => {
        const data = new DataTransfer()
        const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
        data.items.add(new File([bytes], '追番截图.png', { type: 'image/png' }))
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, png)
      await helper.getByText('追番截图.png').waitFor()
      await input.fill('照截图把这部加入想看')
      await input.press('Enter')
      await helper.getByRole('heading', { name: '待核对收录 · 1 部' }).waitFor()
      assert.equal(inputs.at(-1).image, `data:image/png;base64,${png}`)
      assert.equal(inputs.at(-1).appActions, true)
      await button(helper, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await button(helper, '历史对话').click()
      await helper.locator('.assistant-conversation-item .assistant-row').filter({ hasText: textTitle }).click()
      await helper.getByRole('heading', { name: '待核对收录 · 1 部' }).waitFor()
      assert.equal(inputs.length, 2)
      await button(helper, '收录 1 部').click()
      await helper.locator('.assistant-reply').getByText('已收录 1 个条目。', { exact: true }).waitFor()
      const wished = (await readCollection(3)).find(season => season.sourceId === 19002)
      assert.equal(wished?.status, 'wish')
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 附件：混合多选、输入框图片粘贴、限制、移除及历史正文脱敏', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 720 }, serviceWorkers: 'block' })
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l6sAAAAASUVORK5CYII='
    const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
    const documentText = '# 附件回归私密正文\n这是一段有唯一标记的长文内容，模型会只引用中间的敏感片段而不是整份文件。必须确保这一段不会出现在历史记录或下一轮模型请求。'
    const privateExcerpt = documentText.slice(17, 67)
    const received = []
    try {
      await page.route('**/api/assistant/status', route => route.fulfill({ json: { ok: true, model: '附件验收模型', appActions: true, imageInput: true, imageMaxCount: 4 } }))
      await page.route('**/api/assistant/step', route => {
        const request = route.request().postDataJSON()
        received.push(request)
        const message = request.documents ? `多张图片已比对。\n引用内容：${privateExcerpt}` : '续聊已收到。'
        return route.fulfill({ json: { ok: true, next: { kind: 'answer', args: { message, sources: null } } } })
      })
      await button(page, 'AI 助手').click()
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      await helper.getByText('附件验收模型').waitFor()
      const chooser = helper.locator('input[type=file]')
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      const queue = helper.getByRole('region', { name: '待发送附件' })
      const file = (name, data, mimeType) => ({ name, buffer: Buffer.from(data, 'base64'), mimeType })
      const textFile = { name: '分析材料.md', mimeType: 'text/markdown', buffer: Buffer.from(documentText, 'utf8') }
      const paste = (names, data) => input.evaluate((el, { names, data }) => {
        const transfer = new DataTransfer()
        for (const name of names) transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, { type: 'image/png' }))
        const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
        el.dispatchEvent(event)
        return event.defaultPrevented
      }, { names, data })
      await chooser.setInputFiles([file('第一张.png', png, 'image/png'), file('第二张.gif', gif, 'image/gif'), textFile])
      await queue.getByText('3 个附件（图片 2/4，文本文件 1/4）').waitFor()
      assert.equal(await helper.getByRole('button', { name: /^(粘贴截图|添加截图)$/ }).count(), 0)
      const plainPastePrevented = await input.evaluate(el => {
        const transfer = new DataTransfer()
        transfer.setData('text/plain', '普通文本粘贴')
        const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
        el.dispatchEvent(event)
        return event.defaultPrevented
      })
      assert.equal(plainPastePrevented, false)
      assert.equal(await paste(['剪贴板第三张.png', '剪贴板第四张.png'], png), true)
      await queue.getByText('5 个附件（图片 4/4，文本文件 1/4）').waitFor()
      await paste(['这张超限.png'], png)
      await helper.getByText(/每轮最多 4 张图片/).waitFor()
      await button(queue, '移除附件 第一张.png').click()
      await button(queue, '移除附件 剪贴板第四张.png').click()
      await queue.getByText('3 个附件（图片 2/4，文本文件 1/4）').waitFor()
      await paste(['剪贴板第五张.png'], png)
      await queue.getByText('4 个附件（图片 3/4，文本文件 1/4）').waitFor()
      assert.ok(await queue.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      if (process.env.ANIME_LOG_AI_UI_ARTIFACTS) {
        await fs.mkdir(process.env.ANIME_LOG_AI_UI_ARTIFACTS, { recursive: true })
        await page.screenshot({ path: path.join(process.env.ANIME_LOG_AI_UI_ARTIFACTS, 'assistant-multi-image-320.png') })
      }
      await input.fill('读取材料并识别截图上的作品')
      await button(helper, '发送').click()
      await helper.getByText('多张图片已比对。').waitFor()
      assert.deepEqual(received[0].images, [`data:image/gif;base64,${gif}`, `data:image/png;base64,${png}`, `data:image/png;base64,${png}`])
      assert.equal(received[0].image, undefined)
      assert.deepEqual(received[0].documents, [{ name: '分析材料.md', mime: 'text/markdown', text: documentText }])
      await queue.waitFor({ state: 'hidden' })
      const persisted = await page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('anime-log')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const database = request.result
          const read = database.transaction('assistantConversations').objectStore('assistantConversations').getAll()
          read.onsuccess = () => { database.close(); resolve(read.result) }
          read.onerror = () => { database.close(); reject(read.error) }
        }
      }))
      assert.equal(persisted[0].turns[0].documentCount, 1)
      assert.ok(!JSON.stringify(persisted).includes(privateExcerpt))
      assert.ok(!JSON.stringify(persisted).includes('data:image/'))
      await button(helper, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await button(helper, '历史对话').click()
      await helper.locator('.assistant-conversation-item .assistant-row').filter({ hasText: '读取材料并识别截图上的作品' }).click()
      await helper.getByText('附带图片 3 张、文件 1 个').waitFor()
      const storedReply = await helper.locator('.assistant-reply').innerText()
      assert.doesNotMatch(storedReply, /附件回归私密正文|唯一标记|敏感片段/)
      assert.match(storedReply, /附件原文已省略/)
      await button(helper, '改一下').click()
      await helper.getByText('原附件未保留；如需重新分析，请再次添加。').waitFor()
      assert.equal(await queue.count(), 0)
      await chooser.setInputFiles({ name: 'unsupported.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not parsed') })
      await helper.getByText(/支持 PNG、JPEG、WebP、GIF 图片/).waitFor()
      await button(helper, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await button(helper, '历史对话').click()
      await helper.locator('.assistant-conversation-item .assistant-row').filter({ hasText: '读取材料并识别截图上的作品' }).click()
      await input.fill('再给一句建议')
      await input.press('Enter')
      await helper.getByText('续聊已收到。', { exact: true }).waitFor()
      assert.deepEqual(received[1].history, [{ question: '读取材料并识别截图上的作品', answer: null }])
      assert.equal(received[1].documents, undefined)
      assert.equal(received.length, 2)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 助手：轮换推荐、分组简报、跨历史恢复多步写入及界面交接', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 720 }, colorScheme: 'dark', serviceWorkers: 'block' })
    const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
    const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
    const prompt = `把${title}多记一集，然后加入月计划`
    let modelCalls = 0
    try {
      await restore(page)
      await page.route('**/api/assistant/status', route => route.fulfill({ json: { ok: true, model: '验收模型', appActions: true, imageInput: true } }))
      await page.route('**/api/assistant/step', route => {
        modelCalls++
        const { text } = route.request().postDataJSON()
        const target = { title, season: null }
        const next = text === prompt ? { kind: 'app_sequence', args: { steps: [
          { kind: 'progress', args: { ...target, delta: 1 } }, { kind: 'addMonthPlan', args: target },
        ] } } : text === '想看看回收站' ? { kind: 'open_feature', args: { feature: 'trash', date: null } }
          : { kind: 'answer', args: { message: '这是新的对话。', sources: null } }
        return route.fulfill({ json: { ok: true, next } })
      })
      await button(page, 'AI 助手').click()
      await helper.getByRole('heading', { name: '上次记到' }).waitFor()
      assert.doesNotMatch(await helper.innerText(), /积压|待看 \d+ 集|追平|落后/)
      await button(helper, '对话').click()
      const examples = helper.locator('.assistant-examples button')
      const first = await examples.allTextContents()
      await button(helper, '换一组').click()
      const second = await examples.allTextContents()
      assert.equal(first.length, 3)
      assert.ok(second.every((value, i) => value !== first[i]))
      await examples.nth(1).click()
      assert.equal(await input.inputValue(), second[1])
      assert.equal(modelCalls, 0)
      await button(helper, '总览').click()
      await helper.getByRole('heading', { name:'随便看看' }).waitFor()
      assert.equal(await input.inputValue(),second[1])
      assert.ok(await helper.evaluate(el => [...el.querySelectorAll('.assistant-intro,.ai-overview,.assistant-content')].every(node => node.scrollWidth <= node.clientWidth + 1)))
      if (process.env.ANIME_LOG_AI_UI_ARTIFACTS) {
        const directory = process.env.ANIME_LOG_AI_UI_ARTIFACTS
        await fs.mkdir(directory, { recursive: true })
        await page.screenshot({ path: path.join(directory, 'assistant-320-dark.png') })
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.screenshot({ path: path.join(directory, 'assistant-desktop-dark.png') })
      }
      await input.fill(prompt)
      await input.press('Enter')
      await button(helper, '核对第一步').click()
      await helper.getByText('已看 1 集 → 2 集').waitFor()
      await button(helper, '确认修改').click()
      await button(helper, '继续下一步').waitFor()
      await input.fill('先问个其他问题')
      await input.press('Enter')
      await helper.getByText('这是新的对话。').waitFor()
      await helper.getByText('此前的对话（1 轮）').click()
      await button(helper, '继续核对这轮').click()
      await button(helper, '继续下一步').click()
      await helper.getByRole('heading', { name: /补番计划/ }).waitFor()
      await button(helper, '确认修改').click()
      await helper.getByText(/已加入 1 季/).waitFor()
      assert.equal(modelCalls, 2, '推进多步和恢复历史不能额外调用模型')
      await input.fill('想看看回收站')
      await input.press('Enter')
      await button(helper, '继续到番账').click()
      await helper.waitFor({ state: 'hidden' })
      await page.getByRole('heading', { name: /回收站/ }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 精确数据交接：指定主题、导入优先级、CSV、配对、同步与搬家', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 780 }, serviceWorkers: 'block' })
    const assistant = page.getByRole('dialog', { name: '番账 AI 助手' })
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    const input = assistant.getByRole('textbox', { name: '发给番账 AI 助手' })
    const next = {
      '切换到深色': { kind: 'set_preference', args: { operation: 'theme', mode: 'dark', source: null, rank: null } },
      '导入优先用 Bangumi': { kind: 'set_preference', args: { operation: 'source_order', mode: null, source: 'bgm', rank: 1 } },
      '转到 CSV 导出': { kind: 'data_workflow', args: { operation: 'export_csv' } },
      '输入另一台配对码': { kind: 'data_workflow', args: { operation: 'pair_join' } },
      '本机快照手动同步': { kind: 'data_workflow', args: { operation: 'sync_now' } },
      '在旧设备上导出搬家文件': { kind: 'open_feature', args: { feature: 'move_send', date: null } },
    }
    let inferred = 0
    const ask = async text => {
      await button(page, 'AI 助手').click(); await input.fill(text); await input.press('Enter')
      await button(assistant, '继续到番账').click()
      await assistant.waitFor({ state: 'hidden' })
    }
    try {
      await restore(page)
      await page.route('**/api/assistant/step', route => {
        inferred++
        return route.fulfill({ json: { ok: true, model: '命令验收模型', next: next[route.request().postDataJSON().text] } })
      })
      await ask('切换到深色')
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && localStorage.getItem('anime-log-theme') === 'dark')
      await ask('导入优先用 Bangumi')
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('anime-log:source-order'))[0]), 'bgm')
      await ask('转到 CSV 导出')
      await settings.waitFor()
      await page.waitForFunction(() => document.activeElement?.dataset.workflowControl === 'export_csv')
      const [download] = await Promise.all([page.waitForEvent('download'), settings.locator('[data-workflow-control=export_csv]').click()])
      assert.match(download.suggestedFilename(), /\.csv$/i)
      await button(settings, '关闭设置').click()
      await ask('输入另一台配对码')
      await settings.getByRole('textbox', { name: '六位配对码' }).waitFor()
      assert.equal(await settings.getByRole('textbox', { name: '六位配对码' }).inputValue(), '')
      await button(settings, '关闭设置').click()
      await ask('本机快照手动同步')
      assert.ok(await settings.locator('details[open] [data-workflow-control=sync_setup]').isVisible())
      await button(settings, '关闭设置').click()
      await ask('在旧设备上导出搬家文件')
      await moveDialog(page).getByRole('heading', { name: '导出旧设备的番库' }).waitFor()
      await button(moveDialog(page), '关闭搬家向导').click()
      assert.equal(inferred, Object.keys(next).length)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 精确作品交接：关联、解除、回收站恢复、手动追更与统计修复预览', async () => {
    const { page, errors } = await newPage({ viewport: { width: 1000, height: 780 }, serviceWorkers: 'block' })
    const active = { ...snapshot.seasons[0], source: 'bili', sourceId: 710001, sourceTitle: title, watchedEps: 13 }
    const deletedTitle = '回收站指定作品'
    const deletedWork = { ...snapshot.works[0], id: 'w_trash_specific', title: deletedTitle, deletedAt: stamp }
    const data = { ...snapshot, works: [snapshot.works[0], deletedWork], seasons: [active, { ...snapshot.seasons[0], id: 's_trash_specific', workId: deletedWork.id }] }
    const source = { title, source: 'bgm', seasonId: 710002, type: 'tv', totalEps: 12, airedEps: 12, yearSeason: null, cover: null }
    const assistant = page.getByRole('dialog', { name: '番账 AI 助手' })
    const input = assistant.getByRole('textbox', { name: '发给番账 AI 助手' })
    const workTarget = { title, season: null }
    const commands = {
      '查看来源对比': { kind: 'source_workflow', args: { ...workTarget, source: 'bgm', operation: 'compare', keyword: null } },
      '关联对应 Bangumi 来源': { kind: 'source_workflow', args: { ...workTarget, source: 'bgm', operation: 'link', keyword: null } },
      '解除 Bangumi 关联': { kind: 'unlink_source', args: { ...workTarget, source: 'bgm', linkTitle: null } },
      '恢复指定回收站作品': { kind: 'trash_workflow', args: { title: deletedTitle, season: null, operation: 'restore', scope: 'work' } },
      '把目标加入手动追更': { kind: 'manage_queue', args: { ...workTarget, operation: 'calendar_add' } },
      '按体检修正超出集数的进度': { kind: 'audit_workflow', args: { issue: 'over' } },
    }
    const ask = async text => { await button(page, 'AI 助手').click(); await input.fill(text); await input.press('Enter') }
    const handoff = async text => { await ask(text); await button(assistant, '继续到番账').click(); await assistant.waitFor({ state: 'hidden' }) }
    const read = name => page.evaluate(name => new Promise((resolve, reject) => {
      const request = indexedDB.open('anime-log')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result; const tx = db.transaction(name); const result = tx.objectStore(name).getAll()
        tx.oncomplete = () => { db.close(); resolve(result.result) }; tx.onerror = () => { db.close(); reject(tx.error) }
      }
    }), name)
    try {
      await restore(page, data)
      await page.route(url => url.pathname === '/api/bgm/search' && url.searchParams.get('kw') === title, route => route.fulfill({ json: { ok: true, items: [source] } }))
      await page.route(url => url.pathname === '/api/bgm/subject' && url.searchParams.get('id') === '710002', route => route.fulfill({ json: { ok: true, ...source } }))
      await page.route('**/api/assistant/step', route => route.fulfill({ json: { ok: true, next: commands[route.request().postDataJSON().text] } }))
      await handoff('查看来源对比')
      const compare = page.getByRole('dialog', { name: '比较来源' })
      await compare.waitFor()
      assert.equal(await compare.getByRole('button', { name: /收录|关联|切换/ }).count(), 0)
      await button(compare, '取消').click()
      await handoff('关联对应 Bangumi 来源')
      const link = page.getByRole('dialog', { name: '关联备用来源' })
      assert.equal((await read('seasons')).find(s => s.id === seasonId).sourceLinks?.length ?? 0, 0)
      await button(link, '确认是同一条，关联来源').click()
      await link.waitFor({ state: 'hidden' })
      assert.equal((await read('seasons')).find(s => s.id === seasonId).sourceLinks?.[0].key, 'bgm:710002')
      await ask('解除 Bangumi 关联')
      await assistant.getByText('主来源、已看进度和观看记录保留。').waitFor()
      await button(assistant, '确认修改').click()
      await assistant.getByText(/已解除「发版验收甲」关联/).waitFor()
      assert.equal((await read('seasons')).find(s => s.id === seasonId).sourceId, 710001)
      assert.deepEqual((await read('seasons')).find(s => s.id === seasonId).sourceLinks, [])
      await button(assistant, '关闭 AI 助手').click()
      await handoff('恢复指定回收站作品')
      const trash = page.locator('.trash-sheet').filter({ has: page.getByRole('heading', { name: '回收站', exact: true }) })
      await trash.getByText(deletedTitle, { exact: true }).waitFor()
      assert.ok((await read('works')).find(w => w.id === deletedWork.id).deletedAt)
      await button(trash, '恢复').click()
      await trash.getByText(/指定条目已变化/).waitFor()
      assert.equal((await read('works')).find(w => w.id === deletedWork.id).deletedAt, null)
      await button(trash, '关闭').click()
      await handoff('把目标加入手动追更')
      const picker = page.getByRole('dialog', { name: '选择追更作品' })
      await picker.getByText('已选 1 季').waitFor()
      assert.equal(await page.evaluate(() => localStorage.getItem('anime-log-calendar-picked')), null)
      await button(picker, '保存选择').click()
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('anime-log-calendar-picked'))), [seasonId])
      await handoff('按体检修正超出集数的进度')
      await page.getByRole('heading', { name: '把超出的进度压回总集数' }).waitFor()
      assert.equal((await read('seasons')).find(s => s.id === seasonId).watchedEps, 13, '交接只应展示修复预览')
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 返工复验：模糊删除需点选、带过滤的批量预览保留目标、未核实来源不能覆盖', async () => {
    const { page, errors } = await newPage({ viewport: { width: 1000, height: 780 }, serviceWorkers: 'block' })
    const data = { ...snapshot, works: [{ ...snapshot.works[0], origin: 'jp' }] }
    const assistant = page.getByRole('dialog', { name: '番账 AI 助手' })
    const input = assistant.getByRole('textbox', { name: '发给番账 AI 助手' })
    const foreign = { seasonId: 710099, source: 'bgm', title: '完全无关的候选', type: 'tv', totalEps: 12, airedEps: 12, yearSeason: null }
    const target = { title, season: null }
    const filter = { status: null, type: null, region: null }
    const commands = {
      '批量删除发版验收': { kind: 'select_library_batch', args: { operation: 'delete', works: [{ title: '发版验收', season: null }], ...filter } },
      '把发版验收甲设为已看 4 集': { kind: 'apply_library_batch', args: { operation: 'progress', works: [target], ...filter, change: null, count: 4 } },
      '把发版验收甲的主来源换过去': { kind: 'source_workflow', args: { ...target, source: 'bgm', operation: 'switch', keyword: foreign.title } },
    }
    const ask = async text => { await button(page, 'AI 助手').click(); await input.fill(text); await input.press('Enter') }
    const handoff = async () => { await button(assistant, '继续到番账').click(); await assistant.waitFor({ state: 'hidden' }) }
    try {
      await restore(page, data)
      await page.route(url => url.pathname === '/api/bgm/search' && url.searchParams.get('kw') === foreign.title, route => route.fulfill({ json: { ok: true, items: [foreign] } }))
      await page.route('**/api/assistant/step', route => route.fulfill({ json: { ok: true, next: commands[route.request().postDataJSON().text] } }))
      await ask('批量删除发版验收')
      await assistant.getByRole('heading', { name: /请选择.*对应的季度/ }).waitFor()
      assert.equal(await button(assistant, '继续到番账').count(), 0)
      await assistant.getByRole('button', { name: /发版验收甲/ }).click()
      await handoff()
      const batch = page.locator('.batch-pop')
      await batch.getByRole('list', { name: '将操作的季度' }).getByText(/发版验收甲/).waitFor()
      await page.keyboard.press('Escape')
      await batch.waitFor({ state: 'hidden' })
      await page.evaluate(() => { localStorage.setItem('anime-log-type:library', 'movie'); localStorage.setItem('anime-log-region', 'cn') })
      await page.reload()
      await ask('把发版验收甲设为已看 4 集')
      await handoff()
      await batch.getByRole('spinbutton').waitFor()
      assert.equal(await batch.getByRole('spinbutton').inputValue(), '4')
      await batch.getByRole('list', { name: '将操作的季度' }).getByText(/发版验收甲/).waitFor()
      await button(batch, '设为第 4 集').click()
      await batch.waitFor({ state: 'hidden' })
      await ask('把发版验收甲的主来源换过去')
      await handoff()
      const change = page.getByRole('dialog', { name: '切换主来源' })
      await change.getByText('完全无关的候选', { exact: true }).waitFor()
      assert.ok(await button(change, '确认切换主来源').isDisabled())
      await button(change, '取消').click()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 返工复验：观看安排可继续，两个作品各自解析季度，历史恢复不重跑模型', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 780 }, serviceWorkers: 'block' })
    const other = { ...snapshot.works[0], id: 'release_2', title: '独立的另一部' }
    const data = { ...snapshot, works: [...snapshot.works, other], seasons: [...snapshot.seasons,
      { ...snapshot.seasons[0], id: 'release_s2', label: '第 2 季', order: 2 }, { ...snapshot.seasons[0], id: 'release_other_s1', workId: other.id }] }
    const prompt = `先安排今晚，再为${title}第二季和${other.title}各记一集`
    const mismatched = `为《${title}》第二季记一集，再打开月计划`
    let inferred = 0
    const assistant = page.getByRole('dialog', { name: '番账 AI 助手' })
    try {
      await restore(page, data)
      await page.route('**/api/assistant/step', route => {
        inferred++
        if (route.request().postDataJSON().text === mismatched) return route.fulfill({ json: { ok: true, next: { kind: 'app_sequence', args: { steps: [
          { kind: 'progress', args: { title, season: 1, delta: 1 } }, { kind: 'open_feature', args: { feature: 'month_plan', date: null } },
        ] } } } })
        return route.fulfill({ json: { ok: true, next: { kind: 'app_sequence', args: { steps: [
          { kind: 'watchArrangement', args: { when: 'today', weekday: null, minutes: 45, priority: 'monthPlan' } },
          { kind: 'progress', args: { title, season: 2, delta: 1 } }, { kind: 'progress', args: { title: other.title, season: null, delta: 1 } },
        ] } } } })
      })
      await button(page, 'AI 助手').click()
      const input = assistant.getByRole('textbox', { name: '发给番账 AI 助手' })
      await input.fill(prompt); await input.press('Enter')
      await button(assistant, '核对第一步').click()
      await button(assistant, '已核对，继续').click({ timeout: 15000 })
      await button(assistant, '继续下一步').click()
      await assistant.getByRole('heading', { name: /第 2 季/ }).waitFor()
      await button(assistant, '确认修改').click()
      await assistant.getByText(/已看 2 集/).waitFor()
      await button(assistant, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await button(assistant, '历史对话').click()
      await assistant.locator('.assistant-conversation-item .assistant-row').filter({ hasText: '先安排今晚' }).click()
      await button(assistant, '继续下一步').click()
      await assistant.getByRole('heading', { name: `${other.title} · 第 1 季`, exact: true }).waitFor()
      await button(assistant, '确认修改').click()
      await assistant.getByText(/独立的另一部.*已看 2 集/).waitFor()
      assert.equal(inferred, 1)
      await input.fill(mismatched); await input.press('Enter')
      await button(assistant, '核对第一步').click()
      await assistant.getByText(/请求的季度与模型选出的季度不一致/).waitFor()
      assert.equal(await button(assistant, '确认修改').count(), 0)
      await button(assistant, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await button(assistant, '历史对话').click()
      await assistant.locator('.assistant-conversation-item .assistant-row').filter({ hasText: '先安排今晚' }).click()
      await button(assistant, '重新核对操作').click()
      await assistant.getByText(/请求的季度与模型选出的季度不一致/).waitFor()
      assert.equal(await button(assistant, '确认修改').count(), 0)
      assert.equal(inferred, 2)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 返工复验：同一周历日期可重复定位，抽卡请求跨日不会再执行', async () => {
    const { page, errors } = await newPage({ viewport: { width: 900, height: 760 }, timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' })
    const other = { ...snapshot.works[0], id: 'release_draw_w2', title: '另一张测试卡' }
    const otherSeason = { ...snapshot.seasons[0], id: 'release_draw_s2', workId: other.id }
    const data = { ...snapshot, works: [...snapshot.works, other], seasons: [...snapshot.seasons, otherSeason] }
    const assistant = page.getByRole('dialog', { name: '番账 AI 助手' })
    try {
      await restore(page, data)
      await page.clock.install({ time: new Date('2026-12-15T23:59:35+08:00') })
      await page.evaluate(ids => localStorage.setItem('anime-log-watch-draw', JSON.stringify({ selected: ids.map(id => 'season:' + id), drawn: [], last: null, temporary: [] })), [seasonId, otherSeason.id])
      await page.route('**/api/assistant/step', route => route.fulfill({ json: { ok: true, next: route.request().postDataJSON().text === '给我抽一张卡'
        ? { kind: 'open_feature', args: { feature: 'draw_one', date: null } }
        : { kind: 'open_feature', args: { feature: 'calendar', date: '2026-12-18' } } } }))
      const ask = async text => {
        await button(page, 'AI 助手').click()
        const input = assistant.getByRole('textbox', { name: '发给番账 AI 助手' })
        await input.fill(text); await input.press('Enter')
        await button(assistant, '继续到番账').click()
        await assistant.waitFor({ state: 'hidden' })
      }
      await ask('打开 12 月 18 日周历')
      const selectedDate = page.locator('#weekly-selected')
      await page.waitForFunction(() => document.getElementById('weekly-selected')?.textContent?.includes('18'))
      await button(page, '回今天').click()
      assert.equal(await selectedDate.textContent(), '今天日程')
      await ask('打开 12 月 18 日周历')
      await page.waitForFunction(() => document.getElementById('weekly-selected')?.textContent?.includes('18'))
      await ask('给我抽一张卡')
      const draw = page.getByRole('dialog', { name: '今晚抽一张' })
      await draw.getByText('本轮还剩 1 张').waitFor()
      const drawn = () => page.evaluate(() => JSON.parse(localStorage.getItem('anime-log-watch-draw')).drawn)
      const before = await drawn()
      assert.equal(before.length, 1)
      await button(draw, '关闭抽卡').click()
      await page.clock.fastForward(65_000)
      await page.waitForFunction(() => document.querySelector('.weekly-header span')?.textContent?.includes('16'))
      assert.deepEqual(await drawn(), before)
      assert.equal(await draw.isVisible(), false)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 返工复验：跨作品主来源冲突等待核对完成再打开确认', async () => {
    const { page, errors } = await newPage({ viewport: { width: 880, height: 780 }, serviceWorkers: 'block' })
    const assistant = page.getByRole('dialog', { name: '番账 AI 助手' })
    const other = { ...snapshot.works[0], id: 'release_cross_work', title: '疑似同源的另一部' }
    const main = { ...snapshot.seasons[0], source: 'bgm', sourceId: 77001, sourceTitle: title }
    const second = { ...main, id: 'release_cross_s2', label: '第 2 季', order: 2, sourceId: 77002 }
    const conflict = { ...main, id: 'release_cross_conflict', workId: other.id }
    const hold = Promise.withResolvers()
    try {
      await restore(page, { ...snapshot, works: [...snapshot.works, other], seasons: [main, second, conflict] })
      await page.route(url => url.pathname === '/api/bgm/subject' || url.pathname === '/api/bgm/meta', async route => {
        await hold.promise
        return route.fulfill({ json: { ok: true, items: {} } })
      })
      await page.route('**/api/assistant/step', route => route.fulfill({ json: { ok: true, next: { kind: 'audit_workflow', args: { issue: 'cross' } } } }))
      await button(page, 'AI 助手').click()
      const input = assistant.getByRole('textbox', { name: '发给番账 AI 助手' })
      await input.fill('检查不同作品有没有共用主来源'); await input.press('Enter')
      await button(assistant, '继续到番账').click()
      await page.getByText('正在核对所选体检项…').waitFor()
      assert.equal(await page.getByRole('heading', { name: '核对跨作品的主来源键' }).count(), 0)
      hold.resolve()
      await page.getByRole('heading', { name: '核对跨作品的主来源键' }).waitFor({ timeout: 12000 })
      assert.deepEqual(errors, [])
    } finally { hold.resolve(); await page.context().close() }
  })

  await check('AI 助手：实时查询、历史跨刷新恢复、缓存缺失与零命中', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 720 }, serviceWorkers: 'block' })
    const research = Promise.withResolvers()
    const answer = Promise.withResolvers()
    let supported = true
    const calls = []
    const original = '查《测试动画》的条目'
    try {
      await page.evaluate(() => localStorage.setItem('anime-log-assistant-model-v1', JSON.stringify({ mode: 'cloud',
        connection: { base: 'http://127.0.0.1:8020/v1', model: '', profile: 'standard', streaming: true } })))
      await page.route('**/api/assistant/status', route => route.fulfill({ json: {
        ok: true, cloudModel: supported ? '新版验收模型' : '旧版验收模型', ...(supported && { modelUsage: true }),
      } }))
      await page.route('**/api/assistant/research', async route => {
        await research.promise
        return route.fulfill({ json: { ok: true, facts: [{ title: '测试动画', detail: '公开资料', url: 'https://bgm.tv/subject/101' }] } })
      })
      await page.route('**/api/assistant/step', async route => {
        const body = route.request().postDataJSON()
        calls.push(body)
        const next = body.text === original && !body.observations.length ? { kind: 'catalog', args: { keyword: '测试动画' } }
          : { kind: 'answer', args: { message: body.text === original ? '查到了《测试动画》。' : `已回答「${body.text}」。`, sources: body.text === original ? 'S1' : null } }
        if (body.text === original && body.observations.length) await answer.promise
        const result = { ok: true, next, ...(body.text === original && { usage: { input: 800, output: 22, cached: 0 } }) }
        return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'result', ...result }) + '\n' })
      })
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      async function send(question) { await input.fill(question); await button(helper, '发送').click() }
      async function openHistoryItem(title) {
        await button(helper, '历史对话').click()
        await helper.locator('.assistant-conversation-item .assistant-row').filter({ hasText: title }).click()
      }
      await button(page, 'AI 助手').click()
      await helper.getByText('云端 · 新版验收模型').waitFor()
      await button(helper, '关闭 AI 助手').click()
      const costSettings = await openSettings(page, 'AI 助手')
      await allowTwoMockCalls(costSettings)
      await button(costSettings, '关闭设置').click()
      await button(page, 'AI 助手').click()
      await send(original)
      await helper.getByRole('status').filter({ hasText: '正在查询 Bangumi 目录 · 测试动画' }).waitFor()
      research.resolve()
      await helper.getByText('返回 1 条资料', { exact: true }).waitFor()
      await helper.getByRole('status').filter({ hasText: '正在等待模型' }).waitFor()
      answer.resolve()
      await helper.getByText('查到了《测试动画》。', { exact: true }).waitFor()
      await helper.getByText('执行过程', { exact: true }).click()
      await helper.getByText('返回 1 条资料', { exact: true }).waitFor()
      await helper.getByText('缓存命中 0%', { exact: true }).click()
      await helper.getByText('0 / 1,600 tokens', { exact: true }).waitFor()
      await button(helper, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await openHistoryItem(original)
      await helper.getByText('查到了《测试动画》。', { exact: true }).waitFor()
      assert.equal(calls.length, 2)

      supported = false
      await page.reload()
      await button(page, 'AI 助手').click()
      await helper.getByText('云端 · 旧版验收模型').waitFor()
      await openHistoryItem(original)
      await helper.getByText('缓存命中 0%', { exact: true }).waitFor()
      await helper.getByText('来源 1', { exact: true }).click()
      assert.equal(await helper.getByRole('link', { name: '测试动画', exact: true }).getAttribute('href'), 'https://bgm.tv/subject/101')
      assert.equal(calls.length, 2)
      await send('接着问原会话')
      await helper.getByText('后端待更新', { exact: true }).waitFor()
      assert.deepEqual(calls.at(-1).history, [{ question: original, answer: '查到了《测试动画》。' }])
      await button(helper, '新对话').click()
      await send('这是独立会话')
      await helper.getByText('已回答「这是独立会话」。', { exact: true }).waitFor()
      assert.deepEqual(calls.at(-1).history, [])

      supported = true
      await button(helper, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await helper.getByText('云端 · 新版验收模型').waitFor()
      await openHistoryItem(original)
      await helper.getByText('已回答「接着问原会话」。', { exact: true }).waitFor()
      await helper.getByText('后端待更新', { exact: true }).waitFor()
      await button(helper, '改一下').click()
      await send('改写原会话的最后一问')
      await helper.getByText('缓存未报告', { exact: true }).waitFor()
      assert.deepEqual(calls.at(-1).history, [{ question: original, answer: '查到了《测试动画》。' }])
      await helper.getByText('此前的对话（1 轮）', { exact: true }).click()
      await helper.getByText('查到了《测试动画》。', { exact: true }).waitFor()
      assert.equal(await helper.getByText('接着问原会话', { exact: true }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      research.resolve()
      answer.resolve()
      await page.context().close()
    }
  })

  if (process.platform === 'win32') await check('AI 云端配置：本机加密保存、密钥不回显、换地址和清除', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 700 }, serviceWorkers: 'block' })
    const key = 'release-test-only-cloud-key'
    const address = 'https://cloud.example/v1'
    const endpoint = `${base}/api/assistant/cloud-settings`
    const file = path.join(cwd, 'release-cloud.dpapi')
    try {
      for (const headers of [{ Origin: 'http://not-the-app.example' }, { 'x-forwarded-for': '192.168.1.9' }]) {
        const denied = await fetch(endpoint, { method: 'DELETE', headers })
        assert.equal(denied.status, 403)
      }
      let settings = await openSettings(page, 'AI 助手')
      await settings.getByLabel('使用方式').selectOption('cloud')
      await settings.getByLabel('云端 API 基础地址').fill(address)
      await settings.getByLabel('云端模型 ID').fill('配置验收模型')
      assert.ok(await button(settings, '保存 AI 设置').isDisabled())
      const password = settings.getByLabel('云端 API Key')
      assert.equal(await password.getAttribute('type'), 'password')
      await password.fill(key)
      await button(settings, '保存 AI 设置').click()
      await settings.getByText('云端配置已加密保存，下次提问时生效。').waitFor()
      assert.equal(await password.inputValue(), '')
      const ciphertext = await fs.readFile(file, 'utf8')
      assert.match(ciphertext, /^anime-log-cloud-dpapi-v1:/)
      assert.ok(!Buffer.from(ciphertext.split(':')[1], 'base64').includes(Buffer.from(key)))
      const state = await fetch(`${base}/api/assistant/status`)
      assert.equal(state.headers.get('cache-control'), 'no-store')
      const json = await state.text()
      assert.ok(!json.includes(key))
      assert.equal(JSON.parse(json).cloudModel, '配置验收模型')
      const browsers = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))
      assert.ok(!browsers.includes(key))
      await page.reload()
      settings = await openSettings(page, 'AI 助手')
      const apiAddress = settings.getByLabel('云端 API 基础地址')
      await settings.getByRole('option', { name: '云端模型 · 配置验收模型' }).waitFor({ state: 'attached' })
      assert.equal(await apiAddress.inputValue(), address)
      assert.equal(await settings.getByLabel('云端 API Key').inputValue(), '')
      await apiAddress.fill('https://other.example/v1')
      assert.ok(await button(settings, '保存 AI 设置').isDisabled())
      assert.ok(await button(settings, '测试文字连接').isDisabled())
      page.once('dialog', dialog => dialog.accept())
      await button(settings, '清除本机云端配置').click()
      await settings.getByText('已清除本机云端配置。').waitFor()
      await assert.rejects(fs.access(file), { code: 'ENOENT' })
      const removed = await (await fetch(`${base}/api/assistant/status`)).json()
      assert.equal(removed.cloudModel, null)
      assert.equal(removed.cloud.source, 'none')
      assert.deepEqual(errors, [])
    } finally { await page.context().close(); await fs.unlink(file).catch(() => {}) }
  })

  await check('AI 观看安排：已播证据、时间估算、旧计划迁移与双标签即时更新', async () => {
    const context = await browser.newContext({ viewport: { width: 320, height: 760 }, serviceWorkers: 'block' })
    const fixed = new Date('2026-12-15T20:00:00+08:00')
    const titles = ['新集追更验收', '旧月计划验收', '周历并发添加验收']
    const data = { ...snapshot, works: titles.map((title, i) => ({ ...snapshot.works[0], id: `arrange-work-${i}`, title })),
      seasons: titles.map((_, i) => ({ ...snapshot.seasons[0], id: `arrange-season-${i}`, workId: `arrange-work-${i}`,
        airedEps: 7, source: i === 0 ? 'bili' : undefined, sourceId: i === 0 ? 95101 : undefined })) }
    try {
      const opened = await newPage({}, context)
      const page = opened.page
      await page.clock.setFixedTime(fixed)
      await page.evaluate(() => localStorage.setItem('anime-log-watch-plan-2026-12', JSON.stringify(['season:arrange-season-1'])))
      await page.route('**/api/bili/timeline', route => route.fulfill({ json: { ok: true, fetchedAt: fixed.getTime(), dates: ['2026-12-15'],
        items: [{ key: 'arrange-new', title: titles[0], date: '2026-12-15', time: '18:00', episode: '第 7 集',
          published: true, delayed: false, seasonId: 95101, episodeId: 7 }] } }))
      await context.route('**/api/platform/schedule?*', route => route.fulfill({ json: { ok: true, fetchedAt: fixed.getTime(), dates: ['2026-12-15'], items: [] } }))
      await restore(page, data)
      await useRuleMode(page)
      const other = await newPage({}, context)
      const calendar = other.page
      await calendar.clock.setFixedTime(fixed)
      await destination(calendar, '日程').click()
      await weeklyPanel(calendar, 'r7-recommendations')
      await button(calendar, '管理计划').click()
      const plan = calendar.getByRole('dialog', { name: /月补番计划/ })
      await plan.getByText(titles[1], { exact: false }).waitFor()
      await plan.getByRole('button', { name: /从番库添加/ }).click()
      const manual = plan.getByRole('button', { name: new RegExp(titles[2]) })
      await manual.waitFor()
      await button(page, 'AI 助手').click()
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      await input.fill('今晚只有 40 分钟，看看我追的番有哪些更新，优先补月计划，帮我安排')
      await input.press('Enter')
      await helper.getByRole('heading', { name: '观看安排' }).waitFor()
      assert.equal(await helper.locator('.assistant-key-result strong').textContent(), titles[1])
      assert.equal(await helper.getByText(/第 7 集 · 已更新 · B 站国创/).isVisible(), false)
      await helper.getByText(/当天追更与排期/).click()
      if (process.env.ANIME_LOG_AI_UI_ARTIFACTS) console.log('安排排期诊断：',await helper.locator('.assistant-arrangement details').first().evaluate(el=>[el.open,el.outerHTML.slice(0,400),el.getBoundingClientRect().toJSON()]))
      await helper.getByText(/第 7 集 · 已更新 · B 站国创/).waitFor()
      await helper.getByText(/当天追更与排期/).click()
      await helper.getByText(/缺少可核实的分集时长/).waitFor()
      await helper.getByLabel('每集估算分钟').fill('20')
      await button(helper, '按估算安排').click()
      const planned = helper.locator('.assistant-arrangement-row').filter({ hasText: titles[1] })
      await planned.getByText(/建议先看 2 集 · 约 40 分钟/).waitFor()
      const candidate = helper.getByRole('checkbox', { name: `加入计划 ${titles[0]}`, exact: true })
      await candidate.check()
      await button(helper, '预览加入本月计划 · 1 季').click()
      await helper.getByRole('heading', { name: '加入 2026 年 12 月 补番计划' }).waitFor()
      assert.equal(await plan.locator('.watch-deck-list').getByText(titles[0], { exact: false }).count(), 0)
      await Promise.all([manual.click(), button(helper, '确认修改').click()])
      await helper.getByText(/已加入 1 季/).waitFor()
      for (const title of titles) await plan.locator('.watch-deck-list').getByText(title, { exact: false }).waitFor()
      await input.fill('看看我的本月计划')
      await input.press('Enter')
      await helper.getByRole('heading', { name: '2026 年 12 月 补番计划' }).waitFor()
      assert.equal(await helper.locator('.assistant-reply .assistant-row').count(), 3)
      assert.equal(await helper.evaluate(el => el.scrollWidth <= el.clientWidth), true)
      await button(helper, '关闭 AI 助手').click()
      await button(page, 'AI 助手').click()
      await button(helper, '总览').click()
      await button(helper, 'AI 模型设置').click()
      const prefs = page.getByRole('dialog',{name:'设置',exact:true})
      await prefs.getByText(/订阅管理与消息中心/).click()
      const reminders = prefs.getByRole('checkbox', { name: '显示播出变动' })
      await reminders.check()
      await button(prefs, '关闭设置').click()
      await helper.getByRole('heading', {name:'上次记到'}).waitFor()
      assert.doesNotMatch(await helper.innerText(), /积压|进度相差|待看 6 集/)
      await input.fill(`把${titles[0]}加入本月计划`)
      await input.press('Enter')
      await helper.getByRole('heading', { name: '加入 2026 年 12 月 补番计划' }).waitFor()
      await button(helper, '确认修改').click()
      await helper.getByText(/所选季度已在计划中/).waitFor()
      await input.fill('明天只有四十分钟，优先补月计划，帮我安排')
      await input.press('Enter')
      await helper.getByText('2026-12-16 · 北京时间 · 可用 40 分钟', { exact: true }).waitFor()
      await helper.getByText(/当天追更与排期/).click()
      await button(helper, '到周历看完整排期').click()
      await page.getByRole('button', { name: /^周三/ }).and(page.locator('[aria-pressed="true"]')).waitFor()

      assert.equal(await helper.getByText(/番库已播与观看进度相差 6 集/).count(), 0)
      assert.deepEqual(opened.errors, [])
      assert.deepEqual(other.errors, [])
    } finally { await context.close() }
  })

  await check('AI 对话：模型优先、用线索追问并连续查目录和分集、来源可核对', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 700 }, serviceWorkers: 'block' })
    const inputs = []
    let ruleCalls = 0
    try {
      await page.route('**/api/assistant/interpret', route => { ruleCalls++; return route.abort() })
      await page.route('**/api/assistant/step', route => {
        const input = route.request().postDataJSON()
        inputs.push(input)
        if (input.text === '我忘记片名了' && !input.correction) return route.fulfill({ status: 422, json: { ok: false, error: '模型工具参数无效' } })
        if (input.observations.length === 2) assert.equal(input.observations[1].facts[0].episode, 2)
        const next = !input.history.length ? { kind: 'answer', args: { message: '记得是哪一段情节吗？', sources: null } }
          : input.observations.length === 0 ? { kind: 'catalog', args: { keyword: '试验动画' } }
          : input.observations.length === 1 ? { kind: 'episodes', args: { subject: 101, offset: 0, clues: '车站告别' } }
          : { kind: 'answer', args: { message: '## 结论\n资料支持是**第 2 集** [S2]。\n\n- 线索吻合\n- 保留后续剧情', sources: 'S2,S999' } }
        return route.fulfill({ json: { ok: true, next, model: '对话测试模型' } })
      })
      await page.route('**/api/assistant/research', route => {
        const { kind } = route.request().postDataJSON()
        return route.fulfill({ json: { ok: true, facts: kind === 'catalog'
          ? [{ title: '试验动画', detail: '第 1 季', subject: 101, url: 'https://bgm.tv/subject/101' }]
          : [{ title: '第 2 集', detail: '车站告别', subject: 101, episode: 2, url: 'https://bgm.tv/ep/102' }] } })
      })
      await button(page, 'AI 助手').click()
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      await input.fill('搜试验动画')
      await input.press('Enter')
      await helper.getByText('记得是哪一段情节吗？').waitFor()
      await input.fill('车站告别的那段，不要剧透后面')
      await input.press('Enter')
      await helper.getByRole('heading', { name: '结论' }).waitFor()
      await helper.locator('.assistant-answer-text strong').filter({ hasText: /^第 2 集$/ }).waitFor()
      assert.equal(await helper.locator('.assistant-answer-text li').count(), 2)
      assert.doesNotMatch(await helper.locator('.assistant-reply-dialogue .assistant-answer-text').textContent(), /\[S\d+\]|\*\*|##/)
      assert.equal(await helper.getByRole('link', { name: '第 2 集', exact: true }).count(), 0)
      await helper.getByText('来源 1', { exact: true }).click()
      assert.equal(await helper.getByRole('link', { name: '第 2 集', exact: true }).getAttribute('href'), 'https://bgm.tv/ep/102')
      assert.equal(await helper.getByText('S999').count(), 0)
      assert.equal(ruleCalls, 0)
      assert.equal(inputs.at(-1).history[0].question, '搜试验动画')
      assert.ok(await helper.evaluate(el => el.scrollWidth <= el.clientWidth))
      await button(helper, '新对话').click()
      await input.fill('我忘记片名了')
      await input.press('Enter')
      await helper.getByText('记得是哪一段情节吗？').waitFor()
      assert.equal(inputs.at(-1).history.length, 0)
      assert.equal(inputs.at(-1).final, false)
      assert.match(inputs.at(-1).correction, /模型工具参数无效/)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 对话：公开候选与想看对照，不回传本机片名或进度', async () => {
    const { page, errors } = await newPage({ serviceWorkers: 'block' })
    const data = { ...snapshot, seasons: [{ ...snapshot.seasons[0], source: 'bgm', sourceId: 101, status: 'wish' }] }
    const requests = []
    const steps = []
    try {
      await restore(page, data)
      await chooseFilters(page, { status: '全库' })
      await listRow(page).waitFor()
      await page.route('**/api/assistant/step', route => {
        const body = route.request().postDataJSON()
        steps.push(body)
        const next = body.observations.length === 0 ? { kind: 'browse', args: { tags: '日常' } }
          : body.observations.length === 1 ? { kind: 'compare_library', args: { sources: 'S1', status: 'wish' } }
          : { kind: 'answer', args: { message: '今晚可试试《公开样本》[S1]。', sources: 'S1' } }
        return route.fulfill({ json: { ok: true, next, model: '对话测试模型' } })
      })
      await page.route('**/api/assistant/research', route => {
        requests.push(route.request().postDataJSON())
        return route.fulfill({ json: { ok: true, facts: [
          { title: '公开样本', detail: '日常', subject: 101, receipt: 'release-only-receipt', url: 'https://bgm.tv/subject/101' },
        ] } })
      })
      await button(page, 'AI 助手').click()
      const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
      const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
      await input.fill('想看的里面有日常番吗？')
      await input.press('Enter')
      await helper.getByText('今晚可试试《公开样本》。', { exact: true }).waitFor()
      await helper.getByText('来源 1', { exact: true }).click()
      assert.equal(requests.length, 1)
      assert.deepEqual(steps[1].observations[0].facts, [{ id: 'S1', receipt: 'release-only-receipt' }])
      assert.deepEqual(steps[2].observations[1].facts, [{ id: 'S2', title: '公开样本', detail: '[S1] · 已核对同条目：想看' }])
      assert.doesNotMatch(JSON.stringify(steps[2]), /发版验收甲|s_release|w_release|已看/)
      assert.equal(await helper.getByRole('link', { name: '公开样本', exact: true }).getAttribute('href'), 'https://bgm.tv/subject/101')
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('AI 助手：隔离模型替身通过真实应用端点解释自然语句', async () => {
    const probe = (route) => fetch(`${base}/api/assistant/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const models = await probe('models')
    assert.equal(models.status, 200)
    assert.ok((await models.json()).models.includes(fakeModel))
    const checked = await probe('test')
    const checkResult = await checked.json()
    assert.equal(checked.status, 200, JSON.stringify(checkResult))
    assert.equal(checkResult.model, fakeModel)
    assert.equal(checkResult.streamed, true)
    const response = await fetch(`${base}/api/assistant/interpret`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '我的番库里有没有葬送的芙莉莲这部动画？', contract: 2, actions: ['search', 'progress', 'schedule', 'setSchedule', 'recommend', 'unknown'] }) })
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.equal(body.model, fakeModel)
    assert.equal(body.intent.kind, 'search')
    assert.equal(body.contract, 2)
    assert.equal(body.intent.args.title, '葬送的芙莉莲')
    const arrangement = await fetch(`${base}/api/assistant/interpret`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '明天只空出四十分钟，帮我看下能追哪几部', contract: 2,
        actions: ['search', 'schedule', 'recommend', 'watchArrangement', 'readMonthPlan'] }) })
    const draft = await arrangement.json()
    assert.equal(arrangement.status, 200, JSON.stringify(draft))
    assert.equal(draft.intent.kind, 'watchArrangement')
  })

  await check('桌面周历：全库与手动追更、双源、按季度识别和记集撤销', async () => {
    const { page, errors } = await newPage({ viewport: { width: 1440, height: 800 }, serviceWorkers: 'block' })
    const weekly = page.locator('.weekly-page')
    const selected = weekly.locator('.weekly-agenda')
    const saga = '周历验收系列'
    const extra = '失落的圣诞节 OVA'
    const other = '只在平台看到的同名续作'
    const manual = '手动指定日的季度'
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(stamp)
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7
    const platformDay = (weekday % 7) + 1
    const manualDay = (platformDay % 7) + 1
    const season = (id, patch = {}) => ({ ...snapshot.seasons[0], id, workId, totalEps: 12, airedEps: 5, ...patch })
    const data = { ...snapshot, works: [{ ...snapshot.works[0], title: saga }], seasons: [
      season(seasonId, { source: 'bili', sourceId: 911001, sourceLinks: [{ key: 'bgm:911002', title: saga }] }),
      season('weekly-extra', { label: extra, order: 2, status: 'wish', kind: 'extra', mediaType: 'ova', source: 'bgm', sourceId: 911003 }),
      season('weekly-manual', { label: manual, order: 3, source: 'bgm', sourceId: 911004, airingWeekday: manualDay, airingWeekdayAt: stamp }),
    ] }
    await page.route('**/api/bgm/calendar', (route) => route.fulfill({ json: { ok: true, days: [
      { weekday: { id: weekday }, items: [{ id: 911002, name: saga }, { id: 911003, name: extra }] },
      { weekday: { id: platformDay }, items: [{ id: 911004, name: manual }] },
    ] } }))
    const event = { seasonId: 911001, episodeId: 51, date: today, time: '10:00', at: stamp - 1000,
      episode: '第 5 集', delayed: false, published: true, delayReason: '', cover: null }
    await page.route('**/api/bili/timeline', (route) => route.fulfill({ json: { ok: true, fetchedAt: stamp, dates: [today], items: [
      { ...event, key: 'main', title: saga },
      { ...event, key: 'second', title: saga, episodeId: 52, episode: '第 6 集', time: '12:00', at: stamp + 1000, published: false },
      { ...event, key: 'external', seasonId: 911005, title: other, episodeId: 72, published: false },
    ] } }))
    try {
      await restore(page, data)
      await destination(page, '日程').click()
      await selected.getByText(extra, { exact: false }).waitFor()
      await selected.getByText('第 6 集', { exact: true }).waitFor()
      assert.equal(await selected.locator('.weekly-card').count(), 3, '同季的两次更新保留，Bangumi 同日提示合并，想看 OVA 保留')
      assert.equal(await selected.getByText(other, { exact: true }).count(), 0)
      await button(weekly, '手动选择').click()
      await button(weekly, '选作品').click()
      const chooser = weekly.getByRole('dialog', { name: '选择追更作品' })
      await chooser.getByRole('textbox', { name: '搜索番库季度' }).fill('圣诞节')
      await chooser.getByRole('checkbox', { name: new RegExp(extra) }).check()
      await button(chooser, '保存选择').click()
      assert.equal(await selected.locator('.weekly-card').count(), 1)
      await selected.getByText(extra, { exact: false }).waitFor()
      await button(weekly, '平台排期').click()
      await selected.getByText(other, { exact: true }).waitFor()
      assert.equal(await selected.getByRole('button', { name: /记录一集/ }).count(), 0)
      await weekly.getByRole('group', { name: '排期来源' }).getByRole('button', { name: 'Bangumi', exact: true }).click()
      assert.equal(await selected.locator('.weekly-card').count(), 2)
      assert.equal(await selected.getByText(other, { exact: true }).count(), 0)
      await button(weekly, '我的追更').click()
      assert.equal(await selected.locator('.weekly-card').count(), 1)
      const jumpToPending = async (name) => {
        await weekly.locator('.weekly-pending').click()
        await weekly.locator('.weekly-ahead-list').getByRole('button', { name }).click()
        assert.equal(await button(weekly, '我的追更').getAttribute('aria-pressed'), 'true')
        assert.equal(await button(weekly, '全库作品').getAttribute('aria-pressed'), 'true')
        await page.locator('.weekly-agenda .weekly-name:focus').waitFor()
        assert.match(await page.locator('.weekly-agenda .weekly-name:focus').textContent(), name)
      }
      await button(weekly, '平台排期').click()
      assert.equal(await selected.locator('.weekly-card').count(), 2)
      await jumpToPending(new RegExp(`${saga}.*第 1 季`))
      await button(weekly, '平台排期').click()
      const days = weekly.locator('.weekly-day')
      await days.nth(platformDay - 1).click()
      await selected.getByText(manual, { exact: false }).waitFor()
      await jumpToPending(new RegExp(manual))
      assert.equal(await days.nth(manualDay - 1).getAttribute('aria-pressed'), 'true')
      await page.reload()
      await destination(page, '日程').click()
      await button(weekly, '手动选择').click()
      await selected.getByText(extra, { exact: false }).waitFor()
      assert.equal(await selected.locator('.weekly-card').count(), 1)
      await button(weekly, '全库作品').click()
      await selected.getByRole('button', { name: /记录一集，当前 1/ }).click()
      await selected.getByText('待看 3 集', { exact: true }).first().waitFor()
      await page.getByRole('button', { name: '番账', exact: true }).click()
      await page.locator('.library-pane').getByRole('button', { name: '记录一集，当前 2' }).waitFor()
      await page.locator('.toast-target').filter({ hasText: saga }).waitFor()
      await button(page, '撤销').click()
      const original = page.locator('.library-pane [data-pick-row="' + seasonId + '"]')
      await button(original, '记录一集，当前 1').waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('移动周历：320×568 首屏、单源失败、脱机缓存和空排期', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
    const weekly = page.locator('.weekly-page')
    const selected = weekly.locator('.weekly-agenda')
    const title = '这是一部用于检查手机排版的很长标题作品ABCDEFGHIJK'
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(stamp)
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7
    const plusDay = (offset) => {
      const date = new Date(`${today}T00:00:00Z`)
      date.setUTCDate(date.getUTCDate() + offset)
      return date.toISOString().slice(0, 10)
    }
    const data = { ...snapshot, works: [{ ...snapshot.works[0], title }], seasons: [
      { ...snapshot.seasons[0], source: 'bili', sourceId: 922001, totalEps: 12, airedEps: 5 },
    ] }
    let online = false
    const biliCover = 'http://i0.hdslb.com/bfs/bangumi/release-cover.jpg'
    const coverRequest = '/api/img?u=' + encodeURIComponent('https://i0.hdslb.com/bfs/bangumi/release-cover.jpg@120w_160h.jpg')
    const coverImage = await fs.readFile(path.join(root, 'public', 'icon-192.png'))
    await page.route('**/api/img?*', (route) => new URL(route.request().url()).search === new URL(coverRequest, base).search
      ? route.fulfill({ contentType: 'image/png', body: coverImage }) : route.abort())
    await page.route('**/api/bgm/calendar', (route) => route.abort())
    await page.route('**/api/bili/timeline', (route) => online ? route.fulfill({ json: { ok: true, fetchedAt: stamp, dates: [today, plusDay(weekday === 7 ? -1 : 1)], items: [
      { key: 'mobile', seasonId: 922001, episodeId: 101, title, date: today, time: '10:00', at: stamp - 1000,
        episode: '第 5 集', delayed: false, published: true, delayReason: '', cover: biliCover },
    ] } }) : route.fulfill({ status: 404, json: { ok: false } }))
    try {
      await restore(page, data)
      await destination(page, '日程').tap()
      await sourceIssue(weekly, '当前番账服务还没有 B 站排期接口')
      online = true
      await button(weekly, '重试').tap()
      await selected.getByText(title, { exact: true }).waitFor()
      await page.waitForFunction(() => document.querySelector('.weekly-agenda .weekly-cover img')?.naturalWidth > 0)
      assert.equal(await selected.locator('.weekly-cover img').getAttribute('src'), coverRequest)
      await sourceIssue(weekly, '暂时读不到 Bangumi 排期')
      await weeklyPanel(page, 'r7-recommendations', 'tap')
      const firstScreen = await page.evaluate(() => ['#watch-title', '.watch-header .watch-primary', '.watch-pick-selected', '.weekly-days', '.weekly-agenda .weekly-card']
        .every((selector) => {
          const bounds = document.querySelector(selector)?.getBoundingClientRect()
          return bounds && bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight
        }) && document.documentElement.scrollWidth <= innerWidth)
      assert.ok(firstScreen, '推荐、抽卡、日期条和首条更新全部在 320×568 首屏内')
      const plus = await selected.getByRole('button', { name: /记录一集/ }).boundingBox()
      assert.ok(plus.width >= 44 && plus.height >= 44)
      await button(weekly, '平台排期').tap()
      await weeklyPanel(page, 'r7-week-settings', 'tap')
      await weekly.getByRole('group', { name: '排期来源' }).getByRole('button', { name: 'B 站国创', exact: true }).tap()
      const days = weekly.locator('.weekly-day')
      await days.nth(weekday === 7 ? 5 : weekday).tap()
      await selected.getByText('B 站国创这一天没有排期', { exact: true }).waitFor()
      await selected.getByRole('button', { name: /^查看周.*的 B 站更新$/ }).tap()
      await selected.getByText(title, { exact: true }).waitFor()
      const outside = [0, 1, 2, 3, 4, 5, 6].find((index) => index !== weekday - 1 && index !== (weekday === 7 ? 5 : weekday))
      await days.nth(outside).tap()
      await selected.getByText('B 站国创尚未公布这一天的排期', { exact: true }).waitFor()
      await button(selected, '回今天').tap()
      online = false
      await page.reload()
      await destination(page, '日程').tap()
      await sourceIssue(weekly, 'B 站国创排期使用上次记录')
      await selected.getByText(title, { exact: true }).waitFor()
      await selected.getByRole('button', { name: new RegExp(`^${title}$`) }).tap()
      const details = weekly.getByRole('dialog', { name: title })
      await button(details, '设置更新日').tap()
      const editor = weekly.getByRole('dialog', { name: '设置更新日' })
      await button(editor, '周四').tap()
      await editor.waitFor({ state: 'hidden' })
      await weekly.getByRole('button', { name: /^周四/ }).tap()
      await selected.getByText(title, { exact: true }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('排期证据：跨周复播、周期参考、待核对与平台状态', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, serviceWorkers: 'block' })
    const shanghai = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
    const today = shanghai.format(stamp)
    const resume = shanghai.format(stamp + 14 * 86_400_000)
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7
    const name = '暂停更新的正片'
    const weekly = page.locator('.weekly-page')
    const agenda = weekly.locator('.weekly-agenda')
    const works = [name, '还没关联播出来源', '星期参考作品'].map((title, index) => ({ ...snapshot.works[0], id: `w_evidence_${index}`, title }))
    const seasons = works.map((work, index) => ({ ...snapshot.seasons[0], id: `s_evidence_${index}`, workId: work.id, airedEps: 5,
      ...(index === 0 ? { source: 'iqiyi', sourceId: 572001, pageUrl: 'https://v.qq.com/x/cover/mzc00200audit1.html' }
        : index === 2 ? { source: 'bgm', sourceId: 572003 } : { status: 'wish' }),
    }))
    await page.route('**/api/bgm/calendar', (route) => route.fulfill({ json: { ok: true, fetchedAt: stamp, days: [
      { weekday: { id: weekday }, items: [{ id: 572003, name: '星期参考作品' }] },
    ] } }))
    await page.route('**/api/platform/schedule?*', (route) => {
      const source = new URL(route.request().url()).searchParams.get('source')
      const entries = source === 'youku' ? ['一斩苍穹', '更新信息未公布的作品'].map((title, index) => ({
        title, date: today, id: `schedule-label-${index}`, key: `schedule-label-${index}`, source, cover: null, pageUrl: null,
        note: index === 0 ? '更新至22话' : '',
      })) : []
      return route.fulfill({ json: { ok: true, fetchedAt: stamp, dates: [today], items: entries, notices: source === 'tencent' ? [{
        source: 'tencent', id: 'mzc00200audit1', title: name, nextDate: resume, note: '正片暂停更新，平台已公布复播日。',
        pageUrl: 'https://v.qq.com/x/cover/mzc00200audit1.html',
      }] : [] } })
    })
    try {
      await restore(page, { ...snapshot, works, seasons })
      await destination(page, '日程').click()
      await agenda.getByText('周期参考', { exact: true }).waitFor()
      assert.equal(await agenda.getByRole('button', { name: /记录一集/ }).count(), 0)
      await weekly.getByRole('button', { name: /本周无日期/ }).click()
      const pending = weekly.locator('.weekly-unplaced')
      await pending.getByText('尚未关联播出来源', { exact: true }).waitFor()
      await pending.getByRole('button', { name: /看复播/ }).click()
      await agenda.getByText('计划复播', { exact: true }).waitFor()
      assert.equal(await agenda.getByText('星期参考作品', { exact: true }).count(), 0)
      assert.equal(await agenda.getByRole('button', { name: /记录一集/ }).count(), 0)
      await agenda.getByRole('button', { name, exact: true }).click()
      const details = weekly.getByRole('dialog', { name })
      await details.getByText(/排期核对时间/).waitFor()
      await details.getByRole('link', { name: '打开腾讯视频' }).waitFor()
      await button(details, '关闭排期详情').click()
      await button(agenda, '回今天').click()
      await agenda.getByRole('heading', { name: '周期参考', exact: true }).waitFor()
      await button(weekly, '平台排期').click()
      await weeklyPanel(page, 'r7-week-settings')
      await button(weekly.getByRole('group', { name: '排期来源' }), '优酷').click()
      await agenda.getByText('已更至第 22 集', { exact: true }).waitFor()
      assert.equal(await agenda.locator('.weekly-event-time').count(), 0)
      assert.equal(await agenda.getByText('计划更新', { exact: true }).count(), 0)
      assert.equal(await agenda.getByText('优酷', { exact: true }).count(), 0)
      const noMetadata = agenda.locator('.weekly-card').filter({ hasText: '更新信息未公布的作品' })
      assert.equal(await noMetadata.locator('.weekly-event-meta').count(), 0)
      await button(agenda, '一斩苍穹').click()
      const youkuDetails = weekly.getByRole('dialog', { name: '一斩苍穹' })
      await youkuDetails.getByText('计划更新', { exact: true }).waitFor()
      await youkuDetails.getByText(/优酷.*更新至22话/).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('周历推荐：在看人数排行、换批、本月计划与临时入池', async () => {
    const { page, errors } = await newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
    const planner = page.locator('.watch-planner')
    const pick = (name) => planner.locator('.watch-pick').filter({ has: page.getByRole('heading', { name, exact: true }) })
    const wish = '本月要看的作品'
    const titleA = '最近补看的正片'
    const titleB = '换一批的作品'
    const hotTitle = '实际在看人数第一'
    const data = { ...snapshot,
      works: [titleA, titleB, wish].map((title, i) => ({ ...snapshot.works[0], id: `plan-work-${i}`, title })),
      seasons: [titleA, titleB, wish].map((_, i) => ({ ...snapshot.seasons[0], id: `plan-season-${i}`, workId: `plan-work-${i}`,
        totalEps: 12, airedEps: i === 2 ? null : 8, status: i === 2 ? 'wish' : 'watching', lastWatchedAt: stamp - i * 1000,
        episodes: i === 0 ? [{ no: 1, title: '来源已确认的新集', publishedAt: stamp }] : [] })),
    }
    await page.route('**/api/bgm/calendar', (route) => route.fulfill({ json: { ok: true, fetchedAt: Date.now(), days: [
      { weekday: { id: 1 }, items: [{ id: 944101, name: '收藏多但在看少', collection: { collect: 80000, doing: 110 } },
        { id: 944102, name: hotTitle, collection: { collect: 30, doing: 5300 } },
        { id: 944103, name: '只提供收藏人数', collection: { collect: 200000 } }] },
    ] } }))
    try {
      await restore(page, data)
      await destination(page, '日程').click()
      await pick('本期热门').getByText(hotTitle, { exact: true }).waitFor()
      await pick('本期热门').getByText('5,300 人在看 · Bangumi', { exact: true }).waitFor()
      await pick('本期热门').getByText(/更新$/).waitFor()
      await pick('接着追').getByText(titleA, { exact: true }).waitFor()
      await page.getByRole('heading', { name: /含今天已确认更新/ }).waitFor()
      await pick('接着追').getByText(/今天已更新 · 待看/).waitFor()
      await planner.getByRole('button', { name: '换一批', exact: true }).click()
      await pick('接着追').getByText(titleB, { exact: true }).waitFor()
      await pick('本期热门').getByText(hotTitle, { exact: true }).waitFor()
      await button(planner, '管理计划').click()
      const plan = page.getByRole('dialog', { name: /月补番计划/ })
      await plan.getByRole('button', { name: /从番库添加/ }).click()
      await plan.getByRole('button', { name: new RegExp(wish) }).click()
      await button(plan, '关闭本月计划').click()
      await pick('本月计划').getByText(wish, { exact: true }).waitFor()
      await pick('本期热门').getByRole('button', { name: '加入本次抽卡' }).click()
      const draw = page.getByRole('dialog', { name: '今晚抽一张' })
      await draw.getByRole('complementary', { name: '本次卡池' }).getByText(hotTitle, { exact: false }).waitFor()
      await button(draw, '就选这部').click()
      await draw.getByRole('heading', { name: hotTitle }).waitFor()
      await draw.getByRole('button', { name: '加入想看' }).click()
      await page.locator('dialog.collect-preview').waitFor()
      await button(page.locator('dialog.collect-preview'), '取消').click()
      await page.locator('dialog.collect-preview').waitFor({ state: 'hidden' })
      await page.reload()
      await destination(page, '日程').click()
      await pick('本月计划').getByText(wish, { exact: true }).waitFor()
      await button(planner, '抽一张').click()
      await button(draw, '开始下一轮').waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('抽卡：320 像素混选、移除再加不重复、单独加入本月', async () => {
    const { page, errors } = await newPage({ viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true, colorScheme: 'dark', serviceWorkers: 'block' })
    const series = '我今晚想看的同系列加长片名'
    const data = { ...snapshot, works: [{ ...snapshot.works[0], title: series }], seasons: [
      { ...snapshot.seasons[0], id: 'draw-first', watchedEps: 0, status: 'wish' },
      { ...snapshot.seasons[0], id: 'draw-second', label: '第 2 季', order: 2, watchedEps: 1, status: 'watching' },
      { ...snapshot.seasons[0], id: 'draw-extra', label: '年末番外 OVA', order: 3, watchedEps: 0, status: 'wish', kind: 'extra', mediaType: 'ova' },
    ] }
    try {
      await restore(page, data)
      await destination(page, '日程').tap()
      await weeklyPanel(page, 'r7-recommendations', 'tap')
      await button(page, '抽一张').tap()
      const draw = page.getByRole('dialog', { name: '今晚抽一张' })
      await draw.getByRole('checkbox', { name: /第 1 季/ }).check()
      await draw.getByRole('textbox', { name: '搜索抽卡候选' }).fill('第 2 季')
      await draw.getByRole('checkbox', { name: /第 2 季/ }).check()
      await button(draw, '查看已选 2').tap()
      const deck = draw.getByRole('complementary', { name: '本次卡池' })
      assert.equal(await deck.locator('li').count(), 2)
      assert.ok(await draw.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth && dialog.getBoundingClientRect().right <= innerWidth), '窄屏抽卡对话框不应溢出')
      await button(draw, '翻开一张').tap()
      const revealed = () => draw.locator('.watch-reveal-card div > span')
      const first = await revealed().textContent()
      await button(draw, '编辑卡池').tap()
      await button(draw, '查看已选 2').tap()
      await deck.getByRole('button', { name: `移除 ${series} · ${first}` }).tap()
      await button(draw, '继续选番').tap()
      await draw.getByRole('textbox', { name: '搜索抽卡候选' }).fill(series)
      await draw.getByRole('checkbox', { name: `选入 ${series} · ${first}` }).check()
      await button(draw, '翻开一张').tap()
      const second = await revealed().textContent()
      assert.notEqual(second, first)
      await button(draw, '加入本月').tap()
      await button(draw, '已加入本月').waitFor()
      await button(draw, '本轮已抽完 · 重新洗牌').waitFor()
      await button(draw, '编辑卡池').tap()
      await draw.getByRole('textbox', { name: '搜索抽卡候选' }).fill('年末番外')
      await draw.getByRole('checkbox', { name: /年末番外 OVA/ }).check()
      await button(draw, '翻开一张').tap()
      assert.match(await revealed().textContent(), /年末番外 OVA/)
      await button(draw, '关闭抽卡').tap()
      await page.reload()
      await destination(page, '日程').tap()
      await weeklyPanel(page, 'r7-recommendations', 'tap')
      await button(page, '抽一张').tap()
      await button(draw, '查看已选 3').waitFor()
      await button(draw, '开始下一轮').waitFor()
      await button(draw, '关闭抽卡').tap()
      await button(page, '管理计划').tap()
      await page.getByRole('dialog', { name: /月补番计划/ }).getByText(/已完成 0 \/ 1 季/).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('搜索换词、清空和熔断重试', async () => {
    const { page, errors } = await newPage()
    const search = page.getByRole('textbox', { name: '搜索番库与来源' })
    let fail = false
    await page.route(/\/api\/bili\/search\?/, async (route) => {
      const q = new URL(route.request().url()).searchParams.get('kw')
      if (q === '慢速新番') {
        await sleep(900)
      }
      const item = { title: q, seasonId: 910001, source: 'bili', type: 'tv', totalEps: 12, airedEps: 12 }
      await route.fulfill({ json: fail ? { ok: false, error: '测试源不可用' } : { ok: true, items: [item] } }).catch(() => {})
    })
    try {
      await quickSearch(page)
      await submitQuick(search, '旧番测试')
      await page.locator('.cand-title').filter({ hasText: '旧番测试' }).waitFor()
      const sent = page.waitForRequest((req) => req.url().includes('/api/bili/search?') && new URL(req.url()).searchParams.get('kw') === '慢速新番')
      await submitQuick(search, '慢速新番')
      const request = await sent
      assert.equal(await page.locator('.cand-title').count(), 0)
      const aborted = page.waitForEvent('requestfailed', { predicate: (req) => req === request })
      await search.fill('')
      await aborted
      assert.equal(await page.locator('.cand-title').count(), 0)
      fail = true
      for (const q of ['故障一号', '故障二号', '故障三号']) {
        const reply = page.waitForResponse((res) => res.url().includes('/api/bili/search?') && new URL(res.url()).searchParams.get('kw') === q)
        await submitQuick(search, q)
        await reply
        await page.locator('.suggest-hint').filter({ hasText: /测试源不可用|暂时冷却/ }).first().waitFor()
      }
      await page.getByText('B 站：暂时冷却，稍后自动重试', { exact: false }).waitFor()
      fail = false
      await button(page, '立即重试 B 站').click()
      await page.locator('.cand-title').filter({ hasText: '故障三号' }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
  await check('取消候选 A 预览后，不重搜即可预览候选 B', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    const keyword = '取消预览用例'
    const titles = [`${keyword}甲`, `${keyword}乙`]
    const search = page.getByRole('textbox', { name: '搜索番库与来源' })
    const preview = page.locator('dialog.collect-preview')
    const candidate = (title) => page.locator('.suggest .cand-main').filter({ hasText: title })
    await page.route(/\/api\/bili\/search\?/, (route) => route.fulfill({ json: {
      ok: true,
      items: new URL(route.request().url()).searchParams.get('kw') === keyword
        ? titles.map((title, i) => ({ title, seasonId: 910010 + i, source: 'bili', type: 'tv', totalEps: 12 }))
        : [],
    } }))
    try {
      await quickSearch(page, 'tap')
      await submitQuick(search, keyword)
      await candidate(titles[1]).waitFor()
      await candidate(titles[0]).tap()
      await preview.locator('.collect-option.chosen').getByText(titles[0], { exact: true }).waitFor()
      await button(preview, '取消').tap()
      await preview.waitFor({ state: 'hidden' })
      assert.equal(await search.inputValue(), keyword)
      await candidate(titles[0]).waitFor()
      await candidate(titles[1]).tap()
      await preview.locator('.collect-option.chosen').getByText(titles[1], { exact: true }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
  await check('同名版本预览、并发收录、资料刷新及导入来源', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    const sameName = '同名作品测试', bgmOnly = '仅番组收录', cover = null
    const tv = { title: sameName, seasonId: 910002, source: 'bili', type: 'tv', totalEps: null, airedEps: null, cover, yearSeason: '1998' }
    const movie = { title: sameName, seasonId: 910003, source: 'bgm', type: 'movie', sourceTypeLabel: '电影', totalEps: 1, cover, yearSeason: '2024' }
    const anime = { ...movie, title: bgmOnly, seasonId: 910004, type: 'tv', sourceTypeLabel: 'TV', totalEps: 12 }
    const theatrical = { ...movie, title: `${sameName}剧场版`, seasonId: 910005, sourceTypeLabel: '剧场版' }
    const unknown = { ...movie, source: 'iqiyi', title: '新来源标签用例', seasonId: 910006, type: 'other', sourceTypeLabel: '实验动画专辑' }
    const comic = { ...unknown, title: '漫剧筛选用例', seasonId: 910007, type: 'comic', totalEps: 20, sourceTypeLabel: '漫剧' }
    let details = 0
    let failDetails = false
    await page.route(/\/api\/(?:bili|iqiyi|bgm)\/search\?/, (route) => {
      const u = new URL(route.request().url())
      const q = u.searchParams.get('kw')
      const source = u.pathname.split('/')[2]
      const items = source === 'bili' && q === sameName ? [tv]
        : source === 'bgm' && q === sameName ? [movie]
        : source === 'bgm' && q === bgmOnly ? [anime]
        : source === 'bgm' && q === theatrical.title ? [theatrical]
        : source === 'iqiyi' ? [unknown, comic].filter((item) => item.title === q) : []
      return route.fulfill({ json: { ok: true, items } })
    })
    await page.route(/\/api\/bgm\/subject\?/, async (route) => {
      details += 1
      await sleep(800)
      await route.fulfill(failDetails ? { status: 502, json: { ok: false } }
        : { json: { ok: true, seasonId: movie.seasonId, totalEps: 1, episodes: [{ no: 1, title: '电影版' }] } })
    })
    const seasons = () => page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('anime-log')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const all = db.transaction('seasons').objectStore('seasons').getAll()
        all.onsuccess = () => { resolve(all.result); db.close() }
        all.onerror = () => { reject(all.error); db.close() }
      }
    }))
    try {
      await submitQuick(await quickSearch(page), sameName)
      const film = page.locator('.cand-main').filter({ hasText: '2024' })
      const series = page.locator('.cand-main').filter({ hasText: '1998' })
      await film.waitFor()
      await series.waitFor()
      assert.equal(await film.locator('.search-type').innerText(), '电影')
      assert.equal(await series.locator('.search-type').count(), 0)
      await series.tap()
      const preview = page.locator('dialog.collect-preview')
      assert.deepEqual(await preview.locator('.search-type').allTextContents(), ['电影'])
      await button(preview, '取消').tap()
      assert.equal((await seasons()).length, 0)
      await series.tap()
      await button(preview, '确认收录').tap()
      await page.getByText(`已加入「想看」· ${sameName}`, { exact: true }).waitFor()
      const [savedTV] = await seasons()
      assert.deepEqual([savedTV.sourceId, savedTV.totalEps, savedTV.episodes ?? []], [910002, null, []])
      await submitQuick(await quickSearch(page), sameName)
      await film.tap()
      const confirm = button(preview, '确认收录')
      await preview.getByText('电影版', { exact: false }).waitFor()
      await confirm.evaluate((node) => { node.click(); node.click() })
      // 快搜保留同名候选。等真正写完、两版各自显示在库，再按成功提示回「想看」。
      await preview.waitFor({ state: 'hidden' })
      await film.getByText('已在库', { exact: true }).waitFor()
      await series.getByText('已在库', { exact: true }).waitFor()
      await button(page, '去想看').tap()
      await film.waitFor({ state: 'hidden' })
      await button(page, '筛选和排序').getByText('想看', { exact: true }).waitFor()
      assert.equal(details, 1)
      assert.deepEqual((await seasons()).map((s) => s.sourceId).sort(), [910002, 910003])

      await chooseFilters(page, { status: '想看', type: '电影 / 剧场版' }, 'tap')
      assert.equal(await listRow(page, sameName).count(), 1)
      await listRow(page, sameName).filter({ hasText: '电影 / 剧场版' }).tap()
      const card = page.locator('.season-data-card')
      await card.getByText('1 条分集 · 1 条有标题').waitFor()
      await button(card, '刷新资料').tap()
      await page.getByText('分集资料已刷新', { exact: true }).waitFor()
      const checkedAt = await card.locator('time').getAttribute('datetime')
      failDetails = true
      await button(card, '刷新资料').tap()
      await card.getByText('本次刷新失败。当前显示已保存的资料。').waitFor()
      assert.equal(await card.locator('time').getAttribute('datetime'), checkedAt)
      assert.equal((await seasons()).find((s) => s.sourceId === movie.seasonId).totalEps, 1)
      await page.keyboard.press('Escape')
      await card.waitFor({ state: 'hidden' })

      await openSettings(page, '导入')
      await page.locator('.imp-textarea').fill(`${sameName}\n${bgmOnly}`)
      await button(page, '先匹配再确认').tap()
      await page.getByText('另 1 部还没有选定条目，不会导入').waitFor()
      await page.locator('.imp-open').filter({ hasText: sameName }).tap()
      const choose = page.getByLabel(`${sameName}：选择匹配条目`)
      assert.equal(await choose.inputValue(), '')
      await button(page, '导入 1 部').tap()
      await page.getByText('导入完成 · 1 部作品 / 1 条记录', { exact: true }).waitFor()
      assert.deepEqual((await seasons()).map((s) => s.sourceId).sort(), [910002, 910003, 910004])
      await submitQuick(await quickSearch(page), theatrical.title)
      const theatricalCard = page.locator('.cand-main').filter({ hasText: theatrical.title })
      await theatricalCard.waitFor()
      assert.equal(await theatricalCard.locator('.search-type').innerText(), '剧场版')
      await theatricalCard.tap()
      assert.equal(await preview.locator('.collect-option.chosen .search-type').innerText(), '剧场版')
      await button(preview, '取消').tap()
      await submitQuick(await quickSearch(page), comic.title)
      const comicCard = page.locator('.cand-main').filter({ hasText: comic.title })
      assert.equal(await comicCard.locator('.search-type').innerText(), '漫剧')
      await comicCard.tap()
      assert.equal(await preview.locator('.search-type').innerText(), '漫剧')
      await button(preview, '确认收录').tap()
      await page.getByText(`已加入「想看」· ${comic.title}`, { exact: true }).waitFor()
      await destination(page, '作品库').tap()
      await chooseFilters(page, { type: '漫剧 / 动态漫画' }, 'tap')
      await listRow(page, comic.title).waitFor()
      assert.equal(await listRow(page, sameName).count(), 0)
      await submitQuick(await quickSearch(page), unknown.title)
      const otherCard = page.locator('.cand-main').filter({ hasText: unknown.title })
      assert.equal(await otherCard.locator('.search-type').innerText(), unknown.sourceTypeLabel)
      await otherCard.tap()
      assert.equal(await preview.locator('.search-type').innerText(), unknown.sourceTypeLabel)
      await button(preview, '确认收录').tap()
      await page.getByText(`已加入「想看」· ${unknown.title}`, { exact: true }).waitFor()
      await destination(page, '作品库').tap()
      await chooseFilters(page, { type: '其他' }, 'tap')
      const otherRow = listRow(page, unknown.title)
      await otherRow.waitFor()
      assert.equal(await listRow(page, comic.title).count(), 0)
      assert.equal(await listRow(page, sameName).count(), 0)
      await otherRow.tap()
      await page.locator('.season-data-card').getByText(unknown.sourceTypeLabel, { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
  await check('同季多源卡、来源收录和原有的同源季度入口', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    const name = '跨源核对用例'
    const dub = `${name} 中配版`
    const episodes = [{ no: 1, title: '越过风雪山' }, { no: 2, title: '鲸鱼与灯塔' }]
    const make = (source, seasonId, title) => ({
      source, seasonId, title, type: 'tv', totalEps: 2, airedEps: 2,
      episodes: source === 'bili' ? episodes : [], yearSeason: source === 'bili' ? '2025' : '2023',
    })
    const searches = {
      bili: [make('bili', 920001, name), make('bili', 920002, `${name} 第二季`), make('bili', 920003, dub)],
      bgm: [make('bgm', 930001, name), make('bgm', 930002, `${name} 第二季`)],
    }
    let details = 0
    await page.route(/\/api\/(?:bili|iqiyi|bgm)\/search\?/, (route) => {
      const url = new URL(route.request().url())
      const items = url.searchParams.get('kw') === name ? searches[url.pathname.split('/')[2]] ?? [] : []
      return route.fulfill({ json: { ok: true, items } })
    })
    await page.route(/\/api\/bgm\/subject\?/, async (route) => {
      details += 1
      await sleep(700)
      const seasonId = Number(new URL(route.request().url()).searchParams.get('id'))
      return route.fulfill({ json: { ok: true, seasonId, totalEps: 2, episodes } })
    })
    const preview = page.locator('dialog.collect-preview')
    const compared = page.locator('.suggest button').filter({ hasText: '比较来源' })
    try {
      await submitQuick(await quickSearch(page), name)
      await page.locator('.cand-title').getByText(name, { exact: true }).first().waitFor()
      assert.equal(await compared.count(), 0)
      await compared.nth(1).waitFor()
      assert.equal(await compared.count(), 2)
      assert.equal(await page.locator('.series-block').count(), 1)
      assert.equal(await compared.first().locator('.cand-cover').count(), 1)
      await page.locator('.cand-title').getByText(dub, { exact: true }).waitFor()

      const bangumiSeasons = page.locator('.series-head').filter({ hasText: 'Bangumi' })
      await button(bangumiSeasons, '选择季度').tap()
      assert.equal(await preview.getByRole('checkbox').count(), 2)
      assert.equal(await preview.getByRole('checkbox', { checked: true }).count(), 2)
      await page.keyboard.press('Escape')
      await preview.waitFor({ state: 'hidden' })
      await compared.filter({ has: page.getByText(name, { exact: true }) }).tap()
      await preview.getByRole('heading', { name: '比较来源' }).waitFor()
      assert.equal(await preview.getByRole('radio').count(), 2)
      const bgmOption = preview.locator('.collect-option').filter({ hasText: 'Bangumi' })
      await bgmOption.getByRole('radio').check()
      await bgmOption.getByText('第 2 集 · 鲸鱼与灯塔', { exact: false }).waitFor()
      assert.equal(details, 2)
      await button(preview, '确认收录').tap()
      await page.getByText(`已加入「想看」· ${name}`, { exact: true }).waitFor()
      await submitQuick(await quickSearch(page), name)
      const saved = compared.filter({ hasText: '已收录其中一源' })
      await saved.tap()
      await bgmOption.getByText('已在库', { exact: false }).waitFor()
      assert.equal(await preview.getByText('已在库', { exact: false }).count(), 2)
      assert.equal(await button(preview, '确认收录').isEnabled(), false)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
  await check('腾讯正片直搜、平台集数、聚合同专辑去重及失败重试', async () => {
    const { page, errors } = await newPage()
    const name = '完美世界'
    const pageUrl = 'https://v.qq.com/x/cover/mcv8hkc8zk8lnov.html'
    const official = { source: 'iqiyi', directSearch: true, site: '腾讯视频', title: name, pageUrl,
      seasonId: 92000001, type: 'tv', totalEps: 338, airedEps: 288, indexShow: '更新至 288 集 · 共 338 集' }
    const aggregate = { ...official, directSearch: false, site: '腾讯', seasonId: 92000002, totalEps: 288,
      indexShow: '288集全', pageUrl: 'https://www.iqiyi.com/common/redirect.html?url=' + encodeURIComponent(pageUrl) }
    const part = { ...official, source: 'bgm', site: 'Bangumi', pageUrl: null, seasonId: 92000003, totalEps: 26,
      airedEps: null, indexShow: '全 26 话' }
    let offline = true
    let fullDetails = 0
    await page.route(/\/api\/(?:tencent|bgm|iqiyi)\/search\?/, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      const source = pathname.split('/')[2]
      if (searchParams.get('kw') !== name) return route.fulfill({ json: { ok: true, items: [] } })
      if (source === 'tencent' && offline) return route.fulfill({ status: 502, json: { ok: false, error: '腾讯暂时不可用' } })
      return route.fulfill({ json: { ok: true, items: source === 'tencent' ? [official] : source === 'bgm' ? [part] : [aggregate] } })
    })
    await page.route(/\/api\/tencent\/show\?/, (route) => {
      const summary = new URL(route.request().url()).searchParams.get('summary') === '1'
      if (!summary) fullDetails += 1
      return route.fulfill({ json: { ok: true, totalEps: 338, airedEps: 288,
        episodes: summary ? [] : [{ no: 1, title: '石村' }, { no: 288, title: '官方分集' }] } })
    })
    try {
      await submitQuick(await quickSearch(page), name)
      const retry = button(page, '立即重试 腾讯视频')
      await retry.waitFor()
      await page.locator('.cand-main').filter({ hasText: 'Bangumi' }).waitFor()
      offline = false
      await retry.click()
      const tencent = page.locator('.cand-main').filter({ hasText: '腾讯视频' })
      await tencent.waitFor()
      assert.equal(await page.locator('.cand-main').filter({ hasText: '腾讯' }).count(), 1)
      assert.equal(await fullDetails, 0)
      assert.match(await tencent.innerText(), /更新至 288 集.*共 338 集/)
      await tencent.click()
      const preview = page.locator('dialog.collect-preview')
      await preview.getByText('第 288 集 · 官方分集', { exact: false }).waitFor()
      await button(preview, '确认收录').click()
      await page.getByText(`已加入「想看」· ${name}`, { exact: true }).waitFor()
      await submitQuick(await quickSearch(page), name)
      await tencent.getByText('已在库', { exact: true }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
  await check('检索封面：兼容旧缓存，加载失败回退到原图或首字', async () => {
    const url = 'http://lain.bgm.tv/pic/cover/l/audit-cover.png'
    const https = url.replace('http:', 'https:')
    const image = await fs.readFile(path.join(root, 'public', 'icon-192.png'))
    const cacheKey = createHash('md5').update(url).digest('hex')
    await fs.mkdir(path.join(cwd, 'covers'))
    await fs.writeFile(path.join(cwd, 'covers', `${cacheKey}.png`), image)
    const proxy = (cover) => `/api/img?u=${encodeURIComponent(cover)}`
    const fromCache = await fetch(base + proxy(https))
    assert.equal(fromCache.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await fromCache.arrayBuffer()), image)

    const coverItems = [
      { title: '封面检查回退', cover: url },
      { title: '无法下载的封面检查', cover: 'http://lain.bgm.tv/pic/cover/l/audit-missing.png' },
    ].map((item, index) => ({ ...item, seasonId: index + 10, source: 'bgm', type: 'tv', totalEps: 12 }))
    const { page, errors } = await newPage()
    try {
      await page.route(/\/api\/bgm\/search\?/, (route) => route.fulfill({ json: { ok: true, items: coverItems } }))
      await page.route(/\/api\/img\?/, (route) => route.fulfill({ status: 502 }))
      await page.route('https://lain.bgm.tv/**', (route) => route.request().url() === https
        ? route.fulfill({ contentType: 'image/png', body: image }) : route.fulfill({ status: 404 }))
      await submitQuick(await quickSearch(page), '封面检查')
      const loaded = page.locator(`.cand-cover img[src="${https}"]`)
      await loaded.waitFor()
      await page.waitForFunction((src) => document.querySelector(`.cand-cover img[src="${src}"]`)?.naturalWidth > 0, https)
      await page.locator('.cand-cover').getByText('无', { exact: true }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
  await check('桌面：恢复、连点、键盘记集、撤销、历史、编辑、删除和恢复季度', async () => {
    const { page, errors } = await newPage({ viewport: { width: 1280, height: 900 } })
    try {
      await restore(page)
      const row = listRow(page)
      await row.locator('.bump').dblclick()
      await row.getByRole('button', { name: '记录一集，当前 3' }).waitFor()
      await row.locator('.bump').press('Enter')
      await row.getByRole('button', { name: '记录一集，当前 4' }).waitFor()
      await row.locator('.step-minus').press('Space')
      await row.getByRole('button', { name: '记录一集，当前 3' }).waitFor()
      await button(page, '撤销').click()
      await row.getByRole('button', { name: '记录一集，当前 4' }).waitFor()
      await row.locator('.bump').hover()
      await page.mouse.down()
      await page.waitForFunction(() => /^\+[2-7]$/.test(document.querySelector('.row .bump')?.textContent?.trim() || ''))
      await page.mouse.up()
      await row.getByRole('button', { name: /记录一集，当前 (?:[6-9]|1[01])/ }).waitFor()
      await button(page, '撤销').click()
      await row.getByRole('button', { name: '记录一集，当前 4' }).waitFor()
      const settings = await openSettings(page, '数据')
      await button(settings.locator('.data-row').filter({ hasText: '观看记录' }), '查看').click()
      await page.locator('.hist-sheet').getByRole('heading', { name: '观看记录' }).waitFor()
      await button(page.locator('.hist-sheet'), '回顾').click()
      await page.locator('.hist-tab.on').getByText('回顾').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.hist-sheet').waitFor({ state: 'hidden' })
      await settings.waitFor({ state: 'hidden' })
      await row.locator('.title').click()
      await button(page, '更多操作').click()
      await button(page, '编辑资料').click()
      await page.getByLabel('名字', { exact: true }).fill(`${title}改`)
      await button(page, '保存').click()
      await page.locator('.hero h2').getByText(`${title}改`).waitFor()
      await button(page, '更多操作').click()
      await button(page, '删除这一季').click()
      await button(page.locator('.del-confirm'), '删除这一季').click()
      await chooseFilters(page, { status: '全库' })
      await page.locator('.libhead-trash').click()
      await button(page.locator('.trash-sheet'), '恢复').click()
      await page.keyboard.press('Escape')
      await listRow(page, `${title}改`).getByRole('button', { name: '记录一集，当前 4' }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('移动视口：搜索、主题、封面墙、导入、批量改动、体检和下载', async () => {
    const { page, errors } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    try {
      await restore(page)
      const panel = await filters(page, 'tap')
      const theme = panel.getByRole('button', { name: /^主题：/ })
      const before = await theme.getAttribute('aria-label')
      await theme.tap()
      assert.notEqual(await theme.getAttribute('aria-label'), before)
      await button(panel, '关闭筛选').tap()
      await button(page, '切换到封面墙').tap()
      await page.locator('.wall').waitFor()
      await button(page, '切换到列表').tap()
      await submitQuick(await quickSearch(page, 'tap'), importTitle)
      await page.locator('.cand-title').filter({ hasText: importTitle }).first().waitFor()
      await button(page, '清空').tap()
      await page.locator('.cand-title').waitFor({ state: 'hidden' })
      await openSettings(page, '导入')
      await page.locator('.imp-textarea').fill(`${importTitle} 已看 3 集`)
      await button(page, '先匹配再确认').tap()
      await button(page, `${importTitle}：取消导入`).tap()
      assert.equal(await button(page, '导入 0 部').isDisabled(), true)
      await button(page, `${importTitle}：加入导入`).tap()
      await button(page, '导入 1 部').tap()
      await listRow(page, importTitle).getByRole('button', { name: '记录一集，当前 3' }).waitFor()
      await button(page, '选择').tap()
      await listRow(page, importTitle).tap()
      await button(page.locator('.pickbar'), '总集数').tap()
      await page.locator('.batch-num').fill('15')
      await button(page.locator('.batch-pop'), '改成 15 集').tap()
      const changedRow = listRow(page, importTitle)
      await changedRow.getByText('预期 15 集', { exact: true }).waitFor()
      await changedRow.getByText('/12', { exact: true }).waitFor()
      await button(page.locator('.pickbar'), '状态').tap()
      await button(page.locator('.batch-pop'), '想看').tap()
      await chooseFilters(page, { status: '想看' }, 'tap')
      await listRow(page, importTitle).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await openSettings(page, '数据')
      await button(page.locator('.data-sheet'), '检查').tap()
      await page.locator('.doc-list[data-audit="done"]').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.doc-list').waitFor({ state: 'hidden' })
      await openSettings(page, '数据')
      const exports = page.locator('.data-sheet').getByRole('button', { name: '导出', exact: true })
      for (const [i, ext] of ['json', 'csv'].entries()) {
        const [download] = await Promise.all([page.waitForEvent('download'), exports.nth(i).tap()])
        assert.ok(download.suggestedFilename().endsWith('.' + ext))
        assert.match(await fs.readFile(await download.path(), 'utf8'), new RegExp(importTitle))
      }
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })

  await check('双浏览器：开启同步、自动上传、手动对齐和关闭同步', async () => {
    const a = await newPage()
    const b = await newPage()
    try {
      await restore(a.page)
      for (const { page } of [a, b]) {
        const settings = await openSettings(page, '数据')
        const sheet = settings.locator('details').filter({ hasText: '备用：用口令在本机存一份快照' })
        await sheet.locator('summary').click()
        await sheet.getByPlaceholder('设一个口令，两台设备输同一个').fill(key)
        const [initialPush] = await Promise.all([
          page.waitForResponse((response) => response.url().endsWith('/api/sync/push') && response.ok()),
          button(sheet, '开启').click(),
        ])
        assert.equal((await initialPush.json()).ok, true)
        const [manualPull, manualPush] = await Promise.all([
          page.waitForResponse((response) => response.url().endsWith('/api/sync/pull') &&
            response.request().postDataJSON().rev === undefined),
          page.waitForResponse((response) => response.url().endsWith('/api/sync/push') && response.ok()),
          button(sheet, '立即同步').click(),
        ])
        assert.equal((await manualPull.json()).ok, true)
        assert.equal((await manualPush.json()).ok, true)
        await button(settings, '关闭设置').click()
      }
      await listRow(b.page).getByRole('button', { name: '记录一集，当前 1' }).waitFor()
      await listRow(a.page).locator('.bump').click()
      let watched = 0
      for (let i = 0; i < 32 && watched !== 2; i += 1) {
        const cloud = await post('pull', { key })
        watched = cloud.body.data?.seasons.find((s) => s.id === seasonId)?.watchedEps
        if (watched !== 2) await sleep(250)
      }
      assert.equal(watched, 2, '自动上传后云端应记到第 2 集')
      const settings = await openSettings(b.page, '数据')
      const sheet = settings.locator('details').filter({ hasText: '备用：用口令在本机存一份快照' })
      await sheet.locator('summary').click()
      const [manual] = await Promise.all([
        b.page.waitForResponse((response) => response.url().endsWith('/api/sync/pull') &&
          response.request().postDataJSON().rev === undefined),
        button(sheet, '立即同步').click(),
      ])
      const pulled = await manual.json()
      assert.equal(pulled.data?.seasons[0]?.watchedEps, 2)
      await listRow(b.page).locator('[aria-label="记录一集，当前 2"]').waitFor()
      await button(sheet, '关闭').click()
      await button(sheet, '开启').waitFor()
      await button(settings, '关闭设置').click()
      await listRow(b.page).getByRole('button', { name: '记录一集，当前 2' }).waitFor()
      assert.deepEqual([...a.errors, ...b.errors], [])
    } finally {
      await Promise.all([a.page.context().close(), b.page.context().close()])
    }
  })
} finally {
  await browser?.close()
  if (server?.exitCode === null) {
    const exited = once(server, 'exit')
    server.kill()
    await exited
  }
  if (localModel.listening) {
    localModel.closeAllConnections()
    await new Promise(resolve => localModel.close(resolve))
  }
  const resolved = await fs.realpath(cwd)
  if (path.dirname(resolved) === temp && path.basename(resolved).startsWith('anime-log-release-')) {
    await fs.rm(resolved, { recursive: true, force: true })
  }
}
console.log('合计：通过', passed, '失败', failed, '非预期请求被阻止', blocked.length)
assert.deepEqual(blocked, [], '检测到非预期请求（已阻止）')
assert.ok(passed + failed > 0, '未匹配发版检查')
process.exitCode = Number(failed > 0)
