// 隔离浏览器验收公用夹具、交互与证据输出；每个套件独立进程运行。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { preview } from 'vite'
import { blankPosition, checkedRecord, checkedShelf } from '../shared/media-shelf.mjs'
import { checkedJournal } from '../shared/journal.mjs'

const require = createRequire(import.meta.url)
const sizes = [[320, 568], [360, 780], [390, 844], [768, 1024], [960, 768], [1366, 768], [1440, 900], [1920, 1080]]
const allAreas = ['作品库', '发现', '日程', '足迹']
const allCategories = ['全部', '动画', '影视', '小说', '漫画']
const day = 86_400_000
const stamp = Date.now() - 60_000
const byId = (rows, id) => {
  const match = rows.filter(r => r.id === id)
  assert.equal(match.length, 1, `应有唯一记录 ${id}`)
  return match[0]
}
const recordId = name => 'media_test_' + name
const record = name => 'record:' + recordId(name)
const first = 'season:s_first'
const second = 'season:s_second'
const story = '行灯记'
const opening = '灯市初章'
const secret = '白鹭的真名'
const otherSecret = '终幕的来客'
const branch = '风铃短篇'
const novel = '剪灯手札'
const drama = '灯市实录'
const manga = '风铃画册'
const doc = '海底光年'
const original = record('old')
const live = record('series')
const eventTables = ['logs', 'recordEvents']
const snapshotTables = ['works', 'seasons', 'mediaShelf', ...eventTables, 'relations', 'recordStates', 'personalPlans']

// 旧库用 R6 Dexie v8 的真实表及索引。仅需要非空个人关系的样本额外创建 v9 表。
const legacy = {
  works: 'id, title, pinned, deletedAt, createdAt, updatedAt', seasons: 'id, workId, status, lastWatchedAt, order',
  logs: 'id, seasonId, at', graves: 'id, at', seasonTrash: 'id, workId, deletedAt', importDraft: 'key',
  assistantReceipts: 'id, savedAt, pendingAt', monthPlans: '[month+seasonId], month', localMigrations: 'id',
  assistantConversations: 'id, updatedAt', mediaShelf: 'id, kind, sourceRef',
}
const journal = {
  recordEvents: 'id, recordId, occurredAt, updatedAt, deletedAt', recordStates: 'id, intent, release, updatedAt',
  personalPlans: 'id, target, day, updatedAt, deletedAt', relations: 'id, from, to, kind, status, updatedAt, deletedAt',
}

