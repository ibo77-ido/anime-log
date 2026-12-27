/**
 * 桌面启动器的网页入口。无参数进入菜单，不因旧脚本误开公网。
 * 不再按端口、进程名清场：另一个窗口、独立安装版和其他 Node 工具可能都在工作。
 * 仅 --tunnel 让服务端管理 cloudflared；地址显示器退出不应中断本机服务。
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const APP = path.resolve(import.meta.dirname, '..')
const PORT = 5273
const origin = `http://127.0.0.1:${PORT}`
const instance = randomUUID()
const children = new Set()
let stopping = false
// 旧「停止全部」仅通知这套启动器。不要通过端口或进程名猜测服务的所有者。
const control = String.raw`\\.\pipe\anime-log-r7-web-${PORT}`
function stopWeb() {
  const socket = net.connect(control, () => socket.end('stop'))
  socket.setTimeout(2500, () => socket.destroy(new Error('停止请求超时')))
  socket.on('data', () => console.log('  已通知本次启动器停止网页服务。'))
  socket.on('error', error => {
    console.log(error.code === 'ENOENT' ? '  没有由 R7 启动器管理的网页。独立窗口请直接关闭。' : error.message)
    if (error.code !== 'ENOENT') process.exitCode = 1
  })
}
function bindControl() {
  const pipe = net.createServer(socket => {
    socket.setTimeout(1500, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.once('data', data => {
      if (data.toString() !== 'stop') return socket.destroy()
      socket.end('ok', () => shutdown())
    })
  })
  pipe.on('error', () => console.warn('  无法启用停止快捷方式，请在本窗口按 Ctrl+C 停止。'))
  pipe.listen(control)
}

function start(args, env = process.env) {
  const proc = spawn(process.execPath, args, { cwd: APP, env, stdio: 'inherit', windowsHide: true })
  children.add(proc)
  proc.once('exit', () => children.delete(proc))
  proc.once('error', err => {
    if (!proc.pid) children.delete(proc)
    console.error(`  [失败] ${args[0]}：${err.message}`)
  })
  return proc
}

function killAll() {
  for (const proc of children) {
    if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) continue
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 })
    } else {
      proc.kill()
    }
  }
  children.clear()
}

function shutdown(code = 0) {
  stopping = true
  process.exit(code)
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown())
process.on('exit', killAll)

function checkBuild() {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('请使用 Node.js 24。')
  for (const dependency of ['undici', 'qrcode', 'opencc-js', 'pinyin-pro']) {
    try { import.meta.resolve(dependency) } catch { throw Error(`缺少 ${dependency}，请先在项目目录运行 npm ci。`) }
  }
  const dist = path.join(APP, 'dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const entry = /<script[^>]+src="\/(assets\/[\w.-]+\.js)"/.exec(html)?.[1]
  const assets = /<meta name="anime-log-offline" content="([^"]+)"/.exec(html)?.[1].split(' ') ?? []
  if (!entry || !assets.includes(entry) || !assets.some(file => file.endsWith('.css')) ||
    assets.some(file => !/^assets\/[\w.-]+\.(js|css)$/.test(file) || !fs.statSync(path.join(dist, file), { throwIfNoEntry: false })?.isFile())) {
    throw Error('入口或离线分包缺失，不启动不完整的网页。')
  }
  if (!fs.readFileSync(path.join(dist, entry), 'utf8').includes('r7-destinations')) {
    throw Error('检测到旧版网页，请先重新构建 R7。')
  }
  console.log(`  网页构建：${entry}，${assets.length} 个脚本和样式。`)
}

// 先检查实际监听地址；不向占用端口的其他程序发送探测请求。
async function checkPort(host) {
  const socket = net.createServer()
  await new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.listen(PORT, host, () => socket.close(resolve))
  })
}

async function waitServerReady() {
  const until = Date.now() + 20_000
  while (Date.now() < until) {
    try {
      const response = await fetch(`${origin}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(1200) })
      const body = await response.json()
      if (response.ok && body.ok && body.desktopInstance === instance) return
    } catch { /* 服务还没完成监听 */ }
    await sleep(300)
  }
  throw Error('20 秒内未能确认本次服务，已取消启动。')
}

async function main() {
  let mode = process.argv[2] ?? '--menu'
  if (process.argv.length > 3) throw Error('启动参数过多。')
  if (mode === '--stop-web' && process.platform === 'win32') return stopWeb()
  if (mode === '--menu' || mode === '--check') {
    const { checkMenu, chooseMode, openLegacy } = await import('./launch-menu.mjs')
    if (mode === '--check') checkMenu()
    else {
      mode = chooseMode()
      if (!mode) return
      if (mode === '--legacy') return openLegacy()
    }
  }
  if (!['--trial', '--check', '--local', '--lan', '--tunnel'].includes(mode)) {
    throw Error('请选择 --trial、--check、--local、--lan 或 --tunnel。')
  }
  try { checkBuild() } catch (error) {
    throw Error(`${error.message}\n  检查依赖后，在 ${APP} 运行 npm run build。`)
  }
  if (mode === '--trial') {
    const { openTrial } = await import('./launch-menu.mjs')
    return openTrial()
  }
  if (mode === '--check') {
    console.log('  [OK] 网页资源检查完成，未启动服务或公网隧道。')
    return
  }
  if (process.env.ANIME_LOG_PUBLIC_TRIAL === '1') throw Error('当前环境为受限演示模式，请使用独立试用入口。')
  const host = mode === '--local' ? '127.0.0.1' : '0.0.0.0'
  await checkPort(host)
  const tunnel = mode === '--tunnel' && process.env.ANIME_LOG_PUBLIC_SYNC !== '0'
  const server = start(['server/index.mjs', ...(tunnel ? ['--resident'] : [])], {
    ...process.env, HOST: host, PORT: String(PORT), ANIME_LOG_DESKTOP_INSTANCE: instance,
    ANIME_LOG_PUBLIC_SYNC: tunnel ? '1' : '0', ANIME_LOG_ENABLE_DUMP: '0',
  })
  server.once('error', () => shutdown(1))
  server.once('exit', code => {
    if (stopping) return
    if (code !== 0) console.error('  [失败] 服务已退出，请检查上方错误。')
    shutdown(code ?? 1)
  })
  await waitServerReady()
  if (process.platform === 'win32') bindControl()
  console.log(`\n  服务已就绪。在电脑浏览器打开 ${origin}/`)
  console.log('  请保持这个窗口打开；按 Ctrl+C 停止本次服务。')
  if (!tunnel) {
    console.log(mode === '--local' ? '  仅本机访问，未启用局域网和公网。' : '  仅本机和局域网可用，未启用公网。')
    return
  }
  console.log('  等待公网入口。手机配对请用「设置 → 数据 → 同步 → 发起」中的新二维码。')
  const display = start(['scripts/tunnel-run.mjs', '--managed'])
  display.once('close', () => {
    if (!stopping) console.log('  地址显示器已退出，本机与局域网服务仍在运行。请到「设备同步」查看连接状态。')
  })
}

main().catch(error => {
  console.error('  [失败] ' + (error.code === 'EADDRINUSE'
    ? `端口 ${PORT} 已被占用。请使用已打开的番账窗口，或先关闭原服务再试。未结束任何已有进程。`
    : error.message))
  shutdown(1)
})
