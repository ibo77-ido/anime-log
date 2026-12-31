// Node 24；PLAYWRIGHT_MODULE 可指向已有的 Playwright 包。只读 dist，证据写入output/playwright。
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { area, button, category, gone, graph, picker, settled, shown, snapshot, text } from './r7-browser.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const index = await readFile(join(dist, 'index.html'), 'utf8')
const entry = /src="\/(assets\/index-[\w-]+\.js)"/.exec(index)?.[1]
assert(entry && (await readFile(join(dist, entry), 'utf8')).includes('r7-destinations'), '请提供 R7 dist')
const output = fileURLToPath(new URL('../output/playwright/', import.meta.url))
await mkdir(output, { recursive: true })
const images = await mkdtemp(join(output, 'r7-walkthrough-'))
console.log(entry, images)

// 虚拟回环源，不监听端口，不转发任何请求；禁用后台联网、连接提示与 SW。
const origin = 'http://127.0.0.1:49152'
const compact = process.argv.includes('--compact')
const phone = compact || process.argv.includes('--phone')
const errors = []
const api = new Set()
let phase = '首启'
async function isolate(context) {
  context.setDefaultTimeout(6500)
  context.on('weberror', event => errors.push(String(event.error())))
  await context.routeWebSocket('**/*', ws => {
    errors.push('意外 WebSocket 已阻止')
    return ws.close()
  })
  await context.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const name = url.pathname
    if (url.origin === origin) {
      if (name.startsWith('/api/')) {
        api.add(`${phase}：${req.method()} ${name}`)
        if (/^\/api\/assistant\/(step|chat)/.test(name)) errors.push('本机问答触发模型请求')
        return route.fulfill({ json: { ok: true, items: [], days: [], results: [] } })
      }
      if (req.method() === 'GET' && name === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: index.replace(/<link\b[^>]*rel="(?:dns-prefetch|preconnect)"[^>]*>/gi, '') })
      }
      if (req.method() === 'GET' && /^\/(?:assets\/[\w-][\w.-]*|[\w-][\w.-]*\.(?:png|webmanifest|svg|ico))$/.test(name)) {
        try { return await route.fulfill({ path: join(dist, name.slice(1)) }) }
        catch (error) { errors.push(String(error)) }
      }
    }
    errors.push(`意外请求已拦截：${req.method()} ${url.origin === origin ? name : url.protocol}`)
    return route.abort('blockedbyclient')
  })
}

const titles = { anime: '雾港动画篇', series: '雾港剧场', novel: '潮声来信', manga: '潮声绘卷' }
const progress = { anime: '1 集', series: '第1集', novel: '第4章 · 第23页', manga: '第7话' }
const evidence = '片尾署名原著《潮声来信》'
const field = (root, name) => root.getByLabel(name, { exact: true })