function fixture(kind) {
  // 隔离本机检索：有图时不会触发启动后异步按收藏标题补封面的任务。
  const covered = kind === 'covered'
  if (covered) kind = 'mixed'
  const tables = { works: [], seasons: [], logs: [], mediaShelf: [], relations: [], recordEvents: [], recordStates: [], personalPlans: [] }
  const cache = []
  const { works, seasons, logs, mediaShelf, relations } = tables
  function animation(key, name, watchedEps, extra = {}, workKey = key) {
    const time = stamp - (seasons.length + 1) * 3600_000
    const workId = 'w_' + workKey, id = 's_' + key
    if (!works.some(w => w.id === workId)) works.push({
      id: workId, title: name, origin: 'jp', type: 'tv', coverSeed: name, coverUrl: covered ? '/icon-192.png' : null, titleOriginal: null,
      aliases: [], pinned: false, deletedAt: null, createdAt: time, updatedAt: time, yearSeason: '2021',
    })
    seasons.push({ id, workId, label: '第 1 季', order: 1, status: watchedEps ? 'watching' : 'wish', watchedEps,
      totalEps: 12, airedEps: 11, airingWeekday: 3, startedAt: watchedEps ? time : null,
      lastWatchedAt: watchedEps ? time : null, updatedAt: time, syncedAt: stamp, ...extra })
    if (watchedEps) logs.push({ id: 'l_' + key, seasonId: id, fromEp: 0, toEp: watchedEps,
      at: time, watchedAt: time, updatedAt: time, source: 'backfill' })
  }
  function add(key, kind, title, number, extra = {}, position = {}) {
    const time = stamp - (mediaShelf.length + 1) * 120_000
    mediaShelf.push(checkedRecord({ id: recordId(key), kind, title, author: '', year: '2022', edition: '', region: '',
      links: [], sourceRef: '', linksAt: 0, deletedAt: 0, restoredAt: 0, updatedAt: time, progressAt: time,
      position: { ...blankPosition(kind), number, ...position }, ...extra }))
  }
  function edge(from, kind, to, evidence) {
    relations.push({ id: `edge_${relations.length}`, from, to, kind, source: 'user', status: 'confirmed', evidence, updatedAt: stamp })
  }
  if (kind === 'anime' || kind === 'thousand') {
    animation('solo', '渡口', 4)
    animation('next', '秋日祭', 3)
    if (kind === 'thousand') {
      for (let i = 3; i <= 1000; i++) animation(`long_${i}`, i === 1000 ? '最后一班' + '从暮色开往山谷深处'.repeat(8) : `远航 ${i}`, 1)
    }
  } else if (kind !== 'empty') {
    const sourceRef = 'bgm:subject:910003'
    add('old', 'novel', novel, 6, { sourceRef, author: '柳序', edition: '旧译本', year: '2011' }, { volume: '卷一', page: 17 })
    if (kind !== 'novel') {
      add('new', 'novel', novel, 2, { sourceRef, author: '柳序', edition: '新译本', year: '2019' }, { chapter: '改排章' })
      add('movie', 'movie', opening, 0) // 同名并不等于同作
      add('series', 'series', drama, 7, { sourceRef: 'bgm:subject:910001', year: '2020' })
      add('doc', 'documentary', doc, 2, { sourceRef: 'bgm:subject:910002' }, { seconds: 132 })
      add('show', 'variety', '游灯会', 5, { sourceRef: 'bgm:subject:910004' }, { date: '2024-09-18', part: '下段' })
      add('comic', 'manga', manga, 14, { edition: '单行本' }, { part: '番外', chapter: '十四点五话', page: 8 })
      add('removed', 'manga', '已移除的灯', 8, { deletedAt: stamp })
      animation('first', story, 8, { sourceTitle: opening, sourceYear: '2021' }, 'story')
      animation('second', story, 0, { sourceTitle: secret, sourceYear: '2023', order: 2, label: '第 2 季' }, 'story')
      animation('side', branch, 1)
      animation('cut', '剪灯总集', 2)
      animation('remake', otherSecret, 0)
      animation('top', '归途 上篇', 1, { source: 'bgm', sourceId: 910005 })
      animation('bottom', '归途 下篇', 1)
      if (kind !== 'mixed') {
        edge(first, 'adaptation', original, '初章改编说明')
        edge(live, 'adaptation', original, '真人剧改编说明')
        edge(first, 'sequel', second, '机密终章证据')
        edge('season:s_side', 'side', first, '风铃归属说明')
        edge('season:s_side', 'adaptation', record('comic'), '短篇漫画依据')
        edge(record('comic'), 'adaptation', original, '漫画取材记录')
        edge(record('new'), 'edition', original, '重排版次说明')
        edge('season:s_cut', 'recap', first, '精选集说明')
        edge('season:s_remake', 'remake', first, '机密重制证据')
        edge(record('removed'), 'personal', original, '隐藏已移除项')
        if (kind === 'cycle') {
          edge(second, 'sequel', first, '故意构造的反向冲突')
          byId(seasons, 's_second').sourceYear = '2018'
        }
        if (kind === 'catalog') {
          // 只保留已移除项的边，避免手工决定掩盖自动匹配串版的问题。
          relations.splice(0, relations.length - 1)
          cache.push({ id: 910001, fetchedAt: stamp, partial: true, links: [
            { id: 910002, type: 6, title: doc, relation: '改编' },
            { id: 910003, type: 1, title: novel, relation: '原作' },
            { id: 910005, type: 2, title: '归途', relation: '改编自' },
          ] }, { id: 910003, fetchedAt: stamp, partial: false, links: [{ id: 910001, type: 6, title: drama, relation: '改编' }] },
          { id: 910004, fetchedAt: stamp - 2 * day, partial: false, links: [{ id: 910001, type: 6, title: drama, relation: '续集' }] })
        }
      }
    }
  }
  for (const page of cache) page.truncated = false
  checkedShelf(mediaShelf)
  checkedJournal(Object.fromEntries(Object.keys(journal).map(t => [t, tables[t]])))
  const keys = new Set([...seasons.map(s => 'season:' + s.id), ...mediaShelf.map(r => 'record:' + r.id)])
  assert.equal(keys.size, seasons.length + mediaShelf.length)
  for (const e of relations) assert(keys.has(e.from) && keys.has(e.to), `无效夹具端点 ${e.id}`)
  return { tables, cache, version: relations.length ? 9 : 8 }
}

