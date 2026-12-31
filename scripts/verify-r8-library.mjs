// 复用隔离夹具，页面走真实按钮，业务表直接按 IndexedDB 主键顺序比较。
import assert from 'node:assert/strict'
import {
  area, button, card, category, gone, main, original, record, scenario, settled,
  firstScreen, fixture, live, shown, snapshot, snapshotTables, text, waitForWrite,
} from './r7-browser.mjs'

const books = [original, record('new')]
const ledger = p => snapshot(p, [...snapshotTables, 'graves'])
const focused = async locator => {
  await shown(locator)
  assert(await locator.evaluate(el => document.activeElement === el), '未回到原控件 ' + locator)
}

scenario('R804-batch', 'network', async ({ p, step, shot }) => {
  await category(p, '小说')
  const before = await ledger(p)
  await step('勾选同书两版，切页，浏览器返回，再切分类', '两个勾选和未提交的意愿保留，取消后九表不变', async () => {
    await button(p, '筛选和排序').click()
    await button(p, '批量改意愿').click()
    for (const key of books) await card(p, key).locator('.cl-quick').click()
    const select = p.getByRole('combobox', { name: '改为收藏意愿' })
    await select.selectOption('hold')
    await area(p, '足迹')
    await p.goBack()
    await shown(card(p, original))
    for (const key of books) assert.equal(await card(p, key).getAttribute('data-selected'), 'true', key)
    assert.equal(await select.inputValue(), 'hold')
    await category(p, '影视')
    await category(p, '小说')
    await text(p.locator('.cl-toolbar'), '已选 2 版')
    await shot('selection')
    await button(p.locator('.cl-toolbar'), '取消').click()
    await gone(select)
    assert.deepEqual(await ledger(p), before)
  })
})

const unchanged = (before, after, except) => {
  for (const name of Object.keys(before)) if (!except.includes(name)) assert.deepEqual(after[name], before[name], name)
}
const position = (data, key) => data.mediaShelf.find(row => 'record:' + row.id === key).position.number
const summary = (p, key) => card(p, key).locator('.cl-summary')
const preview = p => p.locator('.cl-preview[data-target]')
const wide = { width: 1440, height: 960 }
async function hits(locator, count) {
  const checks = await locator.evaluateAll(buttons => buttons.map(el => {
    const box = el.getBoundingClientRect()
    const points = [box.top + 2, box.top + box.height / 2, box.bottom - 2]
    return { name: el.getAttribute('aria-label') || el.textContent, y: box.y, height: box.height,
      hit: points.map(y => el.contains(document.elementFromPoint(box.left + box.width / 2, y))) }
  }))
  assert.equal(checks.length, count)
  assert(checks.every(c => c.height >= 44 && c.hit.every(Boolean)), JSON.stringify(checks))
  return checks
}

