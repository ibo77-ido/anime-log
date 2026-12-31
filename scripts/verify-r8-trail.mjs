import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { blankPosition } from '../shared/media-shelf.mjs'
import { area, button, category, fixture, gone, layout, seed, settled, shown, snapshot, snapshotTables, text, waitForWrite } from './r7-browser.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = 'http://127.0.0.1:49157'
const index = await readFile('dist/index.html', 'utf8')
const digest = value => createHash('sha256').update(value).digest('hex')
const entry = /src="\/(assets\/index-[\w-]+\.js)"/.exec(index)?.[1]
assert(entry, '需要隔离目录中的生产构建 dist')
await mkdir('output/playwright', { recursive: true })
const images = await mkdtemp('output/playwright/r8-trail-')
const stores = [...snapshotTables, 'graves', 'seasonTrash']
const base = fixture('empty').tables
const stamp = value => Date.parse(value + '+08:00')
const now = stamp('2026-03-01T01:10:00')
const evening = '2026-02-28T', morning = '2026-03-01T'
const yesterday = '2026-02-28', today = '2026-03-01'
const seedAt = stamp('2026-02-20T09:30:00')
const sourceRef = 'bgm:subject:990001'
const original = 'media_tide_first', alternate = 'media_tide_second', legacy = 'media_tide_old'
const book = '风里读到一半的信'
const shelf = (id, kind, title, position, edit = {}) => ({
  id, kind, title, position: { ...blankPosition(kind), ...position }, year: '', author: '', edition: '', sourceRef: '',
  region: '', links: [], linksAt: seedAt, progressAt: seedAt, updatedAt: seedAt, deletedAt: 0, restoredAt: 0, ...edit,
})
function record(row, day) {
  const at = stamp(day)
  base.mediaShelf.push({ ...row, progressAt: at, updatedAt: at })
  base.recordEvents.push({ id: 'fixture_' + row.id, recordId: row.id, before: blankPosition(row.kind),
    after: row.position, occurredAt: at, updatedAt: at })
}
record(shelf(original, 'novel', book, { number: 6, page: 50 }, { author: '章帆', edition: '甲译本', sourceRef }), morning + '00:16:00')
record(shelf(alternate, 'novel', book, { number: 2 }, { author: '章帆', edition: '乙译本', sourceRef }), morning + '00:10:00')
record(shelf('media_tide_series', 'series', '河口实录', { number: 7, seconds: 145 }), evening + '23:55:00')
record(shelf('media_tide_show', 'variety', '山灯茶会', { number: 2 }), evening + '20:00:00')
record(shelf('media_tide_date', 'variety', '窗外有声', { date: '2026-02-21' }), evening + '20:02:00')
record(shelf('media_tide_manga', 'manga', '雾里依稀', { number: 9, page: 30 }), evening + '22:05:00')
base.mediaShelf.push(shelf(legacy, 'novel', '旧库留下的书签', { number: 20, page: 81 }))
base.works.push({ id: 'w_tide', title: '潮汐来临的夜晚', aliases: [], titleOriginal: null, type: 'tv', coverSeed: 'tide',
  coverUrl: '/icon-192.png', bgmId: null, biliSeasonId: null, yearSeason: '2025', createdAt: seedAt, updatedAt: seedAt,
  deletedAt: null, pinned: false })
const animation = { id: 's_tide', workId: 'w_tide', order: 1, label: '第一季', watchedEps: 6, totalEps: 12, airedEps: 11,
  status: 'watching', prevStatus: null, startedAt: seedAt, finishedAt: null, updatedAt: stamp(morning + '00:20:00'),
  lastWatchedAt: stamp(morning + '00:04:00') }
base.seasons.push(animation)
const log = (id, seasonId, fromEp, toEp, occurred, entered = occurred, datePrecision = 'day') => ({
  id, seasonId, fromEp, toEp, source: 'backfill', watchedAt: stamp(occurred), at: stamp(entered), datePrecision,
})
base.logs.push(log('fixture_before_midnight', animation.id, 0, 2, evening + '23:58:00'),
  log('fixture_after_midnight', animation.id, 2, 3, morning + '00:04:00'),
  log('fixture_month', animation.id, 3, 4, '2026-02-01T12:00:00', morning + '00:05:00', 'month'),
  { ...log('fixture_undated_import', animation.id, 4, 6, morning + '00:20:00'), source: 'import', updatedAt: animation.updatedAt })
