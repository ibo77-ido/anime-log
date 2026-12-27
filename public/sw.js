/**
 * 只缓存「壳」：index.html、带哈希的构建资源、应用清单和图标。
 * 番库本身在 IndexedDB 里，不归这里管。
 *
 * 导航一律先问网络：这样电脑开着时永远是新的页面；
 * 只有网络不通（电脑关了 / 断网）才回退到上次缓存的那份，
 * 让人至少能打开、能继续记账，等连上了再用设备同步补。
 *
 * 只在安全上下文注册（HTTPS 或 localhost）。局域网 http://192.168.x.x
 * 上浏览器根本不给 service worker，这一点没法绕，注册侧会自己跳过。
 */
const ROOT = new URL(self.registration.scope).pathname
const suffix = ROOT === '/' ? '' : ROOT
// 固定文件名的内容或清单变更时也要升版，不能复用旧壳中同名的资源。
const CACHE = `anime-log-shell-v5${suffix}`
const shellFiles = new Set(['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].map(file => ROOT + file))
const assetPath = /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/
const inShell = path => path.startsWith(ROOT) && assetPath.test(path.slice(ROOT.length))

// 静态服务可能把缺失文件回退为 200 的入口页。安装和运行时补缓存采用同一套检查。
async function checkResource(path, response) {
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  const error = new Error(`离线资源无效：${path}`)
  if (response.status !== 200 || response.redirected) throw error
  if (path.endsWith('.webmanifest')) {
    if (type !== 'application/manifest+json' && type !== 'application/json') throw error
    const manifest = await response.clone().json()
    const scope = self.registration.scope
    if (new URL(manifest.start_url, scope).href !== scope || new URL(manifest.scope, scope).href !== scope) throw error
    return
  }
  if (path.endsWith('.png')) {
    if (type !== 'image/png') throw error
    const blob = await response.clone().blob()
    if (!blob.size) throw error
    if (typeof createImageBitmap === 'function') (await createImageBitmap(blob)).close()
    return
  }
  if (path.endsWith('.css') ? type !== 'text/css' : !/javascript|ecmascript/.test(type)) throw error
  if (!(await response.clone().arrayBuffer()).byteLength) throw error
}

/**
 * 预缓存「入口页 + 它引用的资源」。
 *
 * 只缓存 '/' 是不够的：service worker 是在页面加载完之后才激活的，
 * 首次访问那些 assets 请求根本没经过它。装完就断网，打开只剩一个空壳，
 * 白屏。所以这里主动读一次 index.html，把它引用的哈希资源一起收进来。
 */
async function cacheShell(cache, res) {
  if (!res.ok) throw new Error('入口页没拿到')
  const html = await res.clone().text()
  const entries = [...html.matchAll(/(?:src|href)="([^"?#]*\/assets\/[^"?#]+\.(?:js|css))"/g)]
    .map(m => m[1]).filter(inShell)
  if (!entries.some(url => url.endsWith('.js'))) throw new Error('入口页缺少应用资源')
  // 旧入口可以没有清单；新入口中的分包仍然只允许应用目录下带哈希的脚本和样式。
  const files = /<meta name="anime-log-offline" content="([^"]*)"/.exec(html)?.[1] || ''
  const chunks = files.split(' ').filter(file => assetPath.test(file))
  // 首次加载图标与应用清单时 SW 尚未接管，不能指望以后的 fetch 事件补齐。
  const assets = [...new Set([...entries, ...chunks.map(file => ROOT + file), ...shellFiles])]
  const missing = (await Promise.all(assets.map(async (url) => (await cache.match(url)) ? null : url))).filter(Boolean)
  // 新版资源齐备后才换入口；代理的错误页也不能当做脚本或样式缓存。
  const resources = await Promise.all(missing.map(async (url) => {
    const response = await fetch(url, { cache: 'reload', redirect: 'error' })
    await checkResource(url, response)
    return [url, response]
  }))
  for (const [url, response] of resources) await cache.put(url, response)
  await cache.put(ROOT, res)
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const existed = await caches.has(CACHE)
      try {
        await cacheShell(await caches.open(CACHE), await fetch(ROOT, { cache: 'no-store', redirect: 'error' }))
      } catch (error) {
        // 失败只清理这次新建的缓存，当前已激活的版本仍能离线启动。
        if (!existed) await caches.delete(CACHE)
        throw error
      }
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== CACHE && /^anime-log-shell-v\d+(.*)$/.exec(key)?.[1] === suffix) await caches.delete(key)
      }
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // 接口一律走网络：同步、搜索、封面都要最新
  if (url.pathname.startsWith('/api/')) return

  // 页面导航：network-first，断了才用缓存那份壳
  if (req.mode === 'navigate' && (url.pathname === ROOT || url.pathname === ROOT + 'index.html')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE)
      try {
        const res = await fetch(req)
        await cacheShell(cache, res.clone())
        return res
      } catch {
        return (await cache.match(ROOT)) ?? Response.error()
      }
    })())
    return
  }

  if (url.search || (!inShell(url.pathname) && !shellFiles.has(url.pathname))) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const hit = await cache.match(req)
    if (hit) return hit
    const res = await fetch(req)
    await checkResource(url.pathname, res)
    await cache.put(req, res.clone()).catch(() => {})
    return res
  })())
})
