import fs from 'node:fs'
import QRCode from 'qrcode'

/**
 * cloudflared 的快速隧道地址是随机的，只出现在它自己的输出里。
 *
 * 这个脚本在后面盯着日志，抓到地址就打印出来并画一张二维码 ——
 * 手机上手输 https://<随机子域>.trycloudflare.com
 * 这种字符串是不现实的。
 *
 * 日志被清空过一次，所以抓到的第一条就是本次隧道的地址。
 */
const LOG = 'logs/tunnel.log'
const OUT = 'logs/tunnel-url.txt'
const QR = 'logs/tunnel-qr.png'
const PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let last = null
for (let i = 0; i < 120; i += 1) {
  await sleep(500)
  let text = ''
  try {
    text = fs.readFileSync(LOG, 'utf8')
  } catch {
    continue // 日志还没建出来，继续等
  }
  const hit = text.match(PATTERN)
  if (!hit) continue
  const url = hit[0]
  if (url === last) continue
  last = url

  fs.writeFileSync(OUT, url + '\n', 'utf8')
  try {
    await QRCode.toFile(QR, url, { width: 512, margin: 3 })
  } catch {
    // 二维码画不出来不影响隧道本身，地址已经打印了
  }

  console.log('')
  console.log('  ========================================================')
  console.log('  TUNNEL URL : ' + url)
  console.log('  QR CODE    : ' + QR + '   - open it, then scan')
  console.log('  ========================================================')
  console.log('')
  break
}

if (!last) console.log('  (no tunnel url yet - check logs\\tunnel.log)')