const button = (root, name) => root.getByRole('button', { name, exact: true })
const card = (p, id) => p.locator(`.cl-card[data-group="${id}"]`)
const row = (p, id) => p.locator(`.row[data-pick-row="${id}"]`)
const graph = p => p.getByRole('dialog', { name: '作品关系网', exact: true })
const picker = (g, ab) => g.getByRole('combobox', { name: '作品 ' + ab, exact: true })
const labels = loc => loc.evaluateAll(nodes => nodes.map(n => n.textContent.trim()))
const shown = loc => loc.waitFor({ state: 'visible' })
const gone = loc => loc.waitFor({ state: 'hidden' })
async function text(loc, wanted) {
  await shown(typeof wanted === 'string' ? loc.filter({ hasText: wanted }) : loc)
  const got = await loc.innerText()
  if (wanted instanceof RegExp) assert.match(got, wanted)
  else assert(got.includes(wanted), `应包含「${wanted}」，实际：${got}`)
}
async function category(p, name) {
  const group = p.getByRole('group', { name: '作品分类', exact: true })
  const target = button(group, name)
  if (await target.getAttribute('aria-pressed') !== 'true') await target.click()
  await shown(group.locator('button[aria-pressed="true"]').filter({ hasText: name }))
  assert.deepEqual(await labels(group.locator('button[aria-pressed=true]')), [name])
}
async function area(p, name) {
  const nav = p.getByRole('navigation', { name: '主导航' })
  await button(nav, name).click()
  await shown(nav.locator('[aria-current=page]').filter({ hasText: name }))
  assert.deepEqual(await labels(nav.locator('[aria-current=page]')), [name])
}
async function editor(p, name) {
  await card(p, record(name)).locator('.cl-summary').click()
  const e = p.locator('.ms-editor')
  await shown(button(e, '关系网'))
  return e
}
async function openGraph(p, from = 'first') {
  if (from === 'first') {
    await category(p, '动画')
    await row(p, 's_first').locator('.title').click()
    await text(p.locator('.hero-info h2'), story)
    await button(p, '作品关系网').click()
  } else {
    await category(p, from === 'series' ? '影视' : '小说')
    await button(await editor(p, from), '关系网').click()
  }
  const g = graph(p)
  await text(g.locator('h1'), from === 'first' ? opening : from === 'series' ? drama : novel)
  await shown(g.locator('.wn-hero'))
  assert.equal(await g.getByRole('switch', { name: '防剧透' }).getAttribute('aria-checked'), 'true')
  return g
}

