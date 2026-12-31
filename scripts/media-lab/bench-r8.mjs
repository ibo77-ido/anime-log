// 两边用同一份合成输入。实际关闭 Chromium 后再开，复用本次空白资料，仅访问回环。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { preview } from 'vite'

const count = Number(process.argv[2] ?? 1000)
assert([1000, 50000].includes(count))
const baseline = process.argv.includes('--baseline')
const pwa = process.argv.includes('--pwa')
const base = pwa ? '/anime-log/' : '/'
const dir = pwa ? 'logs/media-lab/pwa' : 'dist'
const index = await readFile(dir + '/index.html', 'utf8')
const entry = /src="\/(?:anime-log\/)?(assets\/index-[\w-]+\.js)"/.exec(index)[1]
const main = await readFile(join(dir, entry))
const manifest = index.match(/name="anime-log-offline" content="([^"]+)"/)[1].split(' ')
let bytes = 0, gzip = 0
for (const file of manifest) {
  assert(/^assets\/[\w.-]+$/.test(file))
  const chunk = await readFile(join(dir, file))
  bytes += chunk.length
  gzip += gzipSync(chunk).length
}
const build = { dir, entry, indexHash: createHash('sha256').update(index).digest('hex'), entryBytes: main.length,
  entryGzip: gzipSync(main).length, listedFiles: manifest.length, listedBytes: bytes, listedGzip: gzip }
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const output = 'logs/r8-research/bench'
await mkdir(output, { recursive: true })
const root = await realpath(output)
const profile = await mkdtemp(join(root, 'measure-'))
const server = await preview({ configFile: false, envFile: false, base, build: { outDir: dir },
  preview: { host: '127.0.0.1', port: 0, open: false } })