scenario('R804-editions', 'network', async ({ p, step, shot }) => {
  await p.setViewportSize(wide)
  await category(p, '全部')
  await shown(card(p, original))
  const before = await ledger(p)
  const detail = preview(p)
  const old = summary(p, original)
  const current = summary(p, books[1])
  await step('双列切到列表详情，键盘选同名旧译本并进入阅读平台选择', '右栏显示旧译本第 6 章，不抢焦点。关闭平台后九表不变', async () => {
    assert.equal(await detail.count(), 0)
    await button(p, '切为列表详情').click()
    await old.focus()
    await p.keyboard.press('Enter')
    await text(detail, '第6章')
    await text(detail, '旧译本')
    await focused(old)
    await p.keyboard.press('ArrowRight')
    await focused(button(detail, '返回列表'))
    await shot('desktop')
    await button(detail, '去哪读').click()
    const platforms = p.getByRole('dialog', { name: '去哪读' })
    await text(platforms, '旧译本')
    await text(platforms, '柳序')
    await shot('platform')
    await p.keyboard.press('Escape')
    await gone(platforms)
    await focused(button(detail, '去哪读'))
    await button(p, 'AI 助手').click()
    const assistant = p.locator('.ra')
    await text(assistant.locator('.ra-bar'), '已选 1 / 1')
    await assistant.locator('.ra-scope summary').click()
    await text(assistant.locator('.ra-list label'), '旧译本')
    assert.equal(await assistant.locator('.ra-list label').count(), 1)
    await shot('scope')
    await p.keyboard.press('Escape')
    await gone(assistant)
    await text(detail, '旧译本')
    assert.deepEqual(await ledger(p), before)
  })
  await step('切到第 2 章的新译本，窄窗下编辑并改宽，确认后返回', '保留未提交草稿，保存仅新增新译本一件事件，旧版仍为第 6 章', async () => {
    await current.click()
    await text(detail, '新译本')
    await text(detail, '第2章')
    await p.setViewportSize({ width: 390, height: 844 })
    await gone(current)
    await focused(button(detail, '返回列表'))
    await shot('single')
    await button(detail, '更新记录').click()
    const editor = p.locator('.ms-editor')
    const chapter = editor.getByLabel('当前章数')
    await chapter.fill('3')
    await p.setViewportSize(wide)
    await shown(current)
    assert.equal(await chapter.inputValue(), '3')
    assert.deepEqual(await ledger(p), before)
    await button(editor, '保存进度').click()
    await waitForWrite(p, ['mediaShelf'], data => assert.equal(position(data, books[1]), 3))
    await p.keyboard.press('Escape')
    await gone(editor)
    await text(detail, '第3章')
    await focused(button(detail, '更新记录'))
    const saved = await ledger(p)
    unchanged(before, saved, ['mediaShelf', 'recordEvents'])
    const others = data => data.mediaShelf.filter(row => 'record:' + row.id !== books[1])
    assert.deepEqual(others(saved), others(before))
    assert.equal(position(saved, original), 6)
    assert.equal(saved.recordEvents.length, before.recordEvents.length + 1)
    const event = saved.recordEvents.find(e => !before.recordEvents.some(prev => prev.id === e.id))
    assert.equal('record:' + event.recordId, books[1])
    assert.equal(event.before.number, 2)
    assert.equal(event.after.number, 3)
    await shot('edited')
    await p.setViewportSize({ width: 320, height: 568 })
    await gone(current)
    await shot('small-detail')
    await hits(button(detail, '去哪读'), 1)
    await p.goBack()
    await gone(detail)
    await focused(current)
    await p.setViewportSize(wide)
    await shown(button(p, '退出列表详情'))
    await button(p, '退出列表详情').click()
    await gone(p.locator('.cl-preview'))
    await p.reload()
    await text(current, '第3章')
    await text(old, '第6章')
    assert.deepEqual(await ledger(p), saved)
    return { chapter: [position(saved, original), position(saved, books[1])], events: saved.recordEvents.length }
  })
}, 1440, 'light', 'reduce')

scenario('R804-thousand', 'thousand', async ({ p, step, shot }) => {
  await category(p, '全部')
  const before = await ledger(p)
  const detail = preview(p)
  await step('千季第二批切墙、并排、后退、切页与 Esc', '按 ID 及原控件返回第二批，不写九表', async () => {
    await text(p.locator('.cl-count'), /1000 部\s*\/\s*1000 季/)
    await p.locator('.cl-more').click()
    const anchor = summary(p, 'work:w_long_58')
    await anchor.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await anchor.focus()
    await button(p, '切为封面墙').click()
    await shown(p.locator('.cl-wall'))
    await shot('wall')
    const hit = () => anchor.evaluate(el => {
      const b = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
    })
    assert(await hit(), '切墙后原卡未命中')
    await button(p, '切为列表详情').click()
    assert(await hit(), '切详情后原卡未命中')
    await anchor.click()
    await text(detail, '远航 58')
    await focused(anchor)
    const y = (await anchor.boundingBox()).y
    await p.setViewportSize({ width: 720, height: 480 })
    await gone(anchor)
    await shot('half-viewport')
    await hits(button(detail, '去哪看'), 1)
    await hits(button(detail, '更新记录'), 1)
    await p.setViewportSize({ width: 1366, height: 768 })
    await shown(anchor)
    await text(detail, '远航 58')
    await button(detail, '返回列表').click()
    await focused(anchor)
    assert(Math.abs(y - (await anchor.boundingBox()).y) <= 2, '宽窄往返后锚点发生偏移')
    await p.keyboard.press('Enter')
    await shown(detail)
    await area(p, '足迹')
    await p.goBack()
    await text(detail, '远航 58')
    await settled(p)
    await focused(anchor)
    const returned = (await anchor.boundingBox()).y
    assert(Math.abs(y - returned) <= 2, '切页后锚点偏移 ' + (returned - y))
    await shot('split')
    await p.keyboard.press('Escape')
    await gone(detail)
    await focused(anchor)
    await p.keyboard.press('Enter')
    await shown(detail)
    await p.setViewportSize({ width: 360, height: 640 })
    await gone(anchor)
    await shot('narrow')
    await hits(button(detail, '去哪看'), 1)
    await p.keyboard.press('Escape')
    await gone(detail)
    await focused(anchor)
    assert(await hit(), '窄窗返回后原卡未命中')
    await button(p, '搜索作品库').click()
    await p.locator('.cl-search input').fill('最后一班')
    const long = summary(p, 'work:w_long_1000')
    await long.click()
    await text(detail, '从暮色开往山谷深处'.repeat(8))
    await shot('long')
    await p.keyboard.press('Escape')
    await focused(long)
    assert.equal(await p.locator('.cl-search input').inputValue(), '最后一班')
    await shot('long-list')
    assert.deepEqual(await ledger(p), before)
    return { y, returned, seasonCount: before.seasons.length }
  })
}, 1366, 'dark', 'reduce')

