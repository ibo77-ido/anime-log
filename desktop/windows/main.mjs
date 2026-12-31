import { app, BrowserWindow, shell, utilityProcess } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import { randomUUID } from 'node:crypto'

const VERSION = app.getVersion()
const candidate = app.isPackaged && VERSION.includes('-')
const portOverride = process.env.ANIME_LOG_DESKTOP_PORT
const PORT = portOverride && /^\d{4,5}$/.test(portOverride) && Number(portOverride) <= 65535 ? Number(portOverride) : candidate ? 15381 : 5273
const INSTANCE = randomUUID()
const LOCAL_ORIGIN = `http://127.0.0.1:${PORT}`
const PACKAGED = app.isPackaged
const RESOURCES = PACKAGED ? path.join(process.resourcesPath, 'app') : path.dirname(fileURLToPath(import.meta.url))
// 工程启动器直接加载本轮构建和服务，绝不复用可能仍是旧版的打包暂存目录。
const r8 = !PACKAGED && process.argv.includes('--r8-local')
const local = r8 || (!PACKAGED && process.argv.includes('--r7-local'))
const localName = r8 ? 'R8' : 'R7'
const STAGE = local ? path.resolve(RESOURCES, '../..') : path.join(RESOURCES, '.stage')
if (local && (!process.env.ANIME_LOG_DESKTOP_TEST_PROFILE || process.env.ANIME_LOG_PUBLIC_SYNC !== '0' || PORT !== (r8 ? 15382 : 15380) ||
  (r8 && process.env.ANIME_LOG_DESKTOP_TEST_PROFILE !== path.join(process.env.LOCALAPPDATA || '', 'Fanzhang-R8-Dev')))) {
  throw Error('请使用番账 ' + localName + ' 启动器打开独立窗口。')
}

app.setAppUserModelId(r8 ? 'cn.fanzhang.desktop.r8dev' : candidate ? 'cn.fanzhang.desktop.rc' : 'cn.fanzhang.desktop')
app.name = candidate ? '番账 RC' : '番账'
if (process.env.ANIME_LOG_DESKTOP_TEST_PROFILE) app.setPath('userData', path.resolve(process.env.ANIME_LOG_DESKTOP_TEST_PROFILE))

let window
let server
let closing = false

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function statusPage(message, detail = '') {
  const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c])
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>番账</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f5f1;color:#24352e;font:15px/1.8 system-ui,"Microsoft Yahei",sans-serif}.card{width:min(540px,calc(100% - 36px));padding:36px;border:1px solid #e6e4dc;border-radius:22px;background:white;box-shadow:0 18px 60px #26392b12}.brand{display:flex;align-items:center;gap:15px;margin-bottom:20px}.icon{display:grid;place-items:center;width:54px;height:54px;background:#216958;color:white;border-radius:16px;font:bold 28px system-ui}.title{font-size:24px;font-weight:700}.sub{color:#778179;font-size:13px}.status{padding:15px 17px;border-radius:14px;background:#f4f6f3}.hint{color:#778179;font-size:12px}</style><main class="card"><header class="brand"><span class="icon">番</span><div><div class="title">番账</div><div class="sub">把每一集看过，记得清清楚楚</div></div></header><div class="status">${escape(message)}</div>${detail ? `<p class="hint">${escape(detail)}</p>` : ''}<p class="hint">本机地址：127.0.0.1:${PORT} · ${local ? localName + ' 独立窗口' : PACKAGED ? '独立 Windows 桌面版' : `开发版 ${VERSION}`}</p></main></html>`
}

