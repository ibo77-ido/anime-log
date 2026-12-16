/**
 * 只缓存「壳」：index.html、带哈希的构建资源、图标。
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
const CACHE = `anime-log-shell-v4${ROOT === '/' ? '' : ROOT}`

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
  const assets = [...new Set([...html.matchAll(/(?:src|href)="([^"?#]*\/assets\/[^"?#]+\.(?:js|css))"/g)].map((m) => m[1]))]
  if (!assets.some((url) => url.endsWith('.js'))) throw new Error('入口页缺少应用资源')
  const missing = (await Promise.all(assets.map(async (url) => (await cache.match(url)) ? null : url))).filter(Boolean)
  // 新版资源齐备后才换入口；代理的错误页也不能当做脚本或样式缓存。
  const resources = await Promise.all(missing.map(async (url) => {
    const response = await fetch(url, { cache: 'reload' })
    const type = response.headers.get('Content-Type') || ''
    if (!response.ok || !(url.endsWith('.css') ? /^text\/css\b/i.test(type) : /javascript|ecmascript/i.test(type))) {
      throw new Error('应用资源没拿到')
    }
    return [url, response]
  }))
  await Promise.all(resources.map(([url, response]) => cache.put(url, response)))
  await cache.put(ROOT, res)
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await cacheShell(await caches.open(CACHE), await fetch(ROOT, { cache: 'no-store' }))
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && (ROOT === '/' ? /^anime-log-shell-v\d+$/.test(k) : k.startsWith('anime-log-shell-') && k.endsWith(ROOT))).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

const isAsset = (url) => /\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(url.pathname)
const shellFiles = new Set(['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].map(file => ROOT + file))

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

  if (!isAsset(url) && !shellFiles.has(url.pathname)) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const hit = await cache.match(req)
    if (hit) return hit
    const res = await fetch(req)
    if (res.ok && (!isAsset(url) || !/^text\/html\b/i.test(res.headers.get('Content-Type') || ''))) {
      await cache.put(req, res.clone()).catch(() => {})
    }
    return res
  })())
})