// 只读原生 IDB，不调用产品的投影/查询函数来替其证明写入正确。
async function snapshot(p, stores = snapshotTables) {
  return p.evaluate(async names => {
    const request = r => new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const db = await request(indexedDB.open('anime-log'))
    try {
      const tx = db.transaction(names)
      return Object.fromEntries(await Promise.all(names.map(async name => [name, await request(tx.objectStore(name).getAll())])))
    } finally { db.close() }
  }, stores)
}
async function waitForWrite(p, stores, check) {
  const start = Date.now()
  for (;;) {
    const result = await snapshot(p, stores)
    try { check(result); return result }
    catch (error) {
      if (!(error instanceof assert.AssertionError) || Date.now() - start > 4500) throw error
      await delay(60)
    }
  }
}
async function seed(p, url, sample) {
  // 专用同源空页，先播种再开产品；不覆盖任何已有数据库，不用生产服务。
  await p.goto(url + '/__r7_seed__')
  await p.addScriptTag({ path: require.resolve('dexie') })
  const actual = await p.evaluate(async ({ legacy, journal, sample }) => {
    if ((await indexedDB.databases()).length || localStorage.length) throw new Error('拒绝写入非空资料目录')
    localStorage.setItem('anime-log:media:lab:1', '1')
    if (sample.cache.length) localStorage.setItem('anime-log-r7-relations-public-v1', JSON.stringify(sample.cache))
    const db = new window.Dexie('anime-log')
    db.version(8).stores(legacy)
    if (sample.version === 9) db.version(9).stores(journal)
    await db.open()
    try {
      await db.transaction('rw', db.tables, async () => {
        for (const [name, rows] of Object.entries(sample.tables)) if (rows.length) await db.table(name).bulkAdd(rows)
      })
      return db.verno
    } finally { db.close() }
  }, { legacy, journal, sample })
  assert.equal(actual, sample.version)
}
async function settled(p) {
  await p.evaluate(async () => {
    await document.fonts.ready
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    await frame()
    const animations = document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime <= 1000)
    await Promise.allSettled(animations.map(a => a.finished))
    await frame()
  })
}
async function layout(p) {
  // 关系图的平移视口、原生横向滚动列表不算作页面横溢；外层容器仍逐项量测。
  return p.evaluate(() => {
    const areas = ['html', 'body', '#root', '.r7-nav', '.r7-destinations', '.r7-categories', '.cl-library', '.cl-toolbar',
      '.cl-list', '.cl-card', '.cl-resume', '.cl-tools', '.library-scroll', '.lt-types', '.wall', '.sheet', '.hero-info',
      'dialog[open]', '.ms-editor', '.ms-progress', '.wn-body', '.wn-nav', '.wn-main', '.wn-panel', '.wn-mobile',
      '.mr-card', '.dc', '.dc-search', '.dc-meta', '.dc-shortcuts', '.dc-card', '.dc-progress', '.r7-week',
      '.r7-week-item', '.weekly-days', '.trail-item', '.settings-sheet', '.settings-body', '.wn-board', '.wn-choices', '.wn-step', '.wn-ledger', '.wn-record', '.wn-link']
    return [...document.querySelectorAll(areas.join(','))].filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map(el => `${el.className || el.nodeName}: ${el.scrollWidth}>${el.clientWidth}`)
  })
}
async function firstScreen(p, minimum, selector, action) {
  await settled(p)
  const visible = await p.locator(selector).evaluateAll((nodes, action) => nodes.filter(node => {
    const r = node.getBoundingClientRect()
    const button = node.querySelector(action)
    if (!r.width || r.top < 0 || r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || !button || button.disabled) return false
    const box = button.getBoundingClientRect()
    const hits = (x, y, target) => target.contains(document.elementFromPoint(x, y))
    return hits(box.x + box.width / 2, box.y + box.height / 2, button) &&
      hits(r.x + r.width / 2, r.top + 2, node) && hits(r.x + r.width / 2, r.bottom - 2, node)
  }).length, action)
  assert(visible >= minimum, `首屏完整可操作记录 ${visible}，应至少 ${minimum}`)
  return visible
}