scenario('R804-season', 'network', async ({ p, step, shot }) => {
  await category(p, '全部')
  const key = 'work:w_story'
  const story = card(p, key)
  const select = story.locator('select')
  const detail = preview(p)
  await step('选季后切页再返回，直接记一集', '右栏和左列指向同一季，另一季、书架、计划和关系保持原值', async () => {
    const before = await ledger(p)
    await button(p, '切为列表详情').click()
    await select.focus()
    await p.keyboard.press('End')
    await text(detail, '第 2 季')
    assert.equal(await detail.getAttribute('data-target'), 'season:s_second')
    await p.keyboard.press('Home')
    await text(detail, '第 1 季')
    await focused(select)
    const y = (await select.boundingBox()).y
    await area(p, '足迹')
    await p.goBack()
    await text(detail, '第 1 季')
    assert.equal(await select.inputValue(), 'season:s_first')
    await focused(select)
    assert(Math.abs(y - (await select.boundingBox()).y) <= 2, '选季返回后位置变化')
    const bump = story.locator('.cl-quick')
    await text(bump, '+1 集')
    await bump.click()
    await text(detail, '9 / 12 集')
    await text(story, '9 / 12 集')
    const advanced = await ledger(p)
    unchanged(before, advanced, ['works', 'seasons', 'logs'])
    assert.equal(advanced.logs.length, before.logs.length + 1)
    const others = data => data.seasons.filter(row => row.id !== 's_first')
    assert.deepEqual(others(advanced), others(before))
    assert.equal(advanced.logs.find(log => !before.logs.some(old => old.id === log.id)).seasonId, 's_first')
    await shot('one-click')
    await button(p.locator('.toast.show'), '撤销').click()
    await text(detail, '8 / 12 集')
    await text(story, '8 / 12 集')
    assert.deepEqual((await ledger(p)).logs, before.logs)
  })
}, 1366, 'light', 'reduce')

// 在运行器已经播种的隔离库中追加测试版本及计划，另用独立连接模拟外部更新。
async function externalWrite(p, changes, method = 'add') {
  await p.evaluate(async ({ changes, method }) => {
    const request = indexedDB.open('anime-log')
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const transaction = db.transaction(Object.keys(changes), 'readwrite')
      for (const [table, rows] of Object.entries(changes)) {
        for (const row of rows) transaction.objectStore(table)[method](row)
      }
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve
        transaction.onabort = () => reject(transaction.error)
      })
    } finally { db.close() }
  }, { changes, method })
}