async function walk(p) {
  const card = kind => p.locator('.cl-card').filter({ hasText: titles[kind] })
  const position = kind => card(kind).locator('.cl-position')
  const edit = p.locator('.ms-editor')
  const assistant = p.locator('dialog.ra')
  const closeShelf = async () => {
    await button(p, '关闭影视书架').click()
    await gone(edit)
  }
  async function shot(name) {
    await settled(p)
    await p.screenshot({ path: join(images, name + '.png') })
    assert.deepEqual(errors, [])
    phase = name + ' 之后'
    console.log('通过：' + name)
  }
  async function library() {
    await area(p, '作品库')
    await category(p, '全部')
    for (const kind of Object.keys(titles)) await shown(card(kind))
    assert.equal(await p.locator('.cl-card').count(), 4)
  }
  async function checkProgress() {
    for (const [kind, label] of Object.entries(progress)) await text(position(kind), label)
  }

  await p.goto(origin)
  await button(p.getByRole('navigation', { name: '入口' }), '设置').click()
  const settings = p.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('tab', { name: '数据', exact: true }).click()
  const toggle = field(settings, '试用影视书架')
  assert.equal(await toggle.isChecked(), false)
  assert(await p.evaluate(async () => (await indexedDB.databases()).some(db => db.name === 'anime-log')))
  for (const [name, rows] of Object.entries(await snapshot(p))) assert.equal(rows.length, 0, name + ' 首启非空')
  await toggle.check()
  assert(await toggle.isChecked())
  await shot('01-empty-enabled')
  await p.keyboard.press('Escape')
  await gone(settings)

  await area(p, '发现')
  await category(p, '全部')
  const form = p.getByRole('dialog', { name: '手动收录' })
  for (const [kind, title] of Object.entries(titles)) {
    await button(p.locator('.dc'), '手动收录').click()
    await form.getByRole('combobox', { name: '作品分类' }).selectOption(kind)
    await field(form, '作品标题').fill(title)
    await button(form, '确认收藏').click()
    await text(p.locator('.dc-saved'), '已收藏 · ' + title)
  }
  await library()
  const initial = await snapshot(p)
  assert.equal(initial.works.length, 1)
  assert.equal(initial.works[0].title, titles.anime)
  assert.equal(initial.seasons.length, 1)
  assert.equal(initial.seasons[0].workId, initial.works[0].id)
  assert.equal(initial.seasons[0].watchedEps, 0)
  assert.equal(initial.mediaShelf.length, 3)
  assert.equal(initial.logs.length + initial.recordEvents.length, 0)
  const keys = {}
  for (const row of initial.mediaShelf) {
    assert.equal(row.title, titles[row.kind])
    assert.equal(row.position.number, 0)
    keys[row.kind] = 'record:' + row.id
  }
  assert.deepEqual(Object.keys(keys).sort(), ['manga', 'novel', 'series'])
  await shot('02-manual-library')

  phase = '打开动画详情'
  await card('anime').locator('.cl-summary').click()
  await text(p.locator('.hero-info h2'), titles.anime)
  phase = '动画详情 +1'
  await p.locator('.step-btn.plus').click()
  await p.keyboard.press('Escape')
  await gone(p.locator('.hero-info'))
  await text(position('anime'), progress.anime)
  await card('series').locator('.cl-quick').click()
  await text(position('series'), progress.series)
  // 同一使用者连续快记两种媒介，两个独立撤销都必须可辨且可点击。
  await shot('02b-undo')
  const notices = await p.locator('.toast.show, .cl-notice').evaluateAll(items => items.map(item => {
    const { top, bottom } = item.getBoundingClientRect()
    const undo = [...item.querySelectorAll('button')].find(b => b.innerText.includes('撤销'))
    const r = undo?.getBoundingClientRect()
    return { top, bottom, reachable: !!r && undo.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }
  }))
  assert.equal(notices.length, 2)
  notices.sort((a, b) => a.top - b.top)
  assert(notices[0].bottom <= notices[1].top && notices.every(n => n.reachable), JSON.stringify(notices))
  const justUpdated = await card('series').evaluate(el => {
    const bounds = el.getBoundingClientRect()
    const above = document.querySelector('.cl-toolbar').getBoundingClientRect().bottom
    const below = document.querySelector('.cl-content').getBoundingClientRect().bottom
    const action = el.querySelector('.cl-quick')
    const r = action.getBoundingClientRect()
    const hit = [r.top + 2, r.bottom - 2].every(y => action.contains(document.elementFromPoint(r.x + r.width / 2, y)))
    return { top: bounds.top, bottom: bounds.bottom, above, below, hit }
  })
  assert(justUpdated.top >= justUpdated.above && justUpdated.bottom <= justUpdated.below && justUpdated.hit,
    '刚记录的作品在自动排序后被裁切：' + JSON.stringify(justUpdated))
  for (const [kind, unit, number] of [['manga', '话', '7'], ['novel', '章', '4']]) {
    await card(kind).locator('.cl-summary').click()
    await text(edit.locator('.ms-title'), titles[kind])
    await field(edit, `当前${unit}数`).fill(number)
    if (kind === 'novel') await field(edit, '页码').fill('23')
    await button(edit, '保存进度').click()
    await shown(button(edit, '撤销上次进度'))
    await closeShelf()
    await text(position(kind), progress[kind])
  }
  await checkProgress()
  await shot('03-four-progress')

  await area(p, '足迹')
  const trail = kind => p.locator('.trail-item').filter({ hasText: titles[kind] })
  for (const [kind, label] of Object.entries(progress)) await text(trail(kind).locator('.trail-change'), '→ ' + label)
  assert.equal(await p.locator('.trail-item').count(), 4)
  const recorded = await snapshot(p)
  assert.deepEqual(recorded.logs.map(l => [l.seasonId, l.fromEp, l.toEp]), [[initial.seasons[0].id, 0, 1]])
  assert.equal(recorded.recordEvents.length, 3)
  for (const [kind, number] of Object.entries({ series: 1, novel: 4, manga: 7 })) {
    const events = recorded.recordEvents.filter(e => 'record:' + e.recordId === keys[kind])
    assert.deepEqual(events.map(e => [e.before.number, e.after.number]), [[0, number]])
  }
  await shot('04-trail')
  await trail('novel').locator('.trail-target').click()
  await text(edit.locator('.ms-title'), titles.novel)
  assert.equal(await field(edit, '当前章数').inputValue(), '4')
  assert.equal(await field(edit, '页码').inputValue(), '23')
  await shot('05-trail-detail')

  await button(edit, '关系网').click()
  const g = graph(p)
  await text(g.locator('h1'), titles.novel)
  if (!phone) await button(g, '关系全景').click()
  await button(g, '添加关联').click()
  await picker(g, 'A').selectOption(keys.series)
  await picker(g, 'B').selectOption(keys.novel)
  await g.getByLabel('关系类型').selectOption('adaptation')
  await field(g, '个人依据（选填）').fill(evidence)
  await button(g, '确认添加').click()
  await text(g.locator('.wn-toast'), '已保存个人关联')
  await text(g.locator(phone ? '.wn-mobile .wn-link' : '.wn-card').filter({ hasText: titles.series }), titles.series)
  const linked = await snapshot(p)
  assert.deepEqual(linked.relations.map(r => [r.from, r.to, r.kind, r.evidence]),
    [[keys.series, keys.novel, 'adaptation', evidence]])
  assert.deepEqual({ ...linked, relations: [] }, recorded)
  await shot('06-adaptation')
  await button(g, '关闭作品关系网').click()
  await closeShelf()

  await library()
  await button(p, 'AI 助手').click()
  await text(assistant.locator('.ra-bar'), '已选 3 / 3')
  await button(assistant, '作品关系').click()
  await text(assistant.locator('.ra-answer .ra-fact'), `《${titles.series} · 电视剧》 → 改编自 · 《${titles.novel} · 小说》`)
  await shot('07-assistant-link')
  await button(assistant, '我的进度').click()
  for (const kind of Object.keys(keys)) {
    await text(assistant.locator('article.ra-fact').filter({ hasText: titles[kind] }), progress[kind])
  }
  const day = await assistant.locator('input[type=date]').inputValue()
  await button(assistant, '预览已选 3 项').click()
  await text(assistant.getByRole('group', { name: '计划预览' }), '新增 3 项')
  assert.deepEqual(await snapshot(p), linked, '预览不能写入计划')
  await shot('08-plan-preview')
  await button(assistant, '确认加入计划').click()
  await text(assistant, '已加入 3 项')
  phase = '查看日程'
  await button(assistant, '查看日程').click()
  for (const [kind, key] of Object.entries(keys)) {
    const item = p.locator(`.r7-week-item[data-target="${key}"]`)
    await text(item.locator('.weekly-name'), titles[kind])
    await text(item, progress[kind])
  }
  const saved = await snapshot(p)
  assert.deepEqual(saved.personalPlans.map(plan => [plan.target, plan.day]).sort(), Object.values(keys).map(key => [key, day]).sort())
  assert.deepEqual({ ...saved, personalPlans: [] }, linked)
  await text(p.locator('#weekly-selected'), /日程$/)
  assert.match(await p.locator('.weekly-day[aria-pressed=true]').getAttribute('aria-label'), /3 条日程$/)
  await button(p.locator('.weekly-view'), '我的计划').click()
  await text(p.locator('#weekly-selected'), /计划$/)
  assert.match(await p.locator('.weekly-day[aria-pressed=true]').getAttribute('aria-label'), /3 条计划$/)
  await button(p.locator('.weekly-view'), '我的追更').click()
  await shot('09-schedule')

  phase = '重载'
  await p.reload()
  await library()
  await checkProgress()
  assert.deepEqual(await snapshot(p), saved, '重载后八张业务表必须逐项相同')
  await shot('10-reload')
  const notice = p.locator('.cl-notice').filter({ hasText: '原作品已不在当前筛选中' })
  assert.equal(await notice.count(), 0, '四部作品都在，重载不应误报筛选结果丢失')

  // 双回执互不覆盖还不够：已显示的卡片操作也要完整可点，且两次撤销必须彼此独立。
  phase = '重载后连续快记与分别撤销'
  if (phone) await p.setViewportSize({ width: 360, height: 780 })
  await card('anime').locator('.cl-quick').click()
  await text(position('anime'), '2 集')
  await card('series').locator('.cl-quick').click()
  await text(position('series'), '第2集')
  const animeUndo = button(p.locator('.toast.show'), '撤销')
  const seriesUndo = button(p.locator('.cl-notice'), '撤销')
  await shown(animeUndo)
  await shown(seriesUndo)
  await settled(p)
  const checks = await p.locator('.cl-card-actions .cl-quick').evaluateAll(nodes => nodes.map(el => {
    const r = el.getBoundingClientRect()
    const hit = [r.top + 2, r.top + r.height / 2, r.bottom - 2].every(y =>
      el.contains(document.elementFromPoint(r.left + r.width / 2, y)))
    return { name: el.getAttribute('aria-label'), y: r.top, bottom: r.bottom, hit }
  }))
  assert.equal(checks.length, 4)
  assert(checks.every(item => item.hit), '快记按钮被裁切或遮挡：' + JSON.stringify(checks))
  for (const [undo, title] of [[animeUndo, titles.anime], [seriesUndo, titles.series]]) {
    assert(await undo.evaluate((el, name) => el.ariaDescribedByElements?.some(node => node.textContent.includes(name)), title),
      '撤销没有关联对应作品：' + title)
  }
  const advanced = await snapshot(p)
  const extraLog = advanced.logs.find(log => !saved.logs.some(old => old.id === log.id))
  const extraEvent = advanced.recordEvents.find(event => !saved.recordEvents.some(old => old.id === event.id))
  assert.equal(extraLog?.toEp, 2)
  assert.equal(extraEvent?.after.number, 2)
  await shot('11-independent-undo')
  await animeUndo.click()
  await text(position('anime'), progress.anime)
  await text(position('series'), '第2集')
  const partial = await snapshot(p)
  assert.deepEqual(partial.logs, saved.logs)
  assert.deepEqual(partial.mediaShelf, advanced.mediaShelf)
  assert.deepEqual(partial.recordEvents, advanced.recordEvents)
  assert((await snapshot(p, ['graves'])).graves.some(g => g.id === extraLog.id && g.kind === 'log'))
  await seriesUndo.click()
  await text(p.locator('.cl-notice'), '已撤销')
  await checkProgress()
  const reverted = await snapshot(p)
  assert.deepEqual(reverted.seasons, partial.seasons)
  assert.deepEqual(reverted.logs, saved.logs)
  assert.equal(reverted.recordEvents.length, saved.recordEvents.length + 2)
  assert.equal(reverted.recordEvents.filter(event => event.undoOf === extraEvent.id).length, 1)
  assert.deepEqual(reverted.personalPlans, saved.personalPlans)
  assert.deepEqual(reverted.relations, saved.relations)
  await area(p, '足迹')
  // 导航选中时，重新挂载的足迹仍可能在等待 IndexedDB 的首次投影。
  for (const [kind, label] of Object.entries(progress)) await text(trail(kind).locator('.trail-change'), '→ ' + label)
  assert.equal(await p.locator('.trail-item').count(), 4)
  await shot('12-undo-trail')
  assert.deepEqual([...api].filter(call => call.includes('/search')), [], '手动收录的标题不应被用于后台检索')
}

const browser = await chromium.launch({ args: ['--disable-background-networking', '--disable-component-update',
  '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
try {
  const context = await browser.newContext({ serviceWorkers: 'block',
    viewport: compact ? { width: 320, height: 568 } : phone ? { width: 360, height: 640 } : { width: 1440, height: 960 },
    locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' })
  await isolate(context)
  const page = await context.newPage()
  context.on('page', popup => { errors.push('意外新窗口'); void popup.close() })
  page.on('crash', () => errors.push('页面崩溃'))
  try {
    await walk(page)
    assert.equal(await readFile(join(dist, 'index.html'), 'utf8'), index, 'dist 已变化，请重新验证')
    assert.deepEqual(errors, [])
    console.log('通过：单页空库 → 四媒介 → 足迹 → 详情 → 关系 → 本机助手 → 日程 → 重载')
  } catch (error) {
    await page.screenshot({ path: join(images, 'failed.png'), timeout: 3000 }).catch(() => {})
    if (errors.length) console.error(errors)
    throw error
  } finally {
    console.log('本机拦截 API：', [...api])
    await context.close()
  }
} finally { await browser.close() }