// 独立复核 R6 原断言：逆向反选的真实 transform 过渡数量及逐像素终点。保留原 verify-interface.mjs。
async function track(p, motion) {
  const group = p.locator('.lt-types')
  const result = await group.evaluate(async el => {
    const buttons = [...el.querySelectorAll('button')]
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    const x = () => el.getBoundingClientRect().left + new DOMMatrixReadOnly(getComputedStyle(el, '::before').transform).m41
    const transitions = () => el.getAnimations({ subtree: true }).filter(a => a.transitionProperty === 'transform' &&
      a.effect.target === el && a.effect.getTiming().duration > 1)
    x()
    buttons.at(-1).click()
    await frame()
    x()
    const moving = transitions().length
    buttons[1].click()
    await frame()
    x()
    await Promise.all(transitions().map(a => a.finished))
    const selected = buttons.filter(b => b.getAttribute('aria-pressed') === 'true')
    return { moving, selected: selected.length === 1 && selected[0] === buttons[1], offset: x() - buttons[1].getBoundingClientRect().left }
  })
  assert.equal(result.moving, motion === 'reduce' ? 0 : 1, '.lt-types 动效过渡数量')
  assert(result.selected && Math.abs(result.offset) < 1, `.lt-types 反选错位 ${JSON.stringify(result)}`)
  await group.locator('button').first().click()
  return result
}

const cases = []
function scenario(id, kind, run, width = 1366, theme = 'light', motion = 'no-preference', persistent = false) {
  const [, height] = sizes.find(([w]) => w === width)
  cases.push({ id, kind, width, height, theme, motion, persistent, run })
}

