// Node 24，读取当前构建。全部页面请求在浏览器内拦截，不访问真实平台、服务或资料。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { area, button, byId, category, fixture, gone, layout, row, seed, settled, shown, snapshot, snapshotTables, text, waitForWrite } from './r7-browser.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const dist = resolve(process.env.R7_DIST || 'dist')
const index = await readFile(join(dist, 'index.html'), 'utf8')
const assets = index.match(/src="\/(assets\/index-[\w-]+\.js)"/)?.[1]
assert(assets, '需要番账的生产构建')
const root = resolve('output/playwright')
await mkdir(root, { recursive: true })
const output = await mkdtemp(join(root, 'r8-calendar-'))
console.log(output, assets, createHash('sha256').update(index).digest('hex'))

const origin = 'http://127.0.0.1:49152'
const day = '2026-12-30'
const now = Date.parse(day + 'T12:00:00+08:00')
const tables = [...snapshotTables, 'graves']
const first = state => byId(state.seasons, 's_first')
const second = state => byId(state.seasons, 's_second')
const read = p => snapshot(p, tables)
const at = (p, episode) => waitForWrite(p, tables, state => assert.equal(first(state).watchedEps, episode))
const target = 'season:s_first'

function sample(ending) {
  const data = fixture('covered')
  data.version = 9
  const t = data.tables
  t.works = [byId(t.works, 'w_story')]
  const s1 = { ...first(t), label: '第一季', watchedEps: 7, airedEps: 8, totalEps: ending ? 8 : 12,
    source: 'bili', sourceId: 8194, sourceTitle: '行灯记 第一季' }
  const s2 = { ...second(t), label: '第二季', order: 3, sourceTitle: '行灯记 第二季', airingWeekday: null }
  const sp = { ...s2, id: 's_extra', order: 2, kind: 'extra', label: 'SP', sourceTitle: '行灯记 SP' }
  t.seasons = [s1, sp, s2]
  t.logs = [{ ...byId(t.logs, 'l_first'), toEp: 7 }]
  for (const r of [...t.works, ...t.seasons, ...t.logs]) {
    for (const k of ['at', 'watchedAt', 'lastWatchedAt', 'startedAt', 'updatedAt', 'createdAt', 'syncedAt']) {
      if (r[k]) r[k] = now - (k === 'syncedAt' ? 60000 : 86400000)
    }
  }
  t.personalPlans = [{ id: 'plan_first', target, day, updatedAt: now - 1800000 }]
  if (!ending) {
    // 同名的另一季只有个人提醒，不能借用第一季已播数。
    s2.airingWeekday = 3
    s2.airedEps = null
    for (const id of ['old', 'movie', 'doc', 'show']) {
      const item = byId(t.mediaShelf, 'media_test_' + id)
      if (id === 'show') item.position.number = 0
      t.personalPlans.push({ id: 'plan_' + id, target: 'record:' + item.id, day: '2027-01-03', updatedAt: now - 1800000 })
    }
  }
  return data
}

