/**
 * 一键启动：本机服务 + Cloudflare 隧道，都挂在这一个进程底下。
 *
 * 四条不变量（别再改错）：
 *
 *   0. 每次启动都是一次干净重启。先收掉上一次遗留的后台（旧的启动器、
 *      5273 上的服务、tunnel-run、残留的 cloudflared），再起全新的进程。
 *      不再复用「已经在跑」的旧服务：旧服务可能只监听 127.0.0.1、跑的是旧代码、
 *      隧道可能是上一个 cloudflared 留下的——复用它们正是「手机打不开 / 地址
 *      连着连着 502」的来源。清理逻辑在 scripts/reclaim-previous.ps1。
 *
 *   1. 隧道连不上 ≠ 服务该停。隧道失败时保留本机服务，局域网继续可用，
 *      否则「局域网地址同样能用」就是一句谎话——手机扫码必然打不开。
 *
 *   2. 手机要连，服务必须监听 0.0.0.0。只监听 127.0.0.1 的服务，本机浏览器
 *      能开、手机连不上。
 *
 *   3. 隧道只能有一个主人。这里只起 tunnel-run.mjs 做「显示 + 二维码」，
 *      cloudflared 由服务端的 peer-tunnel 统一管理。以前两边各起一条，
 *      抢 Cloudflare 的免费配额，换来 429 Too Many Requests。
 *
 * 没有用批处理的 start 去起"独立窗口"，因为那种子进程属于发起它的作业对象：
 * 脚本一退出，服务和隧道可能一起被回收，表现是"明明打印了地址，过一会儿就 502"。
 * 这里两个都是本进程的子进程，窗口在就一直在，关窗口时整棵进程树一起收掉。
 */
import { execSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const PORT = 5273

const children = []
let stopping = false
let serverAlive = false

function track(proc) {
  children.push(proc)
  return proc
}

/** 结束一个子进程及其全部后代（Windows 下 p.kill() 只杀直接子进程，会漏掉 cloudflared） */
function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 })
    } catch { /* 已经退了就算了 */ }
  } else {
    try { process.kill(pid, 'SIGTERM') } catch { /* ignore */ }
  }
}

function killAll() {
  const list = children.splice(0)
  for (const p of list) killTree(p.pid)
}

function shutdown(code = 0) {
  stopping = true
  killAll()
  process.exit(code)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
process.on('SIGHUP', () => shutdown(0))
process.on('exit', killAll)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function probe(host = '127.0.0.1') {
  return new Promise((resolve) => {
    const req = http.get({ host, port: PORT, path: '/', timeout: 1200 }, (res) => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

function lanUrls() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((x) => x && x.family === 'IPv4' && !x.internal)
    .filter((x) => !/^172\.(1[6-9]|2\d|3[01])\./.test(x.address))
    .filter((x) => !/^169\.254\./.test(x.address))
    .map((x) => `http://${x.address}:${PORT}`)
}

function showLanFallback() {
  const urls = lanUrls()
  if (urls.length) for (const u of urls) console.log('    ' + u)
  else console.log('    （没找到局域网地址，检查一下网络连接）')
}

const KILL_REASON = {
  PORT: `占用端口 ${PORT}`,
  SCRIPT: '旧启动器 / 隧道显示脚本',
  TUNNEL: '旧隧道（cloudflared）',
  CHILD: '旧进程的子进程',
}

/** 收掉上一次运行遗留的后台进程；返回被结束的进程描述 */
function reclaimPrevious() {
  const script = path.join(APP, 'scripts', 'reclaim-previous.ps1')
  if (!fs.existsSync(script)) return []
  const keep = [process.pid, process.ppid].filter((n) => Number.isInteger(n) && n > 0).join(',')
  const r = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Port', String(PORT), '-Keep', keep,
  ], { encoding: 'utf8', windowsHide: true, timeout: 25000 })
  const killed = []
  for (const line of (r.stdout || '').split(/\r?\n/)) {
    const m = /^KILLED\|(\d+)\|([^|]*)\|([A-Z]+)\s*$/.exec(line.trim())
    if (!m) continue
    killed.push({ pid: m[1], name: m[2], reason: KILL_REASON[m[3]] || m[3] })
  }
  return killed
}

/** 等旧服务真正让出端口；超时返回 false */
async function waitPortFree(ms = 8000) {
  const until = Date.now() + ms
  do {
    if (!(await probe())) return true
    await sleep(300)
  } while (Date.now() < until)
  return !(await probe())
}

function startServer() {
  const server = track(spawn(process.execPath, ['server/index.mjs', '--resident'], {
    cwd: APP,
    env: { ...process.env, HOST: '0.0.0.0', PORT: String(PORT) },
    stdio: 'inherit',
    windowsHide: true,
  }))
  serverAlive = true
  server.on('exit', (code) => {
    serverAlive = false
    if (stopping) return
    if (code) {
      console.log(`  [失败] 服务退出（code ${code}），请看上面最后几行。`)
      shutdown(1)
    }
  })
  return server
}

async function waitServerReady() {
  for (let i = 0; i < 40; i += 1) {
    if (await probe()) return true
    await sleep(500)
  }
  return false
}

function banner() {
  console.log('')
  console.log('  ============================================================')
  console.log('   番账 · 一键启动')
  console.log('  ============================================================')
  console.log('')
}

async function main() {
  banner()

  // 0. 干净重启：旧的不去，新的不来
  const killed = reclaimPrevious()
  if (killed.length) {
    console.log(`  发现上一次遗留的后台进程，正在关闭（${killed.length} 个）：`)
    for (const k of killed) console.log(`    - ${k.name} (PID ${k.pid})：${k.reason}`)
  } else {
    console.log('  没有发现遗留的后台进程。')
  }

  if (!(await waitPortFree())) {
    console.log(`  [失败] 端口 ${PORT} 仍被占用，旧进程没能关掉，无法启动新服务。`)
    console.log('         请手动结束占用该端口的程序后再试。')
    process.exit(1)
  }

  // 旧隧道地址属于已经被关掉的 cloudflared，删掉以免把失效地址当现成的
  try { fs.rmSync(path.join(APP, 'logs', 'tunnel-url.txt'), { force: true }) } catch { /* ignore */ }

  console.log('  正在启动新的本机服务……')
  startServer()
  if (!(await waitServerReady())) {
    console.log('  [失败] 20 秒内服务没起来，看上面服务打印的报错。')
    shutdown(1)
  }
  console.log('  服务已就绪。局域网地址：')
  showLanFallback()

  console.log('')
  console.log('  接着连 Cloudflare……')
  console.log('')

  const tunnel = track(spawn(process.execPath, [path.join('scripts', 'tunnel-run.mjs'), '--managed'], {
    cwd: APP,
    stdio: 'inherit',
    windowsHide: true,
  }))

  tunnel.on('exit', async (code) => {
    if (stopping) return
    console.log('')
    if (!code) {
      console.log('  [结束] 隧道已停止。')
      shutdown(0)
      return
    }

    console.log('  [结束] 隧道没连上，原因见上面。')

    // 关键：隧道失败不等于服务该停。服务还在就留着，局域网继续可用。
    if (serverAlive) {
      console.log('')
      console.log('  本机服务还在跑，局域网仍然可用：')
      showLanFallback()
      console.log('')
      console.log('  这个窗口关掉，服务才会停；想重试隧道就重开一次启动器（会自动清掉旧进程）。')
      return
    }

    console.log('  本机服务也已经退出了，没有可用的地址。')
    process.exit(1)
  })
}

main().catch((e) => {
  console.log('  [失败] ' + (e?.message || e))
  shutdown(1)
})
