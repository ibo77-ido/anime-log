/**
 * R7 D1：npm run build:media-pwa 后在根目录执行 node scripts/media-lab/check-pwa-cold.mjs。
 * 三个 Chromium 进程只共用本次创建的临时资料。首次仅安装和写入虚构库；两次启动前服务均已关闭。
 * 不预热书架、助手或懒加载页面，不拦截伪造离线响应。这不是 Android 真机或设备同步证据。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { get } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { blankPosition, checkedRecord, checkedShelf } from '../../shared/media-shelf.mjs'
import { checkedJournal, journalKeys } from '../../shared/journal.mjs'
import { openPwa } from './android-check.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const tables = ['works', 'seasons', 'logs', 'mediaShelf', ...journalKeys]
const oldId = 'media_pwa_first', newId = 'media_pwa_second'
const anime = '星桥动画样本', novel = '星桥译本样书', added = '冷启动样书'
const evidence = '已按测试片尾核对原作与译本'
const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
const button = (loc, name) => loc.getByRole('button', { name, exact: true })
const click = (loc, name) => button(loc, name).click()
const categories = page => page.getByRole('group', { name: '作品分类', exact: true })
const tools = page => page.getByRole('navigation', { name: '入口', exact: true })
const card = (page, id) => page.locator(`[data-group="record:${id}"] .cl-summary`)
const errors = new Set()

function initialData() {
  const at = Date.now() - 60_000
  const book = { title: novel, author: '测试作者', sourceRef: 'bgm:subject:910003' }
  function row(id, kind, title, position, extra = {}) {
    return checkedRecord({ id, kind, title, year: '2022', region: '', author: '', edition: '', sourceRef: '',
      position: { ...blankPosition(kind), ...position }, progressAt: at, updatedAt: at,
      links: [], linksAt: 0, deletedAt: 0, restoredAt: 0, ...extra })
  }
  const mediaShelf = [
    row(oldId, 'novel', novel, { volume: '卷一', number: 6, chapter: '渡口', page: 17 }, { ...book, edition: '旧译本' }),
    row(newId, 'novel', novel, { volume: '上册', number: 2, page: 8 }, { ...book, edition: '新译本' }),
    row('media_pwa_movie', 'movie', '测试短片', { seconds: 121 }),
    row('media_pwa_series', 'series', '测试连续剧', { number: 3, seconds: 72 }),
    row('media_pwa_doc', 'documentary', '测试纪录片', { number: 5, done: true }),
    row('media_pwa_show', 'variety', '测试综艺', { number: 4, date: '2024-06-07', part: '下篇' }),
    row('media_pwa_manga', 'manga', '测试旧漫画', { number: 9, page: 21 }),
  ]
  const journal = checkedJournal({
    // 最后一条模拟仅有旧位置、没有事件的收藏，启动不能为它补造足迹。
    recordEvents: mediaShelf.filter(r => r.kind !== 'manga').map(r => ({ id: `event_${r.id}`, recordId: r.id,
      before: blankPosition(r.kind), after: r.position, occurredAt: at - 1000, recordedAt: at, updatedAt: at })),
    recordStates: [
      { id: oldId, intent: 'doing', release: 'ongoing', updatedAt: at },
      { id: newId, intent: 'hold', release: 'finished', updatedAt: at },
    ],
    relations: [
      { id: 'edge_pwa_adapt', from: 'season:s_pwa', to: `record:${oldId}`, kind: 'adaptation',
        source: 'user', status: 'confirmed', evidence, updatedAt: at },
      { id: 'edge_pwa_deleted', from: `record:${oldId}`, to: `record:${newId}`, kind: 'edition',
        source: 'user', status: 'confirmed', evidence: '已撤回的个人依据', deletedAt: at, updatedAt: at },
    ],
    personalPlans: [
      { id: 'plan_pwa_old', target: `record:${oldId}`, day: today, updatedAt: at },
      { id: 'plan_pwa_removed', target: `record:${newId}`, day: today, updatedAt: at, deletedAt: at },
    ],
  })
  return {
    works: [{ id: 'w_pwa', title: anime, type: 'tv', titleOriginal: null, aliases: [], yearSeason: '2023', origin: 'jp',
      coverSeed: anime, coverUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
      pinned: false, deletedAt: null, createdAt: at, updatedAt: at }],
    seasons: [{ id: 's_pwa', workId: 'w_pwa', label: '第 1 季', order: 1, kind: 'main', status: 'watching',
      watchedEps: 4, totalEps: 12, airedEps: 9, startedAt: at, lastWatchedAt: at, syncedAt: at, updatedAt: at }],
    logs: [{ id: 'log_pwa', seasonId: 's_pwa', fromEp: 0, toEp: 4, source: 'backfill', at, watchedAt: at, updatedAt: at }],
    mediaShelf, ...journal,
  }
}

// 用原生 IndexedDB 单事务读取，不以产品投影、备份导出或单纯行数作为对账基准。
async function database(page, seed) {
  return page.evaluate(async ({ tables, seed }) => {
    const req = indexedDB.open('anime-log')
    const db = await new Promise((resolve, reject) => {
      req.onupgradeneeded = () => req.transaction.abort()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      const rows = {}
      const tx = db.transaction(tables, seed ? 'readwrite' : 'readonly')
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
        for (const table of tables) {
          const store = tx.objectStore(table)
          if (seed) for (const row of seed[table]) store.add(row)
          const all = store.getAll()
          all.onsuccess = () => { rows[table] = all.result }
        }
      })
      return { version: db.version, rows }
    } finally { db.close() }
  }, { tables, seed })
}
function reconcile(stage, actual, expected) {
  assert.equal(actual.version, 90, `${stage}：不是预期的 Dexie v9`)
  const counts = []
  for (const table of tables) {
    const rows = actual.rows[table]
    assert.deepEqual(rows.map(r => r.id), expected[table].map(r => r.id).sort(), `${stage}：${table} 主键缺失、重复或多出`)
    const byId = new Map(expected[table].map(r => [r.id, r]))
    for (const row of rows) assert.deepEqual(row, byId.get(row.id), `${stage}：${table}/${row.id} 内容变化`)
    counts.push(`${table}=${rows.length}`)
  }
  console.log(`通过：${stage}，IDB v${actual.version} 全字段逐项相符；${counts.join(' ')}`)
}

function withAddition(seed, actual, since) {
  const matches = actual.rows.mediaShelf.filter(r => r.title === added)
  assert.equal(matches.length, 1, '第 7 章只能新增一个版本')
  const { id, updatedAt: at } = matches[0]
  assert.ok(at >= since && at <= Date.now(), '新增版本写入时间异常')
  const position = { ...blankPosition('novel'), number: 7 }
  const events = actual.rows.recordEvents.filter(e => e.recordId === id)
  assert.equal(events.length, 1, '首条进度必须且仅能生成一条事件')
  // 只从回读结果取动态主键和写入时间；其余字段按动作推导，不能把实际库直接当预期。
  const record = { id, title: added, kind: 'novel', edition: '', region: '', author: '', year: '', sourceRef: '',
    position, progressAt: at, updatedAt: at, linksAt: at, links: [], deletedAt: 0, restoredAt: 0 }
  const event = { id: events[0].id, recordId: id, before: blankPosition('novel'), after: position, occurredAt: at, updatedAt: at }
  const expected = { ...seed, mediaShelf: [...seed.mediaShelf, record], recordEvents: [...seed.recordEvents, event] }
  checkedShelf(expected.mediaShelf)
  checkedJournal(Object.fromEntries(journalKeys.map(k => [k, expected[k]])))
  return expected
}

async function category(page, name) {
  const group = categories(page)
  await click(group, name)
  await group.locator('[aria-pressed=true]').filter({ hasText: name }).waitFor()
}
async function trial(page, enabled) {
  await click(tools(page), '设置')
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('tab', { name: '数据', exact: true }).click()
  const box = settings.getByLabel('试用影视书架', { exact: true })
  assert.equal(await box.isChecked(), !enabled)
  await box.setChecked(enabled)
  await click(settings, '关闭设置')
  await settings.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => localStorage.getItem('anime-log:media:lab:1')), enabled ? '1' : '0')
  await categories(page).waitFor({ state: enabled ? 'visible' : 'detached' })
  if (enabled) assert.deepEqual(await categories(page).locator('button').allTextContents(), ['全部', '动画', '影视', '小说', '漫画'])
}
async function toggleTrial(page, expected) {
  await category(page, '小说')
  await card(page, oldId).waitFor()
  await trial(page, false)
  await page.locator('.row[data-pick-row="s_pwa"] .title').filter({ hasText: anime }).waitFor()
  assert.equal(await page.locator('.cl-library, .ms-dialog').count(), 0)
  assert.ok(!(await page.locator('body').innerText()).includes(novel), '关闭试用后仍显示书架内容')
  reconcile('关闭试用', await database(page), expected)
  await trial(page, true)
  await category(page, '小说')
  await card(page, oldId).filter({ hasText: '旧译本' }).filter({ hasText: '第6章' }).waitFor()
  await card(page, newId).filter({ hasText: '新译本' }).filter({ hasText: '第2章' }).waitFor()
  reconcile('重开试用', await database(page), expected)
}
async function addOfflineBook(page, initial) {
  const since = Date.now()
  await click(page.locator('.cl-toolbar'), '手动添加')
  const shelf = page.getByRole('dialog', { name: '影视书架' })
  assert.equal(await shelf.locator('.ms-title .ms-spine').getAttribute('data-kind'), 'novel')
  assert.equal(await button(shelf, '手动添加').count(), 0)
  await shelf.getByLabel('作品名', { exact: true }).fill(added)
  await shelf.getByLabel('当前章数', { exact: true }).fill('7')
  await click(shelf, '确认收藏')
  await button(shelf, '保存进度').waitFor()
  await click(shelf, '关闭影视书架')
  const actual = await database(page)
  const expected = withAddition(initial, actual, since)
  reconcile('首次断网新增第 7 章和唯一事件', actual, expected)
  await card(page, expected.mediaShelf.at(-1).id).filter({ hasText: added }).filter({ hasText: '第7章' }).waitFor()
  return expected
}
async function assistant(page) {
  await category(page, '动画')
  await click(tools(page), 'AI 助手')
  const helper = page.getByRole('dialog', { name: '番账 AI 助手' })
  await click(helper, '任务'); await helper.locator('.assistant-tasks').waitFor()
  await click(helper, '记忆'); await helper.locator('.assistant-memory').waitFor()
  await click(helper, '对话')
  const input = helper.getByRole('textbox', { name: '发给番账 AI 助手' })
  await input.fill('本月回顾'); await input.press('Enter')
  await helper.getByLabel('观看时区').waitFor()
  await click(helper, '关闭 AI 助手')
  console.log('通过：未在线预开助手，断网首次打开任务、记忆和本月回顾。')
}
async function editions(page) {
  await card(page, oldId).click()
  const shelf = page.getByRole('dialog', { name: '影视书架' })
  const version = shelf.locator('.cl-tools')
  async function check(edition, number, position, intent, release) {
    await version.locator('.cl-current').filter({ hasText: edition }).filter({ hasText: position }).waitFor()
    assert.equal(await shelf.getByLabel('当前章数', { exact: true }).inputValue(), String(number))
    await version.locator('details > summary').click()
    await version.locator('select:enabled').first().waitFor()
    assert.equal(await version.getByLabel('收藏意愿').inputValue(), intent)
    assert.equal(await version.getByLabel('本版发行').inputValue(), release)
    assert.equal(await version.locator('.cl-edition').count(), 1)
  }
  await check('旧译本', 6, '第17页', 'doing', 'ongoing')
  await version.locator('.cl-edition').filter({ hasText: '新译本' }).click()
  await check('新译本', 2, '第8页', 'hold', 'finished')
  await click(shelf, '关闭影视书架')
  await version.locator('.cl-current').filter({ hasText: '旧译本' }).filter({ hasText: '第6章' }).waitFor()
  await click(version, '加计划')
  const plan = page.getByRole('dialog', { name: '我的计划' })
  await plan.locator('input[type=date]').fill(today)
  await button(plan, '取消这天的计划').waitFor()
  await click(plan, '关闭计划')
  await click(version, '关系网')
  const graph = page.getByRole('dialog', { name: '作品关系网' })
  await graph.locator('.wn-hero h2').filter({ hasText: novel }).waitFor()
  await graph.locator('.wn-mobile .wn-link').filter({ hasText: anime }).locator('.wn-pill').click()
  await graph.locator('.wn-evidence').filter({ hasText: evidence }).waitFor()
  await click(graph, '关闭作品关系网')
  await click(shelf, '关闭影视书架')
  console.log('通过：离线切换同源两版、卷章节页、两版意愿与发行状态、计划、手机关系网个人依据。')
}
async function localDiscovery(page) {
  await click(page.getByRole('navigation', { name: '主导航' }), '发现')
  await category(page, '小说')
  const discovery = page.getByRole('region', { name: '发现作品' })
  const input = discovery.getByRole('searchbox', { name: '查找作品' })
  const hits = discovery.locator('.dc-local .dc-versions button')
  await input.fill(novel)
  await hits.filter({ hasText: '旧译本' }).filter({ hasText: '第6章' }).waitFor()
  await hits.filter({ hasText: '新译本' }).filter({ hasText: '第2章' }).waitFor()
  assert.equal(await hits.count(), 2)
  await input.fill(added)
  await hits.filter({ hasText: added }).filter({ hasText: '第7章' }).click()
  const shelf = page.getByRole('dialog', { name: '影视书架' })
  assert.equal(await shelf.getByLabel('当前章数', { exact: true }).inputValue(), '7')
  await click(shelf, '关闭影视书架')
  console.log('通过：断网发现页准确区分同源译本，能打开首次断网时收藏的第 7 章。')
}
async function historyAndSchedule(page, expected) {
  const nav = page.getByRole('navigation', { name: '主导航' })
  await click(nav, '足迹')
  const trail = page.getByRole('region', { name: '足迹' })
  await trail.getByLabel('时间范围').selectOption('all')
  await trail.getByLabel('作品分类').selectOption('all')
  await trail.locator('[data-trail-key="log:log_pwa"]').filter({ hasText: anime }).filter({ hasText: '0 → 4 集' }).waitFor()
  for (const e of expected.recordEvents) {
    const row = expected.mediaShelf.find(r => r.id === e.recordId)
    const item = trail.locator(`[data-trail-key="event:${e.id}"]`)
    await item.filter({ hasText: row.title }).waitFor()
    if (row.kind === 'novel') {
      assert.ok((await item.innerText()).includes(row.edition || '默认版'))
      assert.ok((await item.innerText()).includes(`第${row.position.number}章`))
    }
  }
  assert.equal(await trail.locator('.trail-item').count(), expected.logs.length + expected.recordEvents.length)
  await trail.locator('.trail-gaps summary').click()
  await trail.locator('[data-trail-key="gap:media_pwa_manga"]').filter({ hasText: '测试旧漫画' }).waitFor()
  await click(nav, '日程')
  const agenda = page.locator('.weekly-page')
  await click(agenda, '我的计划')
  await click(agenda, '日程筛选')
  await agenda.getByLabel('日程分类').selectOption('novel')
  await agenda.locator(`[data-target="record:${oldId}"]`).filter({ hasText: '旧译本' }).filter({ hasText: '第6章' }).waitFor()
  assert.equal(await agenda.locator('.r7-week-item').count(), 1, '已取消的另一版计划不能复活')
  await click(nav, '作品库')
  await categories(page).waitFor()
  console.log('通过：足迹逐项核对动画和各版本事件，旧漫画无虚构事件；日程仅显示未取消的版本。')
}

async function checkShell(page, build, log = false) {
  const { base, entry, files, html } = build
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
  const snapshot = await page.evaluate(async () => {
    const sw = navigator.serviceWorker
    const names = await caches.keys()
    const urls = [], invalid = []
    for (const name of names) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) {
        const response = await cache.match(request)
        const mime = response.headers.get('content-type') || ''
        const type = request.url.endsWith('.js') ? /javascript|ecmascript/i : request.url.endsWith('.css') ? /^text\/css\b/i : null
        if (!response.ok || (type && !type.test(mime)) || !(await response.arrayBuffer()).byteLength) invalid.push(request.url)
        urls.push(request.url)
      }
    }
    const root = (await sw.ready).scope
    return { root, urls, invalid, names, cached: await (await caches.match(root))?.text(),
      registrations: (await sw.getRegistrations()).map(r => [r.scope, r.active?.scriptURL]),
      controller: sw.controller.scriptURL, script: document.querySelector('script[type=module]').src,
      files: document.querySelector('meta[name="anime-log-offline"]').content.split(' ').sort() }
  })
  assert.equal(snapshot.root, base)
  assert.deepEqual(snapshot.registrations, [[base, base + 'sw.js']])
  assert.equal(snapshot.controller, base + 'sw.js')
  assert.equal(snapshot.script, new URL(entry, base).href)
  assert.equal(snapshot.cached, html, '缓存入口与本次构建不符')
  assert.deepEqual(snapshot.files, files, '声明的离线包与实际构建不符')
  assert.deepEqual(snapshot.invalid, [], '缓存包含空文件、错误响应或错误类型的分包')
  assert.equal(snapshot.names.length, 1)
  assert.match(snapshot.names[0], /^anime-log-shell-v\d+\/anime-log\/$/)
  const required = [base, ...files.map(file => base + file)]
  const allowed = new Set([...required, ...['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].map(f => base + f)])
  assert.deepEqual(required.filter(url => !snapshot.urls.includes(url)), [], '离线包缺失')
  assert.deepEqual(snapshot.urls.filter(url => !allowed.has(url)), [], '意外缓存接口、外站或不属于本次构建的资源')
  if (log) console.log('离线静态资源：', [...allowed].filter(url => !required.includes(url)).map(url =>
    `${url.slice(base.length)}=${snapshot.urls.includes(url) ? '已缓存' : '未缓存'}`).join(' '))
  return snapshot.names[0]
}

async function launch(profile, build, stage, run) {
  const offline = stage !== '安装'
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_PATH || undefined, serviceWorkers: 'allow',
    viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  const issue = message => {
    const detail = `${stage}：${message.replace(new URL(build.base).origin, '')}`
    if (!errors.has(detail)) console.error('异常：', detail)
    errors.add(detail)
  }
  const blocked = new Set()
  try {
    ctx.setDefaultTimeout(10000)
    ctx.on('weberror', e => issue(e.error().message))
    ctx.on('console', msg => {
      if (msg.type() === 'error') issue(`${msg.location().url} ${msg.text().replace(/^Failed to load resource: /, '')}`)
    })
    await ctx.routeWebSocket(/.*/, socket => { issue('尝试建立 WebSocket'); return socket.close() })
    await ctx.route('**/*', route => {
      const request = route.request(), url = new URL(request.url())
      if (url.href.startsWith(build.base) && request.method() === 'GET') return route.continue()
      blocked.add(url.origin + url.pathname)
      return route.abort('internetdisconnected')
    })
    if (offline) await ctx.setOffline(true)
    const [page] = ctx.pages()
    assert.equal(page.url(), 'about:blank', '新进程不应恢复上次的标签页')
    const chunks = new Set()
    page.on('crash', () => issue('页面崩溃'))
    page.on('requestfailed', req => issue(`${req.url()} ${req.failure()?.errorText}`))
    page.on('response', response => {
      const req = response.request()
      if (response.status() >= 400) issue(`${response.status()} ${response.url()}`)
      if (['script', 'stylesheet'].includes(req.resourceType())) {
        chunks.add(response.url())
        if (offline && !response.fromServiceWorker()) issue('离线资源未由 SW 提供：' + response.url())
      }
    })
    const response = await page.goto(build.base)
    assert.equal(response.status(), 200)
    assert.equal(response.fromServiceWorker(), offline)
    assert.deepEqual(await page.evaluate(() => [isSecureContext, navigator.onLine]), [true, !offline])
    await button(tools(page), '设置').waitFor()
    const cache = await checkShell(page, build, true)
    console.log(`${stage}：Chromium ${ctx.browser().version()}，${build.entry}，${cache}，${build.files.length} 个脚本/样式，在线=${!offline}，SW 导航=${response.fromServiceWorker()}`)
    // 安装后不能再联网请求图标来填充缓存；直接检查产品自己加载的导航图标。
    const icon = await page.locator('.r7-brand img').evaluate(async img => {
      try { await img.decode() } catch { return false }
      return img.naturalWidth > 0 && img.naturalHeight > 0
    })
    if (!icon) issue('主导航图标未能解码')
    const result = await run(page)
    await checkShell(page, build)
    assert.ok(chunks.has(new URL(build.entry, build.base).href), '未载入当前入口脚本')
    assert.ok([...chunks].some(url => url.endsWith('.css')), '缺少页面样式')
    if (!offline) assert.ok(![...chunks].some(url => /\/Assistant(?:Tasks|Memory|Review)-/.test(url)), '在线阶段不应预开助手分包')
    return result
  } finally {
    await ctx.close()
    if (blocked.size) console.log(`${stage}：已拦截且未外发`, [...blocked])
  }
}