// 运行器不读取工程 Vite 配置，因其中含开发 API 代理。仅允许随机端口上的本次 dist。
const isolation = {
  args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
}
const format = (error) => String(error?.stack || error).slice(0, 6000)
const relative = file => path.relative(process.cwd(), file).replaceAll('\\', '/')
const saveJSON = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n')
const byKey = rows => [...rows].sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1)
const digest = data => createHash('sha256').update(data).digest('hex')
const limits = [
  '虚构数据，API 均由本机拦截；不代表实网、真人、真机、实际读屏器或模型验证。',
  '不覆盖 Windows / PWA 安装与离线、D1 全部备份和同步冲突、U2–U5 完整流程及第 16 节真人与来源门槛。',
  '浏览器截图待独立视觉复核；部分运行不代表全部矩阵通过。',
]
async function runOne(test, { browser, chromium, origin, dir, images, index }) {
  const { id, kind, width, height, theme, motion, persistent, run } = test
  const sample = fixture(kind)
  const folder = path.join(images, id)
  await mkdir(folder)
  const logFile = path.join(dir, id + '.json')
  const report = { id, kind, version: sample.version, width, height, theme, motion, persistent,
    started: new Date().toISOString(), environment: 'Chromium / Vite preview / 虚构隔离库', steps: [], evidence: [],
    api: [], errors: [], unverified: [...limits], status: 'running' }
  let ctx, p, profile, current
  async function step(operation, expected, action) {
    const start = performance.now()
    const item = { operation, expected, actual: null, evidence: [], status: 'running' }
    report.steps.push(item)
    current = item
    try {
      item.actual = await action() ?? '已完成所列操作且所有断言满足'
      item.status = 'passed'
    } catch (error) {
      item.actual = format(error)
      item.status = 'failed'
      throw error
    } finally { item.ms = Math.round(performance.now() - start) }
  }
  async function shot(name, failed = false) {
    if (!failed) await settled(p)
    const file = path.join(folder, `${String(report.evidence.length + 1).padStart(2, '0')}-${name}.png`)
    await p.screenshot({ path: file, timeout: 7000 })
    report.evidence.push(relative(file))
    current?.evidence.push(relative(file))
    if (!failed) assert.deepEqual(await layout(p), [], '页面或交互组件存在横向溢出')
  }
  let peer
  async function launch(fresh) {
    const options = { viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600,
      locale: 'zh-CN', colorScheme: theme, reducedMotion: motion, serviceWorkers: 'block', acceptDownloads: false }
    ctx = persistent ? await chromium.launchPersistentContext(profile, { ...isolation, ...options }) : await browser.newContext(options)
    ctx.setDefaultTimeout(6500)
    ctx.setDefaultNavigationTimeout(12000)
    await ctx.routeWebSocket('**/*', ws => {
      report.errors.push('非预期 WebSocket 已阻止')
      return ws.close()
    })
    await ctx.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      const name = url.pathname
      if (url.origin === origin) {
        if (name === '/__r7_seed__') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>R7</title>' })
        if (name.startsWith('/api/')) {
          report.api.push({ path: name, method: request.method(), operation: current?.operation })
          return route.fulfill({ json: { ok: true, items: [], days: [], results: [] } })
        }
        // 去掉 index 中的外站连接提示，不拦改应用脚本、样式或 DOM 行为。
        if (name === '/' && request.method() === 'GET') return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: index.replace(/<link\b[^>]*rel="(?:dns-prefetch|preconnect)"[^>]*>/gi, '') })
        if (request.method() === 'GET' && /^\/(?:assets\/[\w.-]+|[\w.-]+\.(?:png|webmanifest|svg|ico))$/.test(name)) return route.continue()
      }
      report.errors.push(`非预期请求已拦截：${request.method()} ${url.origin === origin ? name : url.protocol}`)
      return route.abort('blockedbyclient')
    })
    p = ctx.pages()[0] ?? await ctx.newPage()
    // 只在并发编辑场景预开同一临时资料库的第二个空页；随后仍拒绝所有意外弹出页。
    if (id === 'U4-stale' || id === 'R8-concurrent' || id === 'R8-catalog') peer = await ctx.newPage()
    ctx.on('page', popup => { report.errors.push('非预期新窗口'); void popup.close() })
    for (const page of ctx.pages()) {
      page.on('pageerror', e => report.errors.push(format(e)))
      page.on('crash', () => report.errors.push('页面崩溃'))
      page.on('response', res => {
        if (res.status() >= 400) report.errors.push(`${res.status()} ${new URL(res.url()).pathname}`)
      })
    }
    if (fresh) await seed(p, origin, sample)
    await p.goto(origin + '/')
    await shown(p.locator('nav[aria-label="主导航"]'))
    await shown(p.locator('[aria-label="作品分类"]'))
    await p.waitForFunction(async () => (await indexedDB.databases()).some(d => d.name === 'anime-log' && d.version >= 90))
    assert.equal(await p.evaluate(() => localStorage.getItem('anime-log:media:lab:1')), '1')
    return p
  }
  async function restart() {
    assert(persistent && profile, '仅允许在专用持久化场景重启 Chromium')
    const old = p
    await ctx.close()
    assert(old.isClosed())
    ctx = undefined
    return launch(false)
  }
  try {
    if (persistent) profile = await mkdtemp(path.join(images, 'profile-'))
    await step('隔离启动与迁移', `从空白临时环境播种 v${sample.version}，打开 R7，八表逐项不丢失、不多写`, async () => {
      await launch(true)
      const data = await snapshot(p)
      for (const [table, rows] of Object.entries(sample.tables)) assert.deepEqual(data[table], byKey(rows), `初始核对 ${table}`)
      return Object.fromEntries(Object.entries(data).map(([key, rows]) => [key, rows.length]))
    })
    await run({ p, peer, step, shot, restart, width, height, theme, motion, sample, api: report.api })
    assert.deepEqual(report.errors, [], '出现浏览器错误或非预期请求')
    report.status = 'passed'
  } catch (error) {
    report.status = 'failed'
    report.failure = format(error)
    report.unverified.unshift('本情景在失败处中止，后续操作未验证')
    if (p && !p.isClosed()) await shot('failed', true).catch(e => report.errors.push(format(e)))
  } finally {
    try {
      await ctx?.close()
      if (profile) {
        const resolved = await realpath(profile)
        assert.equal(path.dirname(resolved), await realpath(images))
        assert.equal(resolved, profile)
        assert.match(path.basename(resolved), /^profile-[\w-]{6}$/)
        await rm(resolved, { recursive: true, force: false, maxRetries: 4, retryDelay: 300 })
      }
    } catch (error) { report.errors.push(format(error)) }
    if (report.errors.length) report.status = 'failed'
    report.finished = new Date().toISOString()
    await saveJSON(logFile, report)
  }
  console.log(`${report.status} ${id} → ${relative(logFile)}`)
  if (report.status !== 'passed') console.error(report.failure || report.errors)
  return { id, status: report.status, log: relative(logFile), screenshots: report.evidence.length }
}