const origin = 'http://127.0.0.1:' + server.httpServer.address().port
let context, page
const label = (pwa ? 'pwa-' : 'root-') + count
const errors = []
const button = (root, name) => root.getByRole('button', { name, exact: true })
const shot = name => page.screenshot({ path: join(root, label + '-' + name + '.png') })
const duration = start => Math.round(performance.now() - start)
async function launch() {
  const start = performance.now()
  context = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM_PATH || undefined, serviceWorkers: 'block',
    viewport: pwa ? { width: 360, height: 640 } : { width: 1366, height: 768 }, args: ['--disable-background-networking'] })
  context.setDefaultTimeout(12000)
  context.on('weberror', event => errors.push(event.error().message))
  await context.routeWebSocket('**/*', ws => { errors.push('WebSocket'); return ws.close() })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.includes('/search')) { errors.push('意外联网或检索'); return route.abort() }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, items: [] } })
    return route.continue()
  })
  page = context.pages()[0]
  // 仅观察目录读事务完成。空结果对照等待事务和两帧绘制，不用固定延时模拟命中。
  await page.addInitScript(() => {
    const create = IDBDatabase.prototype.transaction
    window.catalogReads = 0
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = create.apply(this, args)
      if (this.name === 'anime-log-media-catalog' && tx.mode === 'readonly' && tx.objectStoreNames.contains('entries')) {
        tx.addEventListener('complete', () => { window.catalogReads++ })
      }
      return tx
    }
  })
  const goto = performance.now()
  await page.goto(origin + base)
  await button(page, '设置').waitFor()
  const ready = duration(goto)
  return { browserToReadyMs: duration(start), gotoReadyMs: ready,
    initialScripts: await page.evaluate(() => performance.getEntriesByType('resource').filter(r => r.name.endsWith('.js')).map(r => new URL(r.name).pathname.split('/').at(-1))) }
}
async function storage() { return page.evaluate(async () => (await navigator.storage.estimate()).usageDetails?.indexedDB ?? null) }
async function seed() {
  await button(page, '设置').click()
  await page.getByRole('tab', { name: '数据', exact: true }).click()
  const trial = page.getByLabel('试用影视书架', { exact: true })
  if (await trial.count()) await trial.check()
  await page.getByText(/本机离线目录 ·/).click()
  const input = page.getByLabel('导入本机离线目录')
  const before = await storage()
  const lines = ['番账离线目录 v1']
  for (let i = 1; i <= count; i++) lines.push(JSON.stringify({ kind: 'novel', sourceId: String(i),
    title: i === count ? '远处的铃兰谷和长夜' : '合成书目' + i, originalTitle: 'Generated title ' + i, year: '2025', author: '林帆', region: '', aliases: ['别名检索' + i] }))
  const buffer = Buffer.from([...lines, '总计 ' + count, ''].join('\n'))
  const hash = createHash('sha256').update(buffer).digest('hex')
  const start = performance.now()
  await input.setInputFiles({ name: 'fiction.ndjson', mimeType: 'application/x-ndjson', buffer })
  await page.getByText(/目录已更新/).waitFor({ timeout: 180000 })
  const ms = duration(start)
  await page.getByText('本机离线目录 · ' + count + ' 条', { exact: true }).waitFor()
  const after = await storage()
  return { count, hash, bytes: buffer.length, inputToLoadedMs: ms, indexedDBBefore: before, indexedDBAfter: after,
    delta: before == null || after == null ? null : after - before }
}
async function search(value, expectHit, explicit) {
  const input = page.getByRole('searchbox', { name: '查找作品' })
  const rows = page.locator('.dc-card')
  const hit = page.locator('[data-media-ref="bgm:subject:' + count + '"]')
  const mark = await page.evaluate(() => window.catalogReads)
  const start = performance.now()
  await input.fill(value)
  if (expectHit) await hit.waitFor()
  else {
    await page.waitForFunction(mark => window.catalogReads > mark, mark)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await rows.count(), 0)
  }
  const indexedMs = duration(start)
  if (baseline || !explicit) return { value, indexedMs, defaultHits: await rows.count() }
  const action = button(page, '在标题中查找')
  await action.waitFor()
  const scan = performance.now()
  await action.click()
  if (explicit === 'middle') await hit.waitFor()
  else await page.getByText(/已查本机标题.*未找到匹配/).waitFor()
  const explicitMs = duration(scan), inclDebounceMs = duration(start)
  const actual = await rows.count()
  assert.equal(actual, explicit === 'middle' ? 1 : 0)
  await shot(explicit)
  if (actual) {
    await button(hit, '核对并收藏').click()
    const sheet = page.locator('.dc-review')
    assert.equal(await sheet.getByLabel('作品标题', { exact: true }).inputValue(), '远处的铃兰谷和长夜')
    await button(sheet, '取消').click()
  }
  return { value, indexedMs, defaultHits: 0, explicitMs, inclDebounceMs, actual }
}
async function cancel() {
  await page.getByRole('searchbox', { name: '查找作品' }).fill('无结果取消')
  await button(page, '在标题中查找').click()
  // 在首个可用绘制帧点击，测量浏览器事件到状态刷新，避免 1000 条查找先结束。
  const time = await page.evaluate(async () => {
    const button = [...document.querySelectorAll('.dc button')].find(b => b.textContent === '取消查找')
    if (!button) return null
    const start = performance.now()
    button.click()
    await new Promise(requestAnimationFrame)
    if (!document.querySelector('.dc').textContent.includes('已取消查找')) throw Error('未取消')
    return Math.ceil(performance.now() - start)
  })
  if (count === 50000) assert.notEqual(time, null)
  return time
}
async function interrupt() {
  const input = page.getByRole('searchbox', { name: '查找作品' })
  const nav = page.getByRole('navigation', { name: '主导航' })
  const cases = []
  for (const mode of ['replace', 'clear', 'leave']) {
    await input.fill('铃兰谷')
    await button(page, '在标题中查找').click()
    await page.getByText(/正在查找小说标题 · [1-9]/).waitFor()
    const start = performance.now()
    if (mode === 'replace') await input.fill('无关山川')
    if (mode === 'clear') await button(page, '清空查找').click()
    if (mode === 'leave') await button(nav, '作品库').click()
    await button(page, '取消查找').waitFor({ state: 'hidden' })
    const elapsed = duration(start)
    const reads = () => page.evaluate(() => window.catalogReads)
    await page.waitForTimeout(300)
    const stopped = await reads()
    await page.waitForTimeout(220)
    assert.equal(await reads(), stopped, '离开或输入后仍在读取旧目录')
    if (mode === 'leave') {
      await button(nav, '发现').click()
      await input.waitFor()
    }
    if (mode !== 'clear') await button(page, '在标题中查找').waitFor()
    assert.equal(await input.inputValue(), mode === 'replace' ? '无关山川' : mode === 'clear' ? '' : '铃兰谷')
    assert.equal(await page.locator('.dc-card').count(), 0)
    assert.equal(await page.getByText(/已查本机标题/).count(), 0)
    cases.push({ mode, elapsed })
  }
  return cases
}
try {
  const empty = await launch()
  const sample = await seed()
  await context.close()
  const cold = await launch()
  await button(page.getByRole('navigation', { name: '主导航' }), '发现').click()
  await button(page.getByRole('group', { name: '作品分类' }), '小说').click()
  await page.getByRole('searchbox', { name: '查找作品' }).waitFor()
  // 网络切断后继续使用本机已载入的目录，不计为 SW 首次离线启动。
  await context.setOffline(true)
  const prefix = await search('远处的', true)
  const alias = await search('别名检索' + count, true)
  const middle = await search('铃兰谷', false, 'middle')
  const none = await search('无关山川', false, 'none')
  const cancelMs = baseline ? null : await cancel()
  const interrupted = !baseline && count === 50000 ? await interrupt() : []
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ synthetic: true, baseline, build, browser: context.browser()?.version(), empty, sample, cold, prefix, alias, middle, none, cancelMs, interrupted, errors }))
} catch (error) {
  if (page && !page.isClosed()) { await shot('error'); console.log((await page.locator('body').innerText()).slice(-320), errors) }
  throw error
} finally {
  await context?.close()
  await server.close()
  if (dirname(await realpath(profile)) === root) await rm(profile, { recursive: true, force: true })
}
