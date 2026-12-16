/**
 * 显示 Cloudflare 隧道地址，并生成手机扫码用的二维码。
 *
 * 这里【不启动 cloudflared】—— 一个隧道只能有一个主人。
 * 隧道由服务端的 peer-tunnel 统一管理：它每 30 秒重试一次、永不放弃，
 * 拿到地址就写进 logs/tunnel-url.txt，顺便把 publicUrl 提供给房间邀请。
 *
 * 为什么这么分工（别再改回去）：
 *   以前这里也起一条 cloudflared，于是两个创建者同时抢 Cloudflare 的
 *   免费快速隧道配额，换来的是 429 Too Many Requests —— 谁都拿不到地址，
 *   还会互相覆盖 logs/tunnel-url.txt。更糟的是：这里 4 次失败就放弃了，
 *   而 peer-tunnel 还在后台重试；等它后来真的连上，二维码早就不出了，
 *   用户只看到「失败」，其实隧道已经通了。
 *
 * 也别加「检测不到 cloudflared 就自己兜底起一条」这种逻辑：
 * peer-tunnel 被 429 打回时 cloudflared 存活不到 1 秒，采样根本抓不到，
 * 会误判成「没人管」而再起一条 —— 兜底反而制造了双隧道。试过了，不行。
 *
 * 所以分工是：
 *   peer-tunnel 负责「把隧道建起来」（重试、保活、写文件）
 *   这个脚本负责「把地址和二维码端到人眼前」（只读，不抢）
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import QRCode from 'qrcode'

const APP = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const PORT = 5273
// 由 launch-all.mjs 拉起时带 --managed：父进程（启动器）没了就自己退出，
// 不留孤儿进程占着窗口/轮询。单独运行时不启用，行为与以前一致。
const MANAGED = process.argv.includes('--managed')
const URL_FILE = path.join(APP, 'logs', 'tunnel-url.txt')
const QR = path.join(APP, 'logs', 'tunnel-qr.png')
const QUICK = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/

const POLL_MS = 2000
const WARN_AFTER_MS = 3 * 60_000     // 这么久还没通，先把局域网地址给出来
const SERVER_DEAD_MS = 30_000        // 服务都没了就别干等

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
  console.log('')
  console.log('  手机连同一个 Wi-Fi，打开上面的地址即可。')
}

function readUrl() {
  try {
    const v = fs.readFileSync(URL_FILE, 'utf8').trim()
    return QUICK.test(v) ? v : ''
  } catch { return '' }
}

/** 隧道地址是不是真的通：打到 /api/health 看 200 */
function probeUrl(url) {
  return new Promise((resolve) => {
    let req
    try {
      const u = new URL(url + '/api/health')
      const mod = u.protocol === 'https:' ? https : http
      req = mod.get(u, { timeout: 6000 }, (res) => { res.resume(); resolve(res.statusCode === 200) })
    } catch { resolve(false); return }
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

/** 本机服务还活着吗 */
function probeServer() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/', timeout: 1500 }, (res) => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

async function publish(url) {
  try { await QRCode.toFile(QR, url, { width: 512, margin: 3 }) } catch { /* 画不出二维码不影响隧道本身 */ }
  console.log('')
  console.log('  ========================================================')
  console.log('  TUNNEL URL : ' + url)
  console.log('  QR CODE    : ' + QR)
  console.log('  ========================================================')
  console.log('')
  console.log('  手机扫码，或者手动输入上面的地址。')
  console.log('  隧道断了会自动重连；地址变了这里会重新出二维码。')
  console.log('')
  try {
    spawn('cmd', ['/c', 'start', '', QR], { detached: true, stdio: 'ignore' }).unref()
  } catch { /* 打不开图片也没关系，路径已经打印 */ }
}

async function main() {
  console.log('')
  console.log('  等 Cloudflare 隧道就绪……')
  console.log('  （隧道由服务端统一建立，这里只负责显示地址、出二维码）')

  const startedAt = Date.now()
  let published = ''
  let warned = false
  let serverDeadAt = 0

  for (;;) {
    if (MANAGED) {
      try { process.kill(process.ppid, 0) } catch { process.exit(0) }
    }

    const url = readUrl()
    if (url && (await probeUrl(url))) {
      if (url !== published) { await publish(url); published = url }
      warned = false
    } else if (published) {
      console.log('')
      console.log('  [断开] 这个地址失效了，等服务端重建……')
      published = ''
    }

    if (!warned && !published && Date.now() - startedAt > WARN_AFTER_MS) {
      warned = true
      console.log('')
      console.log('  隧道一直没建起来。两种可能：')
      console.log('    1) Cloudflare 在限流（429），等一会儿会自己好 —— 这个窗口别关；')
      console.log('    2) 服务不是用「1-启动服务.cmd」或「3-一键启动.cmd」起的（少了 --resident），')
      console.log('       那种情况下没人管隧道，请改用这两个脚本启动。')
      console.log('')
      console.log('  这段时间先用局域网：')
      showLanFallback()
      console.log('')
      console.log('  隧道一通，二维码会自动出来。')
    }

    // 服务都没了，再等下去没意义
    if (await probeServer()) serverDeadAt = 0
    else if (!serverDeadAt) serverDeadAt = Date.now()
    else if (Date.now() - serverDeadAt > SERVER_DEAD_MS) {
      console.log('')
      console.log('  [结束] 本机服务已经不在了，停止等待。')
      process.exit(1)
    }

    await sleep(POLL_MS)
  }
}

main().catch((e) => {
  console.log('  [失败] ' + (e?.message || e))
  showLanFallback()
  process.exit(1)
})