base.seasonTrash = [{ id: 's_old_tide', workId: animation.workId, title: '岸灯 · 已归档的旧季', deletedAt: stamp(evening + '19:30:00'),
  season: { ...animation, id: 's_old_tide', order: 2, label: '旧季', watchedEps: 2 },
  logs: [log('fixture_archive', 's_old_tide', 0, 2, '2026-02-20T19:00:00')] }]
const equalTables = (a, b, except = []) => {
  for (const store of stores.filter(name => !except.includes(name))) assert.deepEqual(a[store], b[store], store)
}
const stored = (entries, id) => {
  const row = entries.find(item => item.id === id)
  assert(row, '夹具缺少 ' + id)
  return row
}
const metrics = async (trail, expected) => {
  await shown(trail.locator('.trail-metrics'))
  assert.deepEqual(await trail.locator('.trail-metrics > div').evaluateAll(cards => Object.fromEntries(
    cards.map(card => [card.querySelector('span').textContent, Number(card.querySelector('b').textContent)]))), expected)
}
const allMetrics = { 有记录的季或版本: 7, 动画净推进: 4, 动画活跃日: 2, 影视集数位置: 1, 综艺期数位置: 1,
  综艺播出日期: 1, 小说章节位置: 2, 漫画话数位置: 1, 阅读页码位置: 3, 播放位置更新: 1 }
const range = (trail, option) => trail.getByRole('combobox', { name: '时间范围' }).selectOption(option)
const field = (root, name) => root.getByLabel(name, { exact: true })
console.log('构建', entry, digest(index), '截图', images)