scenario('R804-quick', 'anime', async ({ p, step, shot }) => {
  const animeKey = 'work:w_solo'
  const quick = key => card(p, key).locator('.cl-quick')
  const animeUndo = button(p.locator('.toast.show'), '撤销')
  const seriesUndo = button(p.locator('.cl-notice'), '撤销')
  const watched = data => data.seasons.find(row => row.id === 's_solo').watchedEps
  const updatedAt = Date.now()
  const { mediaShelf } = fixture('network').tables
  await externalWrite(p, {
    mediaShelf: mediaShelf.filter(r => [live, original].includes('record:' + r.id)),
    personalPlans: [{ id: 'plan_1', target: live, day: '2027-01-02', updatedAt }],
    relations: [{ id: 'edge_1', from: live, kind: 'adaptation', to: original, source: 'user', status: 'confirmed', evidence: '合成改编关系', updatedAt }],
  })
  await p.reload()
  await category(p, '全部')
  await shown(quick(live))
  const before = await ledger(p)
  await step('短屏续看与重载折叠', '首屏至少两条完整可操作记录，折叠重载后保留，业务表不变', async () => {
    const counts = []
    for (const [width, height] of [[320, 568], [360, 640]]) {
      await p.setViewportSize({ width, height })
      await text(p.locator('.cl-resume'), '第6章')
      counts.push(await firstScreen(p, 2, '.cl-card', '.cl-quick'))
      await shot('first-' + width)
    }
    await button(p, '收起继续上次').click()
    await p.reload()
    await button(p, '展开继续上次').click()
    await text(p.locator('.cl-resume'), '旧译本')
    assert.deepEqual(await ledger(p), before)
    return counts
  })
  await step('动画一击 +1 后剧集一击 +1，分别撤销后重载', '360×780 四个按钮上中下 12 点均命中，两笔撤销和九表对账正确', async () => {
    await p.setViewportSize({ width: 360, height: 780 })
    await quick(animeKey).click()
    await shown(animeUndo)
    await quick(live).click()
    await shown(seriesUndo)
    await settled(p)
    const checks = await hits(p.locator('.cl-card-actions .cl-quick'), 4)
    await firstScreen(p, 4, '.cl-card', '.cl-quick')
    for (const [undo, name] of [[animeUndo, '渡口'], [seriesUndo, '灯市实录']]) {
      await hits(undo, 1)
      assert(await undo.evaluate((el, name) => el.ariaDescribedByElements?.some(n => n.textContent.includes(name)), name))
    }
    const advanced = await ledger(p)
    assert.equal(watched(advanced), 5)
    assert.equal(position(advanced, live), 8)
    unchanged(before, advanced, ['seasons', 'works', 'logs', 'mediaShelf', 'recordEvents'])
    const event = advanced.recordEvents[0]
    assert.equal('record:' + event.recordId, live)
    const log = advanced.logs.find(e => !before.logs.some(prev => prev.id === e.id))
    assert.equal(log.seasonId, 's_solo')
    await shot('both')
    await seriesUndo.click()
    await text(p.locator('.cl-notice'), '已撤销')
    const partial = await ledger(p)
    assert.equal(position(partial, live), 7)
    assert.equal(watched(partial), 5)
    unchanged(advanced, partial, ['mediaShelf', 'recordEvents'])
    assert.equal(partial.recordEvents.filter(e => e.undoOf === event.id).length, 1)
    await animeUndo.click()
    await gone(animeUndo)
    const reverted = await ledger(p)
    assert.equal(watched(reverted), 4)
    assert.deepEqual(reverted.logs, before.logs)
    assert(reverted.graves.some(e => e.id === log.id && e.kind === 'log'))
    unchanged(partial, reverted, ['seasons', 'works', 'logs', 'graves'])
    await p.reload()
    await shown(quick(live))
    assert.deepEqual(await ledger(p), reverted)
    return { checks, seriesEvent: event.id, log: log.id, graves: reverted.graves.length }
  })
  await step('再次快记后用独立连接写入更晚的进度，再点两张旧回执', '旧撤销都被拒绝，九表保留新状态', async () => {
    await quick(animeKey).click()
    await shown(animeUndo)
    await quick(live).click()
    await shown(seriesUndo)
    const data = await ledger(p)
    const season = data.seasons.find(row => row.id === 's_solo')
    const series = data.mediaShelf.find(row => 'record:' + row.id === live)
    const at = Math.max(Date.now(), season.progressAt, series.progressAt) + 1
    const after = { ...series.position, number: 9 }
    await externalWrite(p, {
      seasons: [{ ...season, watchedEps: 6, lastWatchedAt: at, progressAt: at }],
      logs: [{ id: 'l_later', seasonId: season.id, fromEp: 5, toEp: 6, at, watchedAt: at, updatedAt: at, source: 'tap' }],
      mediaShelf: [{ ...series, position: after, progressAt: at }],
      recordEvents: [{ id: 'e_later', recordId: series.id, before: series.position, after, occurredAt: at, updatedAt: at }],
    }, 'put')
    const newer = await ledger(p)
    await animeUndo.click()
    await text(p.locator('.toast.show'), '已改变')
    await seriesUndo.click()
    await text(p.locator('.cl-notice'), '变化')
    assert.deepEqual(await ledger(p), newer)
    await shot('refused')
    await p.reload()
    await text(card(p, live), '第9集')
    await text(card(p, animeKey), '6 / 12 集')
    assert.deepEqual(await ledger(p), newer)
    return { anime: watched(newer), series: position(newer, live) }
  })
}, 320, 'light', 'reduce')

await main()
