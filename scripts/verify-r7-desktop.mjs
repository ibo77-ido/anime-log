/**
 * Windows / Node 24。先由集成方准备 dist、desktop/windows/node_modules 和 Playwright。
 * $env:PLAYWRIGHT_MODULE = '<本机 playwright 包目录>'   # 根项目没有该包时指定
 * node scripts/verify-r7-desktop.mjs --check          # 只校验隔离副本，不启动 GUI
 * node scripts/verify-r7-desktop.mjs                  # 两次真正启动开发主机，非发行包验收
 * 不调用 stage / builder / 启动器，不注入收藏、不 mock API。临时引导仅用于隔离与取证。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import path, { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const windows = join(root, 'desktop/windows')
const loopback = '127.0.0.1'
const checkOnly = process.argv[2] === '--check'
assert.equal(process.platform, 'win32', '只能在 Windows 上运行')
assert.equal(process.argv.length, checkOnly ? 3 : 2, '唯一可选参数为 --check')
const json = async file => JSON.parse(await readFile(file, 'utf8'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const relative = file => path.relative(root, file).replaceAll('\\', '/')
const logDir = join(root, 'logs/r7')
const shotDir = join(root, 'output/playwright')
for (const dir of [logDir, shotDir]) {
  await mkdir(dir, { recursive: true })
  assert.equal(await realpath(dir), dir, '输出目录不可重定向到项目外')
}
const temp = await mkdtemp(join(logDir, `desktop-${Date.now()}-`))
const tag = path.basename(temp)
const profile = join(temp, 'profile')
const host = join(temp, 'host')
const stage = join(host, '.stage')
const images = join(shotDir, `r7-${tag}`)
const report = { started: new Date().toISOString(), mode: checkOnly ? 'preflight' : 'unpackaged-electron',
  isolation: '临时 userData/sessionData；临时回环端口；禁隧道、外链和服务外联；Chromium 本机拒绝代理 + 请求白名单',
  launches: [], steps: [], screenshots: [], proxyRejected: 0, passed: false }
function pass(name) {
  report.steps.push(name)
  console.log(`通过：${name}`)
}

// 以下两段分别在独立 host 与其 utilityProcess 中执行，不能依赖脚本自身的闭包。
function guardHost() {
  const { app, session, shell } = require('electron')
  const path = require('node:path')
  const fs = require('node:fs')
  const env = process.env
  const dir = path.resolve(__dirname, '../profile')
  const origin = 'http://127.0.0.1:' + env.ANIME_LOG_DESKTOP_PORT
  if (app.isPackaged || env.ANIME_LOG_PUBLIC_SYNC !== '0' || env.ANIME_LOG_DESKTOP_TEST_PROFILE !== dir ||
      app.commandLine.getSwitchValue('user-data-dir') !== dir || fs.realpathSync(dir) !== dir ||
      !app.commandLine.hasSwitch('host-resolver-rules') || !app.commandLine.hasSwitch('proxy-server')) {
    throw Error('隔离参数缺失，拒绝加载主进程')
  }
  for (const name of ['userData', 'sessionData', 'crashDumps', 'logs']) app.setPath(name, dir)
  app.setPath('appData', env.APPDATA)
  const audit = globalThis.r7Audit = { blocked: 0, externalCompleted: 0, externalShell: 0, installed: false }
  shell.openExternal = async () => { audit.externalShell++ }
  const fetch = globalThis.fetch
  globalThis.fetch = (input, options) => {
    if (new URL(input.url ?? input).origin !== origin) {
      audit.blocked++
      return Promise.reject(Error('主进程禁止外联'))
    }
    return fetch(input, { ...options, redirect: 'error' })
  }
  // 先于原 main.mjs 注册。首个 data: 状态页与正式页面均受控，不依赖页面加载后的 route。
  app.whenReady().then(() => {
    const web = session.defaultSession.webRequest
    const allowed = url => /^(data:|about:blank$)/.test(url) || url.startsWith(origin + '/') || url.startsWith('blob:' + origin + '/')
    web.onBeforeRequest((d, done) => {
      const cancel = !allowed(d.url)
      if (cancel) audit.blocked++
      done({ cancel })
    })
    web.onCompleted(d => { if (!allowed(d.url)) audit.externalCompleted++ })
    audit.installed = true
  })
  app.on('web-contents-created', () => { if (!audit.installed) app.exit(2) })
}

function guardService() {
  const fs = require('node:fs')
  const path = require('node:path')
  const net = require('node:net')
  const env = process.env
  const dir = path.resolve(__dirname, '../../profile')
  if (env.ANIME_LOG_PUBLIC_SYNC !== '0' || env.ANIME_LOG_ENABLE_DUMP !== '0' || env.ANIME_LOG_DESKTOP_APP !== '1' ||
      env.ANIME_LOG_AI_SETTINGS_FILE !== path.join(dir, 'cloud-settings.dpapi') || process.cwd() !== path.join(dir, 'runtime') ||
      !env.ANIME_LOG_DESKTOP_INSTANCE || env.PORT !== env.ANIME_LOG_DESKTOP_PORT) throw Error('服务隔离参数错误')
  // 临时测试资料只应监听本机。既要核对主进程参数，也要核对实际 listen。
  if (env.HOST !== '127.0.0.1') throw Error('临时资料不得绑定外部网卡')
  const listen = net.Server.prototype.listen
  net.Server.prototype.listen = function (port, host, ...rest) {
    if (host !== '127.0.0.1' || port !== Number(env.PORT)) throw Error('拒绝非预期监听')
    this.once('listening', () => {
      fs.writeFileSync(path.join(dir, 'listening.json'), JSON.stringify({ pid: process.pid, ...this.address(),
        instance: env.ANIME_LOG_DESKTOP_INSTANCE, sync: env.ANIME_LOG_PUBLIC_SYNC, dump: env.ANIME_LOG_ENABLE_DUMP }))
    })
    return listen.call(this, port, host, ...rest)
  }
  // 服务只接受请求。覆盖全局 fetch 和独立 undici Agent 等使用的底层出站连接，不伪造响应。
  function deny() {
    fs.appendFileSync(path.join(dir, 'blocked.log'), 'blocked\n')
    throw Error('离线验证禁止服务外联')
  }
  globalThis.fetch = async () => deny()
  net.Socket.prototype.connect = deny
  require('./original-entry.cjs')
}

async function digest(dir) {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(e => e.isFile() && e.name !== 'dump.html')
  const names = files.map(e => path.relative(dir, join(e.parentPath, e.name))).sort()
  const hash = createHash('sha256')
  for (const name of names) hash.update(name.replaceAll('\\', '/')).update('\0').update(sha(await readFile(join(dir, name))))
  return { files: names.length, sha256: hash.digest('hex') }
}

async function prepare() {
  assert.equal(await realpath(temp), temp)
  for (const dir of [profile, host, stage, join(temp, 'tmp'), join(temp, 'roaming'), join(temp, 'local')]) await mkdir(dir)
  // 在加载 Playwright 前收口其临时文件路径。子进程另用环境白名单。
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = join(temp, 'tmp')
  const pw = process.env.PLAYWRIGHT_MODULE || 'playwright'
  const { _electron } = require(pw)
  assert.equal(typeof _electron?.launch, 'function')
  report.playwright = require(pw + '/package.json').version
  const executablePath = await realpath(join(windows, 'node_modules/electron/dist/electron.exe'))
  assert.equal(executablePath, join(windows, 'node_modules/electron/dist/electron.exe'))
  report.electron = (await json(join(windows, 'node_modules/electron/package.json'))).version
  const dist = join(root, 'dist')
  const index = await readFile(join(dist, 'index.html'), 'utf8')
  assert.match(index, /<script [^>]*src="\/assets\/index-[^"/]+\.js"/)
  report.dist = await digest(dist)
  const copy = (from, to) => cp(from, to, { recursive: true, filter: async file => {
    assert(!(await lstat(file)).isSymbolicLink(), '不复制链接：' + relative(file))
    return path.basename(file) !== 'dump.html'
  } })
  await copy(dist, join(stage, 'dist'))
  assert.deepEqual(await digest(join(stage, 'dist')), report.dist, 'dist 正在变化，请待集成构建完成后重试')
  // 对齐 stage-windows.mjs 的生产源码过滤；不运行 npm、不复制 bin、测试、.env 或任何旧 stage。
  for (const group of ['server', 'shared']) {
    await mkdir(join(stage, group))
    for (const file of await readdir(join(root, group), { withFileTypes: true })) {
      if (file.isFile() && file.name.endsWith('.mjs') && !file.name.endsWith('.test.mjs')) {
        await copy(join(root, group, file.name), join(stage, group, file.name))
      }
    }
  }
  const { packages } = await json(join(root, 'package-lock.json'))
  for (const [name, pkg] of Object.entries(packages)) {
    if (!name || pkg.dev) continue
    assert.match(name, /^node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*$/)
    await copy(join(root, name), join(stage, name))
  }
  const main = join(windows, 'main.mjs')
  const entry = join(windows, 'server-entry.cjs')
  await copy(main, join(host, 'main.mjs'))
  await copy(entry, join(stage, 'original-entry.cjs'))
  report.mainSha256 = sha(await readFile(main))
  assert.equal(sha(await readFile(join(host, 'main.mjs'))), report.mainSha256)
  assert.equal(sha(await readFile(join(stage, 'original-entry.cjs'))), sha(await readFile(entry)))
  const pkg = await json(join(windows, 'package.json'))
  assert.equal(pkg.main, 'main.mjs')
  await writeFile(join(host, 'package.json'), JSON.stringify({ ...pkg, main: 'isolated.mjs' }))
  await writeFile(join(host, 'isolated.mjs'), "import './offline.cjs'\nimport './main.mjs'\n")
  await writeFile(join(host, 'offline.cjs'), `(${guardHost})()\n`)
  await writeFile(join(stage, 'server-entry.cjs'), `(${guardService})()\n`)
  assert.deepEqual(await readdir(profile), [])
  pass(`独立 stage、空白 profile、原主进程与 dist 校验（${report.dist.files} 文件）`)
  return { _electron, executablePath }
}

async function listen(server, port = 0) {
  await new Promise((ok, fail) => server.once('error', fail).listen(port, loopback, ok))
  return server.address().port
}
const stop = server => new Promise(resolve => server.close(resolve))

function hostOptions(port, proxyPort, executablePath) {
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot, PATH: join(process.env.SystemRoot, 'System32'),
    TEMP: join(temp, 'tmp'), TMP: join(temp, 'tmp'), TMPDIR: join(temp, 'tmp'), USERPROFILE: temp, HOME: temp,
    APPDATA: join(temp, 'roaming'), LOCALAPPDATA: join(temp, 'local'), ANIME_LOG_DESKTOP_PORT: String(port),
    ANIME_LOG_DESKTOP_TEST_PROFILE: profile, ANIME_LOG_PUBLIC_SYNC: '0', ANIME_LOG_PUBLIC_TRIAL: '0', ANIME_LOG_WEREAD: '0' }
  // webRequest 不覆盖 preconnect。除精确本机地址外，所有代理连接均由我们自己的空接收器直接丢弃。
  const args = [`--user-data-dir=${profile}`, `--crash-dumps-dir=${profile}`, '--disable-gpu-shader-disk-cache',
    '--disable-background-networking', '--disable-sync', '--disable-component-update', '--disable-breakpad', '--disable-quic',
    '--dns-prefetch-disable', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    `--proxy-server=http://${loopback}:${proxyPort}`, `--proxy-bypass-list=<-loopback>;${loopback}:${port}`, host]
  return { executablePath, cwd: host, args, env, timeout: 30_000 }
}

async function verifyHost(app, page, port, proxyPort, run) {
  const origin = `http://${loopback}:${port}`
  const info = await app.evaluate(async ({ app, BrowserWindow, session }, origin) => {
    const [win] = BrowserWindow.getAllWindows()
    const web = win.webContents
    const ses = session.defaultSession
    const metric = app.getAppMetrics().find(m => m.pid === web.getOSProcessId())
    return { packaged: app.isPackaged, pid: process.pid, electron: process.versions.electron,
      userData: app.getPath('userData'), sessionData: app.getPath('sessionData'), storage: ses.getStoragePath(),
      windows: BrowserWindow.getAllWindows().length, visible: win.isVisible(), sandbox: metric?.sandboxed,
      installed: globalThis.r7Audit?.installed, local: await ses.resolveProxy(origin),
      external: await ses.resolveProxy('https://r7-offline.invalid/') }
  }, origin)
  assert(!info.packaged && info.installed && info.visible && info.windows === 1)
  for (const dir of [info.userData, info.sessionData, info.storage]) assert.equal(await realpath(dir), profile)
  assert.equal(info.electron, report.electron)
  assert.equal(info.local, 'DIRECT')
  assert.equal(info.external, `PROXY ${loopback}:${proxyPort}`)
  assert.equal(info.sandbox, true, 'Electron 渲染进程未启用系统沙盒')
  const service = await json(join(profile, 'listening.json'))
  assert.deepEqual([service.address, service.port, service.sync, service.dump], [loopback, port, '0', '0'])
  assert(service.pid > 0 && service.pid !== info.pid && service.instance)
  const { health, tunnel, ua, node } = await page.evaluate(async () => {
    const request = async url => {
      const r = await fetch(url, { cache: 'no-store', redirect: 'error' })
      if (!r.ok) throw Error(url + ' ' + r.status)
      return r.json()
    }
    return { health: await request('/api/health'), tunnel: await request('/api/peer/tunnel'), ua: navigator.userAgent,
      node: typeof window.require !== 'undefined' || typeof window.process !== 'undefined' }
  })
  assert(health.ok && health.desktopInstance === service.instance)
  assert.deepEqual(tunnel, { ok: true, wanted: false, ready: false, url: '', temporary: false })
  assert(!node && ua.includes('Electron/' + info.electron))
  assert.deepEqual(await digest(join(profile, 'runtime/dist')), report.dist)
  Object.assign(run, { pid: info.pid, servicePid: service.pid, instanceHash: sha(service.instance).slice(0, 16),
    origin, electron: info.electron, profileVerified: true, runtimeDistVerified: true, health: true, tunnel,
    sandbox: info.sandbox, nodeExposed: node, externalProxy: info.external, window: await page.evaluate(() => [innerWidth, innerHeight]) })
  pass(`第 ${report.launches.length} 次真实启动：Electron ${info.electron}，独立资料目录和回环服务 ${port}，公网同步关闭`)
}

async function launch(launcher, port, proxyPort, check) {
  const run = { errors: [] }
  report.launches.push(run)
  const app = await launcher._electron.launch(hostOptions(port, proxyPort, launcher.executablePath))
  try {
    const page = await app.firstWindow({ timeout: 12_000 })
    page.setDefaultTimeout(8000)
    page.on('pageerror', e => run.errors.push(e.message))
    page.on('crash', () => run.errors.push('renderer crash'))
    await page.waitForURL(`http://${loopback}:${port}/`, { timeout: 65_000 })
    await page.locator('.r7-nav').waitFor()
    await verifyHost(app, page, port, proxyPort, run)
    const win = await app.browserWindow(page)
    async function shot(label) {
      // webContents.capturePage 读取的是已提交的原生画面；DOM 就绪时可能仍是上一个转场帧。
      await page.evaluate(async () => {
        await document.fonts.ready
        await new Promise(resolve => requestAnimationFrame(resolve))
        const active = document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime < 1500)
        await Promise.allSettled(active.map(a => a.finished))
      })
      await delay(250)
      const png = Buffer.from(await win.evaluate(async w => (await w.webContents.capturePage()).toPNG().toString('base64')), 'base64')
      assert(png.length > 5000 && png.toString('ascii', 1, 4) === 'PNG')
      const file = join(images, label + '.png')
      await writeFile(file, png, { flag: 'wx' })
      report.screenshots.push({ file: relative(file), size: [png.readUInt32BE(16), png.readUInt32BE(20)], sha256: sha(png) })
    }
    try {
      await check(page, shot, win)
      assert.deepEqual(run.errors, [])
      assert.equal(app.windows().length, 1, '不应产生新窗口')
    } catch (error) {
      await shot('failure').catch(() => {})
      throw error
    }
  } finally {
    try { run.audit = await app.evaluate(() => globalThis.r7Audit) } finally { await app.close() }
    // 原 before-quit 负责退出服务；只有能在相同地址再次绑定时才进入第二次启动。
    const probe = createServer()
    await listen(probe, port)
    await stop(probe)
    run.portReleased = true
  }
  assert(run.audit.installed && !run.audit.externalCompleted && !run.audit.externalShell)
}

async function execute() {
  const launcher = await prepare()
  if (checkOnly) return
  await mkdir(images)
  const sink = createServer(socket => { report.proxyRejected++; socket.destroy() })
  const proxyPort = await listen(sink)
  try {
    const probe = createServer()
    const port = await listen(probe)
    await stop(probe)
    assert(port > 9999 && port !== proxyPort)
    const saved = await workflows(launcher, port, proxyPort)
    const [a, b] = report.launches
    assert(a.pid !== b.pid && a.servicePid !== b.servicePid && a.instanceHash !== b.instanceHash && a.origin === b.origin)
    assert(a.portReleased && b.portReleased && saved)
    report.serviceRejected = (await readFile(join(profile, 'blocked.log'), 'utf8').catch(e => {
      if (e.code !== 'ENOENT') throw e
      return ''
    })).split('\n').filter(Boolean).length
    assert.deepEqual(await digest(join(root, 'dist')), report.dist, '集成构建已改变，请对新版本复验')
    pass('两轮主机和服务实例均不同，端口均已释放，原 dist 哈希未变')
  } finally { await stop(sink) }
}

async function main() {
  try {
    await execute()
    report.passed = true
  } catch (e) {
    report.error = (e.stack || String(e)).replaceAll(root, '<root>').slice(0, 2000)
    console.error(report.error)
    process.exitCode = 1
  } finally {
    try {
      assert(path.dirname(temp) === logDir && /^desktop-\d+-\w{6}$/.test(tag) && await realpath(temp) === temp)
      await rm(temp, { recursive: true, maxRetries: 6, retryDelay: 300 })
      report.tempRemoved = true
    } catch (error) {
      report.tempRemoved = report.passed = false
      report.cleanupError = error.message
      console.error(error.message)
      process.exitCode = 1
    }
    report.finished = new Date().toISOString()
    const log = join(logDir, tag + '.json')
    await writeFile(log, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
    console.log(relative(log))
  }
}

// 只读已由产品创建的 IndexedDB；不注入演示数据、不调用产品库函数自证写入成功。
async function snapshot(page) {
  return page.evaluate(async () => {
    const get = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const open = indexedDB.open('anime-log')
    open.onupgradeneeded = () => open.transaction.abort()
    const db = await get(open)
    try {
      const names = ['works', 'seasons', 'logs', 'mediaShelf', 'recordEvents', 'recordStates', 'personalPlans', 'relations']
      const tx = db.transaction(names, 'readonly')
      return Object.fromEntries(await Promise.all(names.map(async name => [name, await get(tx.objectStore(name).getAll())])))
    } finally { db.close() }
  })
}

async function workflows(launcher, port, proxyPort) {
  const novel = '雾灯岛来信', manga = '雾灯岛画卷', evidence = '隔离验收 · 虚构改编说明'
  const button = (root, name) => root.getByRole('button', { name, exact: true })
  const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
  const field = (root, name) => root.getByLabel(name, { exact: true })
  const tools = p => p.getByRole('navigation', { name: '入口', exact: true })
  const category = (p, name) => button(p.getByRole('group', { name: '作品分类' }), name)
  const shelf = p => dialog(p, '影视书架')
  const focused = async locator => {
    await locator.waitFor()
    assert(await locator.evaluate(el => document.activeElement === el), `应聚焦 ${locator}`)
  }
  async function enter(p, target) {
    await target.waitFor()
    for (let count = 0; count <= 70; count++) {
      if (await target.evaluate(el => document.activeElement === el)) {
        await p.keyboard.press('Enter')
        return
      }
      await p.keyboard.press('Tab')
    }
    assert.fail(`Tab 未到达 ${target}`)
  }
  async function modal(layer) {
    await layer.waitFor()
    assert(await layer.evaluate(el => {
      const b = document.querySelector('.r7-nav-tools').getBoundingClientRect()
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
      return el.matches('dialog:modal') && el.contains(document.activeElement) && !hit?.closest('.r7-nav')
    }), '弹窗未建立原生模态、焦点不在弹窗内或背景仍可点击')
  }
  async function add(p, kind, title, progress, number) {
    await category(p, kind).click()
    await button(p.locator('.cl-toolbar'), '手动添加').click()
    const box = shelf(p)
    await modal(box)
    await field(box, '作品名').waitFor()
    assert.equal(await button(box, '手动添加').count(), 0, '手动添加应直达编辑器')
    await field(box, '作品名').fill(title)
    await field(box, '作者 / 笔名').fill('验证作者')
    await field(box, progress).fill(number)
    await button(box, '确认收藏').click()
    await button(box, '保存进度').waitFor()
    assert.equal(await field(box, progress).inputValue(), number)
  }
  async function closeShelf(p) {
    await button(shelf(p), '关闭影视书架').click()
    await shelf(p).waitFor({ state: 'hidden' })
  }
  async function openNovel(p) {
    await category(p, '小说').click()
    const card = p.locator('.cl-card').filter({ hasText: novel })
    await card.filter({ hasText: '第6章' }).waitFor()
    await card.locator('.cl-summary').click()
    const box = shelf(p)
    await modal(box)
    assert.equal(await field(box, '当前章数').inputValue(), '6')
    assert.equal(await field(box, '页码').inputValue(), '17')
  }
  async function graph(p) {
    await enter(p, button(shelf(p), '关系网'))
    const g = dialog(p, '作品关系网')
    await modal(g)
    await g.locator('h1').filter({ hasText: novel }).waitFor()
    // R8 默认先读清单；明确进入全景后继续原键盘、方向、证据与箭头断言。
    await enter(p, button(g, '关系全景'))
    await g.locator('.wn-card[data-focus=true]').filter({ hasText: novel }).waitFor()
    assert.equal(await g.getByRole('switch', { name: '防剧透' }).getAttribute('aria-checked'), 'true')
    return g
  }
  let saved
  await launch(launcher, port, proxyPort, async (p, shot) => {
    const entry = button(tools(p), '设置')
    await enter(p, entry)
    const settings = dialog(p, '设置')
    await modal(settings)
    await focused(settings.getByRole('tab', { name: '快捷键' }))
    await p.keyboard.press('ArrowRight')
    const data = settings.getByRole('tab', { name: '数据' })
    await focused(data)
    assert.equal(await data.getAttribute('aria-selected'), 'false')
    await p.keyboard.press('Enter')
    const toggle = field(settings, '试用影视书架')
    assert(!await toggle.isChecked())
    await toggle.check()
    await p.keyboard.press('Escape')
    await settings.waitFor({ state: 'hidden' })
    await focused(entry)
    for (const rows of Object.values(await snapshot(p))) assert.equal(rows.length, 0, '首启不是空库')
    pass('空库、设置原生模态、Tab / Enter / 方向键、Esc 还焦、界面开启书架')
    await add(p, '漫画', manga, '当前话数', '3')
    await closeShelf(p)
    await add(p, '小说', novel, '当前章数', '2')
    const box = shelf(p)
    await field(box, '当前章数').fill('6')
    await field(box, '页码').fill('17')
    await button(box, '保存进度').click()
    await button(box, '撤销上次进度').waitFor()
    await box.locator('.ms-editor h3').scrollIntoViewIfNeeded()
    await shot('01-progress')
    await closeShelf(p)
    await openNovel(p)
    const before = await snapshot(p)
    assert.equal(before.mediaShelf.length, 2)
    const book = before.mediaShelf.find(row => row.kind === 'novel')
    const comic = before.mediaShelf.find(row => row.kind === 'manga')
    assert.deepEqual([book.title, book.position.number, book.position.page, comic.title, comic.position.number], [novel, 6, 17, manga, 3])
    const events = before.recordEvents.toSorted((a, b) => a.occurredAt - b.occurredAt)
    assert.deepEqual(events.map(e => [e.recordId, e.before.number, e.after.number, e.after.page]),
      [[comic.id, 0, 3, 0], [book.id, 0, 2, 0], [book.id, 2, 6, 17]])
    pass('手动录入漫画 3 话、小说 2→6 章 17 页，独立读回 3 条进度事件')
    const g = await graph(p)
    await button(g, '添加关联').click()
    const from = 'record:' + comic.id, to = 'record:' + book.id
    await g.getByRole('combobox', { name: '作品 A', exact: true }).selectOption(from)
    await g.getByRole('combobox', { name: '作品 B', exact: true }).selectOption(to)
    await g.getByLabel('关系类型').selectOption('adaptation')
    await g.getByLabel('个人依据（选填）').fill(evidence)
    await button(g, '确认添加').click()
    await g.locator('.wn-toast').filter({ hasText: '已保存个人关联' }).waitFor()
    await g.locator('.wn-card').filter({ hasText: manga }).waitFor()
    saved = await snapshot(p)
    assert.equal(saved.relations.length, 1)
    const [edge] = saved.relations
    assert.deepEqual([edge.from, edge.to, edge.kind, edge.status, edge.source, edge.evidence],
      [from, to, 'adaptation', 'confirmed', 'user', evidence])
    assert.deepEqual({ ...saved, relations: [] }, before)
    report.persisted = { records: saved.mediaShelf.length, events: saved.recordEvents.length, relations: saved.relations.length,
      beforeRestart: sha(JSON.stringify(saved)) }
    pass('个人关联：漫画改编自小说，依据、方向及无附带进度写入核验通过')
  })
  await launch(launcher, port, proxyPort, async (p, shot, win) => {
    await category(p, '全部').click()
    await p.locator('.cl-card').filter({ hasText: manga }).waitFor()
    await p.locator('.cl-card').filter({ hasText: novel }).waitFor()
    const loaded = await snapshot(p)
    report.persisted.afterRestart = sha(JSON.stringify(loaded))
    assert.deepEqual(loaded, saved)
    await shot('02-restart')
    await openNovel(p)
    pass('重启后书架开关、记录、进度、关系及八张业务表逐项一致；界面仍为第 6 章 17 页')
    const g = await graph(p)
    const other = g.locator('.wn-card').filter({ hasText: manga })
    await enter(p, other)
    await g.locator('.wn-card[data-focus=true]').filter({ hasText: manga }).waitFor()
    await p.keyboard.press('Escape')
    await g.locator('.wn-card[data-focus=true]').filter({ hasText: novel }).waitFor()
    await enter(p, button(g, '查两部的关系'))
    const direction = g.locator('.wn-step .wn-direction')
    await direction.waitFor()
    assert.deepEqual(await direction.locator('.wn-end-title, :scope > strong').allTextContents(), [novel, '改编版本', manga])
    assert.deepEqual(await direction.locator('.wn-end-edition').allTextContents(), ['验证作者', '验证作者'])
    await g.locator('.wn-step').filter({ hasText: evidence }).waitFor()
    const line = g.locator('.wn-lines g[data-active=true] .wn-stroke')
    assert(await line.evaluate(path => {
      const target = path.getAttribute('marker-end')?.match(/#([^)"]+)/)?.[1]
      return target && document.getElementById(target)?.tagName === 'marker' && path.getTotalLength() > 0
    }))
    await button(g, '结束比较').waitFor()
    await shot('03-relation')
    await p.keyboard.press('Escape')
    await button(g, '查两部的关系').waitFor()
    await p.keyboard.press('Escape')
    await g.getByRole('heading', { name: /^关系清单/ }).waitFor()
    await p.keyboard.press('Escape')
    await g.waitFor({ state: 'hidden' })
    await focused(button(shelf(p), '关系网'))
    await closeShelf(p)
    pass('图谱 Tab / Enter 换节点、比较、真实方向箭头与依据、Esc 逐层返回和还焦')
    const entry = button(tools(p), 'AI 助手')
    await enter(p, entry)
    const local = dialog(p, '书架助手')
    await modal(local)
    await local.getByText('已选 1 / 1 个版本', { exact: true }).waitFor()
    assert((await local.innerText()).includes(novel) && !(await local.innerText()).includes(manga))
    await shot('04-shelf-assistant')
    await p.keyboard.press('Escape')
    await local.waitFor({ state: 'hidden' })
    await focused(entry)
    pass('小说分类按当前版本打开本机书架助手，不混入漫画，Esc 还焦')
    await category(p, '动画').click()
    await enter(p, entry)
    const panel = dialog(p, '番账 AI 助手')
    const input = field(panel, '发给番账 AI 助手')
    const draft = '临时资料测试草稿，不发送。'
    await input.fill(draft)
    await input.evaluate(el => el.setSelectionRange(2, 6))
    const width = await p.evaluate(() => innerWidth)
    for (const zoom of [2, 1]) {
      await win.evaluate((w, z) => w.webContents.setZoomFactor(z), zoom)
      await p.waitForFunction(w => Math.abs(innerWidth - w) <= 1 &&
        document.querySelector('.assistant-dialog[open]')?.dataset.layout === (innerWidth <= 650 ? 'phone' : innerWidth < 940 ? 'drawer' : 'dock'), width / zoom)
      assert.deepEqual(await input.evaluate(el => [document.activeElement === el, el.value, el.selectionStart, el.selectionEnd]), [true, draft, 2, 6])
      for (const control of [input, button(panel, '发送')]) {
        assert(await control.evaluate(el => {
          const r = el.getBoundingClientRect()
          return r.top >= 0 && r.bottom <= innerHeight + 1 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        }))
      }
      if (zoom === 2) await shot('05-assistant-200')
    }
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    await focused(entry)
    assert.deepEqual(await snapshot(p), saved)
    pass('助手 200% / 100% 切换，草稿选区、焦点、控件命中和 Esc 返回；未发送、业务表未变')
  })
  return saved
}

await main()