async function walk(p, label) {
  const trail = p.getByRole('region', { name: '足迹', exact: true })
  const editor = p.locator('.trail-editor')
  const review = () => button(trail, '回顾').click()
  const list = () => button(trail, '记录').click()
  const item = id => trail.locator(`[data-trail-key="${id}"]`)
  const shot = async (name, locator) => {
    if (locator) await locator.scrollIntoViewIfNeeded()
    await settled(p)
    assert.deepEqual(await layout(p), [])
    await p.screenshot({ path: join(images, label + '-' + name + '.png') })
  }

  await area(p, '足迹')
  await shown(item('log:fixture_after_midnight'))
  await shown(item('log:fixture_before_midnight'))
  await text(item('log:fixture_archive'), '已移除 · 只读')
  await text(trail.locator('.trail-hint').filter({ hasText: '缺少观看日期' }), '1 条动画导入进度')
  await gone(item('log:fixture_undated_import'))
  await text(trail.locator('.trail-gaps'), '1 个版本')
  const initial = await snapshot(p, stores)
  assert.equal(initial.recordEvents.some(event => event.recordId === legacy), false)
  await button(trail, '补记').click()
  const recent = editor.getByRole('group', { name: '最近记录', exact: true })
  assert.equal(await recent.getByRole('button').count(), 3)
  await button(recent, book + ' · 小说 · 甲译本 · 章帆 第6章 · 第50页').click()
  const readingDate = field(editor, '实际阅读日期')
  await readingDate.fill(yesterday)
  await field(editor, '页码').fill('54')
  await field(editor, '查找收藏').fill('乙译本')
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Enter')
  await button(editor, '保留草稿并改选').click()
  await text(editor.locator('.trail-preview'), '乙译本')
  assert.equal(await readingDate.inputValue(), today)
  assert.equal(await field(editor, '第几章').inputValue(), '2')
  await field(editor, '第几章').fill('5')
  await field(editor, '查找收藏').fill('甲译本')
  await p.keyboard.press('Enter')
  await button(editor, '保留草稿并改选').click()
  await text(editor.locator('.trail-preview'), '甲译本')
  assert.equal(await readingDate.inputValue(), yesterday)
  assert.equal(await field(editor, '页码').inputValue(), '54')
  equalTables(await snapshot(p, stores), initial)
  await button(editor, '返回足迹').click()
  await shown(editor.getByRole('group', { name: '未保存的足迹' }))
  await shot('draft-choice')
  await button(editor, '保留草稿并返回').click()
  await button(trail, '继续补记').click()
  await text(editor.locator('.trail-preview'), '甲译本')
  assert.equal(await readingDate.inputValue(), yesterday)
  assert.equal(await field(editor, '页码').inputValue(), '54')
  await button(editor, '确认补记').click()
  const filled = await waitForWrite(p, stores, state => assert.equal(state.recordEvents.length, initial.recordEvents.length + 1))
  equalTables(filled, initial, ['mediaShelf', 'recordEvents'])
  assert.deepEqual(stored(filled.mediaShelf, alternate), stored(initial.mediaShelf, alternate))
  const event = filled.recordEvents.find(event => event.id.startsWith('trail_'))
  assert.deepEqual(event, { ...event, recordId: original, occurredAt: stamp(evening + '12:00:00'), updatedAt: now,
    before: stored(initial.mediaShelf, original).position, after: { ...stored(initial.mediaShelf, original).position, page: 54 } })
  await button(trail, '继续补记').click()
  await text(editor.locator('.trail-preview'), '乙译本')
  assert.equal(await field(editor, '第几章').inputValue(), '5')
  await button(editor, '取消').click()
  await button(editor, '放弃更改').click()
  equalTables(await snapshot(p, stores), filled)
  console.log(label, '成功和取消各一次，离开保留、切换草稿、仅一次写入')

  await range(trail, 'custom')
  await field(trail, '从').fill(yesterday)
  await field(trail, '到').fill(yesterday)
  await shown(item('event:' + event.id))
  await review()
  await metrics(trail, { 有记录的季或版本: 6, 动画净推进: 2, 动画活跃日: 1, 影视集数位置: 1,
    综艺期数位置: 1, 综艺播出日期: 1, 漫画话数位置: 1, 阅读页码位置: 2, 播放位置更新: 1 })
  await text(trail.locator('.trail-hint').filter({ hasText: '当前范围未完整覆盖' }), '1 条')
  await list()
  await item('event:' + event.id).getByRole('button', { name: /^修改发生日期/ }).click()
  await readingDate.fill(today)
  await button(editor, '保存日期').click()
  await text(trail.locator('.trail-notice'), '不在当前时间范围内')
  await gone(item('event:' + event.id))
  const corrected = await snapshot(p, stores)
  equalTables(filled, corrected, ['recordEvents'])
  const fixed = stored(corrected.recordEvents, event.id)
  assert.deepEqual(corrected.recordEvents.filter(e => e.id !== event.id), filled.recordEvents.filter(e => e.id !== event.id))
  assert.deepEqual(fixed, { ...event, occurredAt: now, updatedAt: now + 1, recordedAt: event.updatedAt })
  await button(trail, '关闭提示').click()
  await review()
  const priorDay = { 有记录的季或版本: 5, 动画净推进: 2, 动画活跃日: 1, 影视集数位置: 1,
    综艺期数位置: 1, 综艺播出日期: 1, 漫画话数位置: 1, 阅读页码位置: 1, 播放位置更新: 1 }
  await metrics(trail, priorDay)
  await field(trail, '到').fill(today)
  await field(trail, '从').fill(today)
  await metrics(trail, { 有记录的季或版本: 3, 动画净推进: 1, 动画活跃日: 1, 小说章节位置: 2, 阅读页码位置: 2 })
  await range(trail, 'all')
  await metrics(trail, allMetrics)
  await text(trail.locator('.trail-hint').filter({ hasText: '回收站中的' }), '1 条')
  await shot('review')
  if (label !== 'desk') await shot('review-units', trail.locator('.trail-metrics > div').last())

  await button(p.getByRole('navigation', { name: '入口' }), '设置').click()
  const settings = p.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('tab', { name: '数据', exact: true }).click()
  const [file] = await Promise.all([
    p.waitForEvent('download'),
    button(settings.locator('[aria-label="备份与导出"] [data-workflow-row]').filter({ hasText: '备份文件' }), '导出').click(),
  ])
  const exported = JSON.parse(await readFile(await file.path(), 'utf8'))
  assert.deepEqual(exported.journal.recordEvents, corrected.recordEvents)
  assert.deepEqual(exported.logs, corrected.logs)
  assert.deepEqual(exported.mediaShelf, corrected.mediaShelf)
  assert.equal(exported.logs.some(log => log.id === 'fixture_archive'), false)
  await p.keyboard.press('Escape')
  await gone(settings)
  await p.reload()
  await area(p, '足迹')
  await metrics(trail, allMetrics)
  equalTables(await snapshot(p, stores), corrected)
  console.log(label, '跨午夜、按位置计次、下载 JSON、刷新逐表一致')

  await list()
  const coarse = item('log:fixture_month')
  await coarse.getByRole('button', { name: /^修改发生日期/ }).click()
  assert.equal(await editor.locator('input[type=month]').inputValue(), '2026-02')
  await button(editor, '日').click()
  await editor.locator('input[type=date]').fill(yesterday)
  await button(editor, '保存日期').click()
  const receipt = trail.locator('.trail-notice').filter({ hasText: '日期已改至' })
  await button(receipt, '撤销').click()
  await text(trail.locator('.trail-notice'), '已恢复到 2026 年 2 月')
  const precise = await snapshot(p, stores)
  equalTables(precise, corrected, ['logs', 'seasons'])
  const beforeLog = stored(corrected.logs, 'fixture_month'), afterLog = stored(precise.logs, 'fixture_month')
  assert(afterLog.updatedAt > now)
  assert.deepEqual(afterLog, { ...beforeLog, updatedAt: afterLog.updatedAt })
  assert.equal(precise.seasons[0].watchedEps, 6)

  await item('event:' + event.id).getByRole('button', { name: /^更多操作/ }).click()
  await button(item('event:' + event.id), '撤销进度').click()
  await button(editor, '确认撤销').click()
  await gone(item('event:' + event.id))
  const undone = await snapshot(p, stores)
  equalTables(undone, precise, ['mediaShelf', 'recordEvents'])
  assert.equal(undone.recordEvents.length, precise.recordEvents.length + 1)
  assert.equal(undone.recordEvents.filter(e => e.undoOf === event.id).length, 1)
  assert.deepEqual(stored(undone.mediaShelf, original).position, stored(initial.mediaShelf, original).position)
  await review()
  await metrics(trail, { ...allMetrics, 阅读页码位置: 2 })
  await list()
  await item('event:fixture_' + alternate).locator('.trail-target').click()
  const panel = p.locator('.ms-editor')
  await panel.locator('summary').filter({ hasText: '管理收藏' }).click()
  await button(panel, '移到已移除').click()
  await gone(panel)
  await text(item('event:fixture_' + alternate), '已移除 · 只读')
  const removed = await snapshot(p, stores)
  equalTables(removed, undone, ['mediaShelf'])
  assert(stored(removed.mediaShelf, alternate).deletedAt > 0)
  await area(p, '作品库')
  await category(p, '小说')
  await p.getByRole('button', { name: /^筛选和排序/ }).click()
  await button(p, '书架回收站').click()
  await button(p, '完成').click()
  const tomb = p.locator(`.cl-card[data-group="record:${alternate}"]`)
  await tomb.getByRole('button', { name: /^恢复 · .*乙译本/ }).click()
  const restored = await waitForWrite(p, stores, state => {
    const row = stored(state.mediaShelf, alternate)
    assert(row.restoredAt > row.deletedAt)
  })
  equalTables(restored, removed, ['mediaShelf'])
  assert.deepEqual(stored(restored.mediaShelf, alternate).position, stored(initial.mediaShelf, alternate).position)
  await area(p, '足迹')
  await shown(item('event:fixture_' + alternate).getByRole('button', { name: /^修改发生日期/ }))
  await shot('restored', item('event:fixture_' + alternate))
  console.log(label, '撤销原精度、跨日撤销、移除和恢复同版')
}

