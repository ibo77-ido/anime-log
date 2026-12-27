/** 服务端负责创建、校验、重连隧道。这里只展示当前实例已确认的公网入口，不读上一次的地址文件。 */
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import QRCode from 'qrcode'

const APP = path.resolve(import.meta.dirname, '..')
const PORT = 5273
// 由 launch-all.mjs 拉起时带 --managed：父进程（启动器）没了就自己退出，
// 不留孤儿进程占着窗口/轮询。单独运行时不启用，行为与以前一致。
const MANAGED = process.argv.includes('--managed')
const QR = path.join(APP, 'logs', 'tunnel-qr.png')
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

export async function readStatus(fetchLocal = fetch) {
  try {
    const response = await fetchLocal(`http://127.0.0.1:${PORT}/api/peer/tunnel`, {
      redirect: 'error', signal: AbortSignal.timeout(1500),
    })
    if (!response.ok) return null
    const status = await response.json()
    if (status.ok !== true) return null
    if (status.wanted !== true || status.ready !== true || !status.url) return ''
    const url = new URL(status.url)
    return url.protocol === 'https:' && url.origin === status.url ? url.origin : ''
  } catch { return null }
}

async function publish(url) {
  console.log(`\n  公网网页：${url}`)
  console.log('  这是网页入口，不是配对邀请。配对请用「设备同步」里新生成的二维码。')
  try {
    await mkdir(path.dirname(QR), { recursive: true })
    await QRCode.toFile(QR, url, { width: 512, margin: 3 })
    console.log(`  网页二维码：${QR}`)
    const viewer = spawn('explorer.exe', [QR], { detached: true, stdio: 'ignore' })
    viewer.on('error', () => console.log('  请手动打开上方图片。'))
    viewer.unref()
  } catch { console.log('  未生成新二维码，请使用上方网址，不要使用旧图片。') }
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

    const url = await readStatus()
    if (url) {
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
      console.log('  公网暂不可用，请查看上方服务提示。遇到限流请等待自动重试。')
      console.log('  如未启用公网，请先关闭原服务，再从桌面启动菜单选 4。')
      console.log('  这段时间先用局域网：')
      showLanFallback()
      console.log('')
      console.log('  隧道一通，二维码会自动出来。')
    }

    // 服务都没了，再等下去没意义
    if (url !== null) serverDeadAt = 0
    else if (!serverDeadAt) serverDeadAt = Date.now()
    else if (Date.now() - serverDeadAt > SERVER_DEAD_MS) {
      console.log('')
      console.log('  [结束] 本机服务已经不在了，停止等待。')
      process.exit(1)
    }

    await sleep(POLL_MS)
  }
}

if (import.meta.main) main().catch((e) => {
  console.log('  [失败] ' + (e?.message || e))
  showLanFallback()
  process.exit(1)
})