async function run(browser, mode, width, height, zone) {
  const ending = mode !== 'agenda'
  const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', locale: 'zh-CN',
    timezoneId: zone, reducedMotion: 'reduce', colorScheme: width < 600 ? 'dark' : 'light' })
  const errors = [], api = new Set(), links = []
  const release = { seasonId: 8194, episodeId: 81948, title: '行灯记', date: day, time: '11:00',
    at: now - 3600000, episode: '第 8 集', published: true, delayed: false, cover: null, delayReason: '' }
  ctx.setDefaultTimeout(6500)
  ctx.on('weberror', event => errors.push(String(event.error())))
  await ctx.routeWebSocket('**/*', ws => { errors.push('意外的 WebSocket'); return ws.close() })
  await ctx.route('**/*', async route => {
    const request = route.request()
    const { origin: host, pathname } = new URL(request.url())
    if (host === origin && request.method() === 'GET') {
      if (pathname === '/__r7_seed__') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
      if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: index.replace(/<link\b[^>]*rel="(?:dns-prefetch|preconnect)"[^>]*>/gi, '') })
      if (/^\/(?:assets\/[\w.-]+|[\w.-]+\.(?:png|webmanifest|svg|ico))$/.test(pathname)) {
        return route.fulfill({ path: join(dist, pathname.slice(1)) })
      }
      if (pathname.startsWith('/api/')) {
        api.add(pathname)
        if (pathname === '/api/assistant/status') return route.fulfill({ json: { ok: true, configured: false, modelUsage: false } })
        if (/assistant|model|search/.test(pathname)) errors.push('意外接口 ' + pathname)
        if (pathname === '/api/bili/timeline') return route.fulfill({ json: { ok: true, dates: [day], fetchedAt: now,
          items: [{ ...release, key: 'first' }, { ...release, key: 'duplicate' }] } })
        return route.fulfill({ json: { ok: true, days: [], items: [], results: [] } })
      }
    }
    if (host === 'https://www.bilibili.com' && request.isNavigationRequest() && /^\/bangumi\/play\/(?:ep81948|ss8194)$/.test(pathname)) {
      links.push(pathname)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Mock platform</title>' })
    }
    errors.push('意外请求已阻止 ' + (host === origin ? pathname : host))
    return route.abort('blockedbyclient')
  })
  const p = await ctx.newPage()
  const prefix = mode + '-' + width
  const path = name => join(output, prefix + '-' + name)
  const shot = async name => {
    await settled(p)
    await p.screenshot({ path: path(name + '.png') })
    await writeFile(path(name + '.json'), JSON.stringify(await read(p), null, 2))
    assert.deepEqual(await layout(p), [])
    assert.deepEqual(errors, [])
    console.log('通过', prefix, name)
  }
  try {
    await p.clock.install({ time: new Date(now) })
    await seed(p, origin, sample(ending))
    await p.goto(origin)
    await shown(p.locator('.r7-nav'))
    const original = await read(p)
    const week = p.locator('.r7-week')
    const card = week.locator('.r7-week-item[data-target="season:s_first"]')
    const toast = p.locator('.toast.show')
    const next = button(toast, '开始第二季')
    const undo = button(toast, '撤销')
    const advance = card.locator('.weekly-advance')
    async function agenda(count, plans = false) {
      await button(week, plans ? '我的计划' : '我的追更').click()
      await text(card, '计划')
      await text(card, '已更新')
      await text(card, '待看 ' + count + ' 集')
      assert.equal(await card.count(), 1)
      assert.equal(await card.locator('.r7-week-fact').count(), 1)
      await shown(week.getByRole('button', { name: plans ? /^周三，今天，.*1 条计划$/ : /^周三，今天，.*2 条日程$/ }))
      if (!plans) await text(week.locator('[data-target="season:s_second"]'), '已播待核实')
    }
    async function setting(initial) {
      await button(p.locator('.r7-nav'), '设置').click()
      const modal = p.getByRole('dialog', { name: '设置', exact: true })
      await modal.getByRole('tab', { name: '数据', exact: true }).click()
      const toggle = modal.getByRole('checkbox', { name: '试用手动接续' })
      assert.equal(await toggle.isChecked(), initial)
      await toggle.focus()
      await toggle.press('Space')
      assert.equal(await toggle.isChecked(), !initial)
      await shot(initial ? 'disabled' : 'enabled')
      await button(modal, '关闭设置').click()
      await gone(modal)
    }
    async function secondWindow(update) {
      const peer = await ctx.newPage()
      try {
        await peer.goto(origin + '/__r7_seed__')
        await peer.evaluate(async ({ update, now }) => {
          const request = op => new Promise((resolve, reject) => {
            op.onsuccess = () => resolve(op.result)
            op.onerror = () => reject(op.error)
          })
          const db = await request(indexedDB.open('anime-log'))
          try {
            const tx = db.transaction(['seasons', 'works', 'logs'], 'readwrite')
            const seasons = tx.objectStore('seasons')
            const record = await request(seasons.get(update ? 's_first' : 's_second'))
            const time = now + 90000
            if (update) {
              const works = tx.objectStore('works')
              const work = await request(works.get(record.workId))
              works.put({ ...work, updatedAt: time })
              tx.objectStore('logs').add({ id: 'l_peer', seasonId: record.id, fromEp: 8, toEp: 9,
                at: time, watchedAt: time, updatedAt: time, source: 'tap', datePrecision: 'day' })
              seasons.put({ ...record, updatedAt: time, progressAt: time, lastWatchedAt: time, airedEps: 9, watchedEps: 9 })
            } else seasons.put({ ...record, updatedAt: time })
            await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
          } finally { db.close() }
        }, { update, now })
      } finally { await peer.close() }
      return read(p)
    }

    if (!ending) {
      await area(p, '日程')
      await agenda(1)
      await shot('release')
      await agenda(1, true)
      await card.locator('.weekly-name').click()
      const details = week.locator('dialog[open]')
      await text(details, '已看 7 集 · 已播 8 集 · 待看 1 集')
      const [platform] = await Promise.all([ctx.waitForEvent('page'), details.getByRole('link', { name: '打开 B 站', exact: true }).click()])
      await platform.waitForLoadState()
      assert.equal(await platform.title(), 'Mock platform')
      await platform.close()
      assert.equal(links.length, 1)
      await p.keyboard.press('Escape')
      assert.deepEqual(await read(p), original)
      await advance.dblclick()
      const saved = await at(p, 8)
      assert.equal(saved.logs.length, 2)
      const logged = saved.logs.find(log => log.fromEp === 7 && log.toEp === 8)
      assert(logged)
      assert.deepEqual(saved.personalPlans, original.personalPlans)
      await agenda(0, true)
      await agenda(0)
      await undo.click()
      const undone = await at(p, 7)
      assert.deepEqual(undone.logs, original.logs)
      assert.deepEqual(undone.personalPlans, original.personalPlans)
      assert.equal(byId(undone.graves, logged.id).kind, 'log')
      await agenda(1)
      await advance.click()
      await at(p, 8)
      await shown(undo)
      const updated = await secondWindow(true)
      await undo.click()
      await text(toast, '该进度已改变')
      assert.equal(first(updated).watchedEps, 9)
      assert.deepEqual(await read(p), updated)
      await shot('stale-undo')
      await gone(toast)
      await area(p, '足迹')
      await shown(p.locator('.trail-change').filter({ hasText: '7 → 8 集' }))
      await shown(p.locator('.trail-change').filter({ hasText: '8 → 9 集' }))
      const localDay = await p.evaluate(time => new Intl.DateTimeFormat('sv-SE').format(time), logged.watchedAt)
      assert.equal(localDay, zone === 'Asia/Shanghai' ? day : '2026-12-29')
      await text(p.locator('.trail-date').first(), '今天 · ' + localDay)
      await shot('trail-' + localDay)
      await area(p, '日程')
      await button(week, '我的计划').click()
      await week.locator('.weekly-day').nth(6).click()
      await text(week.locator('#weekly-selected'), '2027年1月3日')
      for (const [id, unit] of [['show', '2024-09-18'], ['movie', '未开始'], ['doc', '第2集'], ['old', '第6章']]) {
        const entry = week.locator('[data-target="record:media_test_' + id + '"]')
        await text(entry, unit)
        if (id === 'show' || id === 'movie') assert.doesNotMatch(await entry.innerText(), /第\d+集|待看 \d+ 集/)
      }
      await shot('year-boundary')
    } else if (mode === 'assistant') {
      await setting(false)
      await category(p, '动画')
      await button(p.locator('.r7-nav'), 'AI 助手').click()
      const assistant = p.locator('.assistant-dialog[open]')
      const field = assistant.getByRole('textbox', { name: '发给番账 AI 助手' })
      const ask = async () => {
        await field.fill('行灯记第一季帮我加看一集')
        await button(assistant, '发送').click()
        await text(assistant, '由你决定是否开始下一季')
        await shown(button(assistant, '确认修改'))
      }
      await ask()
      await shot('preview')
      await button(assistant, '取消').click()
      await text(assistant, '已取消修改')
      assert.deepEqual(await read(p), original)
      await ask()
      await button(assistant, '确认修改').click()
      await at(p, 8)
      const start = button(assistant, '开始第二季')
      await shown(start)
      const done = await read(p)
      assert.deepEqual(second(done), second(original))
      await shot('offer')
      await start.click()
      await text(assistant, '未记集数')
      const started = await read(p)
      assert.equal(second(started).status, 'watching')
      assert.equal(second(started).watchedEps, 0)
      assert.deepEqual(started.logs, done.logs)
      await button(assistant, '撤销记集').click()
      const undone = await at(p, 7)
      assert.deepEqual(second(undone), second(started))
      assert.deepEqual(undone.logs, original.logs)
      await shot('undone')
    } else {
      if (mode !== 'auto') {
        await setting(false)
        await p.reload()
      }
      assert.deepEqual(await read(p), original)
      if (mode === 'calendar') {
        await area(p, '日程')
        await text(card, '计划')
        await advance.click()
      } else {
        await category(p, '动画')
        const item = row(p, 's_first')
        if (mode === 'detail') {
          await item.locator('.title').click()
          await p.locator('.prog-btns .step-btn.plus:visible').click()
        } else await button(item, '记录一集，当前 7').click()
      }
      await at(p, 8)
      await text(toast, mode === 'auto' ? '已转到在追' : '「第一季」已看完')
      const done = await read(p)
      assert.equal(first(done).status, 'done')
      assert.equal(done.logs.length, 2)
      assert.deepEqual(byId(done.seasons, 's_extra'), byId(original.seasons, 's_extra'))
      assert.equal(second(done).watchedEps, 0)
      assert.deepEqual(done.personalPlans, original.personalPlans)
      if (mode === 'auto') {
        assert.equal(second(done).status, 'watching')
        await shot('automatic')
        await undo.click()
        assert.equal(second(await at(p, 7)).status, 'wish')
      } else {
        assert.deepEqual(second(done), second(original))
        await shown(next)
        await shot('offer')
        if (mode === 'calendar') {
          await button(toast, '暂不').click()
          await text(toast, '暂不接续')
          assert.deepEqual(await read(p), done)
          await undo.click()
          assert.deepEqual(second(await at(p, 7)), second(original))
        } else if (mode === 'detail') {
          const changed = await secondWindow(false)
          await next.click()
          await text(toast, '接续条件已变化')
          assert.deepEqual(await read(p), changed)
          await shot('refused')
        } else {
          await next.focus()
          await next.press('Enter')
          await text(toast, '未记集数')
          const started = await read(p)
          assert.equal(second(started).status, 'watching')
          const { updatedAt, progressAt } = second(started)
          assert.deepEqual(started, { ...done, seasons: done.seasons.map(s => s.id === 's_second'
            ? { ...s, status: 'watching', updatedAt, progressAt } : s) })
          await shot('started')
          await undo.click()
          const reversed = await at(p, 7)
          assert.deepEqual(second(reversed), second(started))
          assert.deepEqual(reversed.logs, original.logs)
          await setting(true)
          assert.deepEqual(await read(p), reversed)
        }
      }
    }
    const beforeReload = await read(p)
    for (const name of ['mediaShelf', 'recordEvents', 'personalPlans', 'relations', 'recordStates']) assert.deepEqual(beforeReload[name], original[name])
    await p.reload()
    await shown(p.locator('.r7-nav'))
    await settled(p)
    assert.deepEqual(await read(p), beforeReload)
    await shot('reloaded')
  } catch (error) {
    await p.screenshot({ path: path('failed.png') })
    console.error(prefix, errors)
    throw error
  } finally {
    console.log('模拟接口', [...api])
    await ctx.close()
  }
}

const browser = await chromium.launch({ args: ['--disable-background-networking', '--disable-component-update',
  '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
try {
  const cases = [['agenda', 320, 568, 'America/Los_Angeles'], ['agenda', 1440, 960], ['auto', 1366, 768],
    ['calendar', 360, 640], ['detail', 390, 844], ['quick', 360, 780], ['quick', 1440, 960], ['assistant', 1366, 768]]
  const selected = cases.filter(([name]) => !process.argv[2] || process.argv[2] === name)
  assert(selected.length)
  for (const [name, width, height, zone = 'Asia/Shanghai'] of selected) await run(browser, name, width, height, zone)
  assert.equal(await readFile(join(dist, 'index.html'), 'utf8'), index)
  console.log('通过', selected.length, '个隔离场景，重载九表一致')
} finally { await browser.close() }