async function main() {
  const args = process.argv.slice(2)
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length, '重复场景名')
  if (args.length === 1 && args[0] === '--check-fixtures') {
    for (const kind of ['empty', 'anime', 'novel', 'mixed', 'covered', 'thousand', 'network', 'catalog', 'cycle']) {
      const { tables, version } = fixture(kind)
      console.log(`${kind} v${version}: ${tables.works.length} 部 / ${tables.seasons.length} 季 / ${tables.mediaShelf.length} 版本 / ${tables.relations.length} 关系`)
    }
    console.log(`已注册 ${cases.length} 个情景（仅检查夹具，不启动产品）`)
    return
  }
  assert(args.every(a => /^--only=[\w-]+$/.test(a)), '参数：--only=场景名前缀，可重复；或单独 --check-fixtures')
  const prefixes = args.map(a => a.slice(7))
  for (const prefix of prefixes) assert(cases.some(c => c.id.startsWith(prefix)), '未找到场景 ' + prefix)
  const tests = cases.filter(c => !prefixes.length || prefixes.some(prefix => c.id.startsWith(prefix)))
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
  const outDir = process.env.R7_DIST || 'dist'
  assert(/^logs\/r7\/[a-zA-Z0-9_-]+$|^dist$/.test(outDir))
  const indexFile = path.join(outDir, 'index.html')
  const index = await readFile(indexFile, 'utf8')
  const entry = /src="\/(assets\/index-[\w-]+\.js)"/.exec(index)?.[1]
  assert(entry && (await readFile(path.join(outDir, entry), 'utf8')).includes('r7-destinations'), '请先由集成方提供根路径下 R7 的 dist')
  const tag = `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`
  const dir = path.resolve('logs/r7/browser-' + tag)
  const images = path.resolve('output/playwright/r7-' + tag)
  await Promise.all([dir, images].map(d => mkdir(d, { recursive: true })))
  const summary = { tag, entry, outDir, indexSHA256: digest(index), partial: tests.length !== cases.length, registered: cases.length,
    selected: tests.map(t => t.id), evidence: relative(images), unverified: limits, results: [], status: 'running' }
  const save = () => saveJSON(path.join(dir, 'summary.json'), summary)
  console.log(relative(dir), relative(images))
  let server, browser
  try {
    await save()
    server = await preview({ configFile: false, envFile: false, logLevel: 'error', build: { outDir },
      preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false, proxy: {} } })
    const { port, address } = server.httpServer.address()
    assert.equal(address, '127.0.0.1')
    const origin = `http://127.0.0.1:${port}`
    browser = await chromium.launch(isolation)
    summary.chromium = browser.version()
    for (const test of tests) {
      const result = await runOne(test, { browser, chromium, origin, dir, images, index })
      summary.results.push(result)
      await save()
    }
    assert.equal(digest(await readFile(indexFile)), summary.indexSHA256, '验证过程中 dist 已变化，此轮证据无效')
    const failures = summary.results.filter(r => r.status !== 'passed')
    summary.status = failures.length ? 'failed' : summary.partial ? 'partial-passed' : 'passed'
    if (failures.length) process.exitCode = 1
    console.log(`${summary.status}: ${tests.length - failures.length}/${tests.length}；${relative(dir)}/summary.json`)
  } catch (error) {
    summary.status = 'failed'
    summary.failure = format(error)
    throw error
  } finally {
    await save()
    try { await browser?.close() } finally { await server?.close() }
  }
}

export {
  sizes, allAreas, allCategories, day, stamp, byId, recordId, record,
  first, second, story, opening, secret, otherSecret, branch, novel,
  drama, manga, doc, original, live, eventTables, snapshotTables, legacy,
  journal, fixture, button, card, row, graph, picker, labels,
  shown, gone, text, category, area, editor, openGraph, snapshot,
  waitForWrite, seed, settled, layout, firstScreen, track, scenario, main,
}