async function main() {
  const root = await realpath(tmpdir())
  const files = (await readdir('logs/media-lab/pwa/assets')).filter(f => /\.(js|css)$/.test(f)).map(f => `assets/${f}`).sort()
  assert.ok(files.length && files.every(f => /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(f)))
  const initial = initialData()
  const server = await openPwa()
  const origin = `http://127.0.0.1:${server.port}`, base = origin + '/anime-log/'
  let profile, closed = false
  try {
    for (const path of ['/api/health', '/api/media/search', '/anime-log/src/App.tsx', '/anime-log/assets/index.js', '/package.json', '/']) {
      assert.equal((await fetch(origin + path, { redirect: 'error' })).status, 404)
    }
    assert.equal((await fetch(base, { method: 'POST', redirect: 'error' })).status, 404)
    const manifest = await (await fetch(base + 'manifest.webmanifest', { redirect: 'error' })).json()
    assert.equal(new URL(manifest.scope, base).href, base)
    assert.equal(new URL(manifest.start_url, base).href, base)
    assert.equal(manifest.display, 'standalone')
    const html = await (await fetch(base, { redirect: 'error' })).text()
    console.log('通过：临时服务只提供独立 PWA 构建资源，启动地址及作用域相符。')
    const build = { base, entry: server.entry, html, files }
    profile = await mkdtemp(join(root, 'anime-pwa-d1-'))
    await launch(profile, build, '安装', async page => {
      assert.equal(await categories(page).count(), 0)
      await trial(page, true)
      reconcile('全新隔离库', await database(page), Object.fromEntries(tables.map(k => [k, []])))
      reconcile('初始虚构库', await database(page, initial), initial)
    })
    server.close(); closed = true
    // 不复用安装阶段 fetch 的长连接。只有新 TCP 连接被拒绝才能证明服务已停。
    await assert.rejects(new Promise((resolve, reject) => {
      get(base, { agent: false, signal: AbortSignal.timeout(2000) }, resolve).on('error', reject)
    }), { code: 'ECONNREFUSED' })
    const expected = await launch(profile, build, '冷启 1', async page => {
      reconcile('首次冷启对初始库', await database(page), initial)
      await toggleTrial(page, initial)
      return addOfflineBook(page, initial)
    })
    await launch(profile, build, '冷启 2', async page => {
      reconcile('二次冷启对初始库及唯一增量', await database(page), expected)
      await assistant(page)
      await toggleTrial(page, expected)
      await card(page, expected.mediaShelf.at(-1).id).filter({ hasText: added }).filter({ hasText: '第7章' }).waitFor()
      await editions(page)
      await localDiscovery(page)
      await historyAndSchedule(page, expected)
      reconcile('离线查看后无副作用', await database(page), expected)
    })
    assert.equal(errors.size, 0, `PWA 页面、资源或运行时异常：\n${[...errors].join('\n')}`)
    console.log('通过：本机 Chromium 独立进程离线冷启两次，初始库与第 7 章增量逐项对账，无页面异常。')
  } finally {
    if (!closed) server.close()
    if (profile && dirname(profile) === root && await realpath(profile) === profile) {
      await rm(profile, { recursive: true, maxRetries: 3 })
    }
  }
}
await main()
