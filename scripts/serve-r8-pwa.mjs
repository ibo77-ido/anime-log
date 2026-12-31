// 仅提供独立构建的公开静态资源。固定回环端口，重启后沿用同一来源的离线缓存和 IndexedDB。
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { openPwa } from './media-lab/android-check.mjs'

const args = process.argv.slice(2)
assert(!args.length || args.length === 1 && args[0] === '--check', '用法  node scripts/serve-r8-pwa.mjs [--check]')
const app = await openPwa(fileURLToPath(new URL('../logs/media-lab/pwa/', import.meta.url)), 15383)
const origin = 'http://127.0.0.1:15383'
const path = '/anime-log/'
const request = url => fetch(origin + url, { redirect: 'error' })
try {
  const index = await request(path)
  assert.equal(index.status, 200)
  const html = await index.text()
  assert(!/rel="(?:dns-prefetch|preconnect)"/i.test(html), '旧构建仍预连接外站，请重新构建独立 PWA')
  assert((await (await request(app.entry)).text()).includes('anime-log:r8:confirm-novel'), '找不到 R8 本机入口')
  if (args.length) {
    const assets = html.match(/name="anime-log-offline" content="([^"]+)"/)?.[1].split(' ')
    assert(assets?.length && assets.includes(app.entry.slice(path.length)))
    for (const file of [...assets, 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'sw.js']) {
      const response = await request(path + file)
      assert.equal(response.status, 200, file)
      assert((await response.arrayBuffer()).byteLength > 0, file)
    }
    for (const url of ['/', '/api', '/anime-log/package.json']) assert.equal((await request(url)).status, 404)
    console.log(JSON.stringify({ origin, entry: app.entry, assets: assets.length, staticOnly: true, ok: true }))
    app.close()
  } else {
    console.log('请在独立测试浏览器资料中打开 ' + origin + path + ' ，按 Ctrl+C 停止本机预览。')
    process.once('SIGINT', app.close)
    process.once('SIGTERM', app.close)
  }
} catch (error) {
  app.close()
  throw error
}