function showStatus(message, detail = '') {
  if (window && !window.isDestroyed()) void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(statusPage(message, detail))}`)
}

async function createRuntimeDirectory() {
  const directory = path.join(app.getPath('userData'), 'runtime')
  await fs.mkdir(directory, { recursive: true })
  const sourceDist = path.join(STAGE, 'dist')
  const targetDist = path.join(directory, 'dist')
  if (!(await fs.stat(sourceDist).catch(() => null)) && (PACKAGED || local)) throw new Error('找不到安装包内的网页资源')
  if (await fs.stat(sourceDist).catch(() => null)) {
    if ((local && path.relative(directory, await fs.realpath(directory)) !== '') || (await fs.lstat(targetDist).catch(() => null))?.isSymbolicLink()) {
      throw Error('运行目录被重定向，未替换网页资源。')
    }
    await fs.rm(targetDist, { recursive: true, force: true })
    await fs.cp(sourceDist, targetDist, { recursive: true })
  }
  return directory
}

async function startServer() {
  // 单实例锁先于端口检查：再次双击只唤醒已有窗口，不会重写它的运行目录。
  if (local) await new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', error => reject(error.code === 'EADDRINUSE'
      ? new Error(`本机端口 ${PORT} 已被其他程序占用。请释放该端口后重新打开番账。`) : error))
    probe.listen(PORT, '127.0.0.1', () => probe.close(resolve))
  })
  const workdir = await createRuntimeDirectory()
  const serverEntry = path.join(local ? RESOURCES : STAGE, 'server-entry.cjs')
  if (!(await fs.stat(serverEntry).catch(() => null))) throw new Error('启动组件不完整，请重新下载并安装。')
  const executableDirectory = path.join(STAGE, 'bin')
  const environment = {
    ...process.env,
    HOST: local || process.env.ANIME_LOG_DESKTOP_TEST_PROFILE ? '127.0.0.1' : '0.0.0.0',
    PORT: String(PORT),
    ANIME_LOG_PUBLIC_SYNC: process.env.ANIME_LOG_PUBLIC_SYNC === '0' ? '0' : '1',
    ANIME_LOG_DESKTOP_APP: '1',
    ANIME_LOG_DESKTOP_INSTANCE: INSTANCE,
    ANIME_LOG_ENABLE_DUMP: '0',
    ANIME_LOG_AI_SETTINGS_FILE: path.join(app.getPath('userData'), 'cloud-settings.dpapi'),
    PATH: `${executableDirectory}${path.delimiter}${process.env.PATH || process.env.Path || ''}`,
    Path: `${executableDirectory}${path.delimiter}${process.env.Path || process.env.PATH || ''}`,
  }
  if (!(await fs.stat(path.join(executableDirectory, 'cloudflared.exe')).catch(() => null))) {
    environment.ANIME_LOG_PUBLIC_SYNC = '0'
  }
  server = utilityProcess.fork(serverEntry, r8 ? ['--r8-local'] : local ? ['--r7-local'] : [], {
    cwd: workdir,
    env: environment,
    serviceName: '番账本机服务',
    stdio: 'pipe',
  })
  server.on('spawn', () => showStatus('正在启动本机服务并检查联网状态……'))
  server.on('error', error => { if (!closing) showStatus('本机服务没有启动成功。', error.message) })
  let exited = false
  server.on('exit', code => { exited = true; if (!closing && code !== 0) showStatus('本机服务意外退出。', `退出代码 ${code}。关闭再重新打开番账后重试。`) })
  // 子进程输出由桌面主进程收集，服务状态以 API 探活为准。
  server.stdout?.on('data', () => {})
  server.stderr?.on('data', () => {})
  const deadline = Date.now() + 60_000
  let lastError = ''
  while (Date.now() < deadline) {
    if (closing) throw new Error('启动已取消')
    try {
      const response = await fetch(`${LOCAL_ORIGIN}/api/health`, { signal: AbortSignal.timeout(1200) })
      const body = await response.json()
      if (response.ok && body.ok === true && body.desktopInstance === INSTANCE) return
    } catch (error) { lastError = error.message }
    if (!server || server.killed || exited) throw new Error('番账服务已退出，请重试或检查 Windows 安全软件。')
    await sleep(350)
  }
  throw new Error(`等待本机服务超时。${lastError || '请检查端口占用后再重开番账。'}`)
}

function openWindow() {
  window = new BrowserWindow({
    title: local ? '番账 ' + localName : candidate ? `${app.name} · ${VERSION}` : app.name,
    ...(local ? { icon: path.join(RESOURCES, 'icon.ico') } : {}),
    width: 1440,
    height: 940,
    minWidth: 1024,
    minHeight: 720,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f6f5f1',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  if (local || candidate) window.on('page-title-updated', event => event.preventDefault())
  window.once('ready-to-show', () => window.show())
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') void shell.openExternal(url)
    } catch { /* 拒绝格式错误的外链 */ }
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${LOCAL_ORIGIN}/`) && !url.startsWith(`${LOCAL_ORIGIN}?`) && !url.startsWith(`${LOCAL_ORIGIN}#`)) event.preventDefault()
  })
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(statusPage('正在准备番账桌面版……'))}`)
}

async function stopServer() {
  if (!server || closing) return
  closing = true
  await new Promise(resolve => {
    const timer = setTimeout(() => { try { server.kill() } catch { /* 已退出 */ }; resolve() }, 3500)
    server.once('exit', () => { clearTimeout(timer); resolve() })
    try { server.postMessage({ type: 'shutdown' }) } catch { clearTimeout(timer); resolve() }
  })
  server = null
}

app.on('before-quit', event => {
  if (server && !closing) {
    event.preventDefault()
    void stopServer().finally(() => app.quit())
  }
})

const lock = app.requestSingleInstanceLock()
if (!lock) app.quit()
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); if (!window.isVisible()) window.show(); window.focus() } })
  app.whenReady().then(async () => {
    openWindow()
    try {
      await startServer()
      if (window && !window.isDestroyed()) await window.loadURL(`${LOCAL_ORIGIN}/`)
    } catch (error) {
      showStatus('启动番账失败。', `${error.message} · 请稍后重试；数据仍保存在本机独立资料目录中。`)
    }
  })
}
