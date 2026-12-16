import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const QUICK = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i

function httpsOrigin(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) return url.origin
  } catch { /* not a configured HTTPS origin */ }
  return ''
}

export function createPeerTunnel({ fetchPublic = fetch, spawnTunnel = spawn, env = process.env } = {}) {
  const id = randomBytes(16).toString('hex')
  const fixed = httpsOrigin(env.ANIME_LOG_PUBLIC_URL)
  let publicUrl = ''
  let candidate = ''
  let temporary = false
  let child = null
  let stopped = false
  let started = false
  let checking = false
  let timer

  // 重试间隔：30 秒起步，每次失败翻倍，10 分钟封顶；连上之后立刻退回 30 秒。
  // 为什么要退避：Cloudflare 的 1015 限流要的是一段「安静期」才肯解除。
  // 固定 30 秒一直打，可能永远等不到它放行——越急越连不上。
  const BASE_DELAY = 30_000
  const MAX_DELAY = 10 * 60_000
  let failures = 0

  function nextDelay() {
    // failures=1（刚失败一次）→ 30 秒；2 → 60 秒；3 → 120 秒…… 封顶 10 分钟
    return Math.min(BASE_DELAY * 2 ** Math.min(Math.max(failures - 1, 0), 8), MAX_DELAY)
  }

  function schedule(port) {
    if (stopped) return
    timer = setTimeout(async () => {
      await refresh(port)
      failures = publicUrl ? 0 : failures + 1
      schedule(port)
    }, nextDelay())
    timer.unref?.()
  }

  async function reachable(url) {
    if (!url) return false
    try {
      const response = await fetchPublic(`${url}/api/peer/probe`, { signal: AbortSignal.timeout(3500), redirect: 'error', cache: 'no-store' })
      return response.ok && (await response.json()).id === id
    } catch { return false }
  }

  async function launch(port, fixedMode) {
    const args = fixedMode ? ['tunnel', '--no-autoupdate', 'run']
      : ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`]
    await mkdir('logs', { recursive: true })
    if (stopped) return
    const p = spawnTunnel('cloudflared', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env })
    child = p
    let tail = ''
    p.stderr?.on('data', (chunk) => {
      tail = (tail + chunk.toString()).slice(-4096)
      if (!fixedMode && !candidate) candidate = tail.match(/\|\s+(https:\/\/[a-z0-9-]+\.trycloudflare\.com)\s+\|/i)?.[1] || ''
    })
    p.once('error', (err) => console.warn('[anime-log] Cloudflare 无法启动：', err.code || err.message))
    p.once('close', () => {
      if (child !== p) return
      child = null
      candidate = ''
      publicUrl = ''
      if (stopped) return
      /*
       * 把 cloudflared 的原因说出来。以前一律写「隧道已退出」，
       * 用户完全看不出是限流还是没装——限流（429/1015）只要等几分钟，
       * 和「程序坏了」是两种完全不同的处置。
       */
      if (/429|1015|Too Many Requests/i.test(tail)) {
        console.warn('[anime-log] Cloudflare 限流（429/1015）：短时间内建隧道次数太多。等 5-10 分钟会自动重试，局域网不受影响')
      } else if (/ENOENT|not found|cannot find/i.test(tail)) {
        console.warn('[anime-log] 找不到 cloudflared，公网入口不可用；局域网不受影响')
      } else {
        const last = tail.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(-1)[0]
        console.warn('[anime-log] Cloudflare 隧道已退出，稍后重试；局域网不受影响' + (last ? `（${last.slice(0, 160)}）` : ''))
      }
    })
  }

  async function refresh(port) {
    if (checking || stopped) return
    checking = true
    try {
      if (publicUrl && await reachable(publicUrl)) return
      const wasReady = Boolean(publicUrl)
      publicUrl = ''
      if (fixed) candidate = fixed
      else if (!child && !candidate) {
        const previous = (await readFile('logs/tunnel-url.txt', 'utf8').catch(() => '')).trim()
        if (QUICK.test(previous) && await reachable(previous)) candidate = previous
      }
      if (!child && !(await reachable(candidate))) {
        candidate = fixed
        if (!fixed || env.TUNNEL_TOKEN || env.TUNNEL_TOKEN_FILE) await launch(port, Boolean(fixed))
      }
      for (let i = 0; i < 40 && !stopped; i += 1) {
        if (candidate && await reachable(candidate)) {
          if (stopped) return
          publicUrl = candidate
          temporary = QUICK.test(candidate)
          if (temporary) await writeFile('logs/tunnel-url.txt', candidate + '\n', 'utf8')
          console.log(`[anime-log] Cloudflare ${temporary ? '临时' : '固定'}公网同步入口已就绪`)
          return
        }
        if (!child) return
        await sleep(750, undefined, { ref: false })
      }
      if (wasReady || child) console.warn('[anime-log] Cloudflare 暂不可达，保留局域网同步')
      if (child && !candidate) child.kill()
    } catch (err) {
      console.warn('[anime-log] Cloudflare 公网入口未就绪：', err.code || err.message)
    } finally { checking = false }
  }

  return {
    id,
    get url() { return publicUrl },
    get temporary() { return temporary },
    get started() { return started },
    isPublicHost(host) {
      return QUICK.test(`https://${host}`) || (fixed !== '' && `https://${host}` === fixed)
    },
    start(port) {
      if (timer || env.ANIME_LOG_PUBLIC_SYNC === '0') return
      if (env.ANIME_LOG_PUBLIC_URL && !fixed) {
        console.warn('[anime-log] 固定公网入口必须是 HTTPS 根地址；继续使用局域网')
        return
      }
      started = true
      // 先占位（timer 真值），防止重复 start 起两个重试循环
      timer = -1
      void (async () => {
        await refresh(port)
        failures = publicUrl ? 0 : failures + 1
        schedule(port)
      })()
    },
    stop() {
      stopped = true
      started = false
      clearTimeout(timer)
      child?.kill()
    },
  }
}