const browser = await chromium.launch({ args: ['--disable-background-networking', '--disable-sync'] })
try {
  console.log('Chromium', browser.version())
  for (const [label, width, height] of [['small', 320, 568], ['phone', 360, 780], ['desk', 1440, 960]]) {
    const errors = []
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600,
      timezoneId: 'Asia/Shanghai', locale: 'zh-CN', colorScheme: label === 'desk' ? 'light' : 'dark',
      reducedMotion: 'reduce', serviceWorkers: 'block', acceptDownloads: true })
    try {
      await context.routeWebSocket('**/*', ws => { errors.push('意外 WebSocket'); return ws.close() })
      await context.route('**/*', async route => {
        const { origin: host, pathname } = new URL(route.request().url())
        if (host === origin) {
          if (pathname === '/__r7_seed__') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>R8</title>' })
          if (pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, items: [], days: [], results: [] } })
          if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8',
            body: index.replace(/<link\b[^>]*rel="(?:dns-prefetch|preconnect)"[^>]*>/gi, '') })
          if (/^\/(?:assets\/[\w.-]+|[\w-]+\.(?:png|webmanifest|svg|ico))$/.test(pathname)) {
            return route.fulfill({ path: join('dist', pathname.slice(1)) })
          }
        }
        errors.push('意外请求 ' + route.request().method() + ' ' + pathname)
        return route.abort('blockedbyclient')
      })
      const p = await context.newPage()
      p.setDefaultTimeout(6500)
      p.on('pageerror', error => errors.push(error.message))
      await p.clock.setFixedTime(now)
      await seed(p, origin, { tables: base, version: 9, cache: [] })
      await p.goto(origin)
      try { await walk(p, label) } catch (error) {
        await p.screenshot({ path: join(images, label + '-failed.png') })
        throw error
      }
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  }
  assert.equal(digest(await readFile('dist/index.html', 'utf8')), digest(index))
} finally { await browser.close() }
