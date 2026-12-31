// 两个同源标签页。除故意暂停一次跨窗口锁以模拟在途重排，不改应用逻辑或时间。
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { area, button, category, gone, main, scenario, shown, snapshot, snapshotTables, text, waitForWrite } from './r7-browser.mjs'

const stores = [...snapshotTables, 'graves']
const ledger = p => snapshot(p, stores)
const search = p => p.getByRole('searchbox', { name: '查找作品' })
const field = (loc, label) => loc.getByLabel(label, { exact: true })
const byId = (p, id) => p.locator('.dc-card[data-media-ref="bgm:subject:' + id + '"]')
const quick = (p, id) => button(byId(p, id), '确认收藏此版')
const options = p => p.locator('.dc-options')
const same = (first, next, row) => assert.deepEqual(next, { ...first, mediaShelf: [...first.mediaShelf, row].sort((a, b) => a.id < b.id ? -1 : 1) })
const novel = (id, title, patch) => ({ kind: 'novel', sourceId: String(id), title, originalTitle: '', aliases: [],
  author: '柳岸、夏雨', year: '2021', region: '', edition: '初译本', ...patch })
const items = [novel(501, '越过铃兰谷的风', { aliases: ['风从蓝山湖畔来'] }), novel(502, '雾阶'), novel(503, '雾阶', { year: '2022', edition: '再版' }),
  novel(504, '旧河候鸟', { author: '' }), novel(505, '渡口来信', { aliases: ['渡口书简'] }), novel(506, '风雨同舟'), novel(507, '星塔秘闻'),
  novel(508, '星塔秘闻的续篇'), novel(509, '晴川手记'), novel(510, '暮色'), novel(511, '清风明月'), novel(512, '深夜花园')]
let demo
async function seed(p, rows) {
  await button(p, '设置').click()
  await p.getByRole('tab', { name: '数据', exact: true }).click()
  await p.locator('.settings-sheet summary').filter({ hasText: '本机离线目录 ·' }).click()
  let buffer = Buffer.from(['番账离线目录 v1', ...rows.map(row => JSON.stringify(row)), '总计 ' + rows.length, ''].join('\n'))
  if (rows === items && !demo) {
    await mkdir('logs/r8-research', { recursive: true })
    demo = await mkdtemp('logs/r8-research/demo-') + '/虚构小说目录.ndjson'
    await writeFile(demo, buffer, { flag: 'wx' })
    buffer = await readFile(demo)
    console.log('仅用于独立空库的 12 条虚构书目', demo)
  }
  await field(p, '导入本机离线目录').setInputFiles({ name: 'novels.ndjson', mimeType: 'application/x-ndjson', buffer })
  await shown(p.getByText(/目录已更新/))
  await button(p, '关闭设置').click()
}
async function discover(p) {
  await area(p, '发现')
  await category(p, '小说')
}
async function trial(p, value) {
  await options(p).locator('summary').click()
  const check = field(p, '试用本机小说快捷收藏')
  assert.equal(await check.isChecked(), !value)
  await check.setChecked(value)
  await options(p).locator('summary').click()
}

scenario('R8-catalog', 'empty', async ({ p, peer, step, shot, api }) => {
  const before = await ledger(p)
  await seed(p, items)
  await peer.goto(p.url())
  await discover(p)
  const input = search(p)
  await step('本机中段、别名、同名异年和缺少作者', '默认只核对，试用后仍拦截多版、别名与缺失证据', async () => {
    await input.fill('渡口来信')
    await shown(button(byId(p, 505), '核对并收藏'))
    assert.equal(await quick(p, 505).count(), 0)
    await button(byId(p, 505), '查看条目').click()
    await text(byId(p, 505).locator('.dc-source-detail'), '渡口书简')
    await trial(p, true)
    await shown(quick(p, 505))
    for (const [query, id, expected] of [['铃兰谷', 501, '部分题名'], ['渡口书简', 505, '仅别名'], ['雾阶 2021', 502, '同名多版'], ['旧河候鸟', 504, '不完整']]) {
      await input.fill(query)
      if (id === 501) await button(p, '在标题中查找').click()
      await text(byId(p, id), expected)
      await shown(button(byId(p, id), '核对并收藏'))
      await shown(button(byId(p, id), '查看条目'))
      assert.equal(await quick(p, id).count(), 0)
    }
    assert.deepEqual(await ledger(p), before)
  })
  await step('分类查找按本机作者年份核对', '可查看排除原因，不会把冲突条目恢复成候选', async () => {
    await input.fill('雾阶 2021 作者：夏雨')
    await button(p, '小说分类查找').click()
    const shelf = p.locator('.ms-dialog')
    await shown(shelf.locator('.ms-card[data-media-ref="bgm:subject:502"]'))
    await shelf.locator('.dc-excluded summary').click()
    await text(shelf.locator('.dc-excluded'), '年份不同')
    assert.equal(await shelf.locator('.ms-card[data-media-ref="bgm:subject:503"], .dc-excluded button').count(), 0)
    await shot('classified')
    await button(shelf, '关闭影视书架').click()
    assert.deepEqual(await ledger(p), before)
  })
  await step('离线和在途换词导致卡片重排', '始终不写，恢复连接或刷新目录后仍能核对', async () => {
    await input.fill('星塔秘闻')
    await shown(quick(p, 507))
    await p.context().setOffline(true)
    await quick(p, 507).click()
    await text(byId(p, 507), '当前离线')
    await shot('offline')
    await p.context().setOffline(false)
    await button(byId(p, 507), '刷新本机目录').click()
    await shown(quick(p, 507))
    await peer.evaluate(() => new Promise(resolve => {
      void navigator.locks.request('anime-log:media-catalog', () => new Promise(release => { window.unlock = release; resolve() }))
    }))
    await quick(p, 507).click()
    await text(byId(p, 507), '正在核对…')
    await input.fill('星塔秘闻的续篇')
    await shown(quick(p, 508))
    await peer.evaluate(() => window.unlock())
    await p.waitForFunction(async () => !(await navigator.locks.query()).held.some(lock => lock.name === 'anime-log:media-catalog'))
    assert.deepEqual(await ledger(p), before)
  })
  await step('另一页换库并复用编号', '快捷拒写。普通核对也退回，草稿与题名保留，可转手录', async () => {
    await input.fill('晴川手记')
    await shown(quick(p, 509))
    await seed(peer, items.map(item => item.sourceId === '509' ? { ...item, title: '雨天手记' } : item))
    await quick(p, 509).click()
    await text(byId(p, 509), '重新核对')
    await button(byId(p, 509), '核对并收藏').click()
    const review = p.locator('.dc-review')
    await field(review, '当前章数').fill('9')
    await button(review, '收藏并记进度').click()
    await text(review.locator('[role=alert]'), '重新核对')
    await button(review, '保留填写的内容，改为手动收录').click()
    assert.equal(await field(review, '当前章数').inputValue(), '9')
    assert.equal(await field(review, '作品标题').inputValue(), '晴川手记')
    await shot('draft')
    await button(review, '取消收录').click()
    await button(review, '放弃更改').click()
    assert.equal(await input.inputValue(), '晴川手记')
    assert.deepEqual(await ledger(p), before)
  })
  await step('主标题、合著者、年份完全相符，快速双击确认', '原卡可见，新增一条，九表无额外事件', async () => {
    await input.fill('渡口来信 2021 作者:夏雨')
    await shown(quick(p, 505))
    await shot('explicit')
    await quick(p, 505).evaluate(el => { el.click(); el.click() })
    await text(p.locator('.dc-saved'), '渡口来信')
    await text(byId(p, 505), '已在库')
    assert.equal(await quick(p, 505).count(), 0)
    const next = await ledger(p)
    const [row] = next.mediaShelf
    same(before, next, row)
    assert.deepEqual([row.title, row.sourceRef, row.author, row.year, row.edition, row.position.number], ['渡口来信', 'bgm:subject:505', '柳岸、夏雨', '2021', '初译本', 0])
    await shot('saved')
    return { id: row.id, ref: row.sourceRef }
  })
  const saved = await ledger(p)
  await step('两页同版并发，再关闭试用、刷新', '仅一次写入，另一页能打开原项，无进度、关系、事件或计划副作用', async () => {
    await discover(peer)
    for (const page of [peer, p]) {
      await search(page).fill('风雨同舟')
      await shown(quick(page, 506))
    }
    await peer.evaluate(() => new Promise(resolve => {
      void navigator.locks.request('anime-log:media-catalog', () => new Promise(release => { window.unlock = release; resolve() }))
    }))
    await Promise.all([p, peer].map(page => quick(page, 506).click()))
    await peer.waitForFunction(async () => (await navigator.locks.query()).pending.filter(lock => lock.name === 'anime-log:media-catalog').length === 2)
    await peer.evaluate(() => window.unlock())
    const after = await waitForWrite(p, stores, state => assert.equal(state.mediaShelf.length, 2))
    for (const page of [peer, p]) await text(byId(page, 506), '已在库')
    const row = after.mediaShelf.find(r => r.sourceRef === 'bgm:subject:506')
    assert.equal(row.position.number, 0)
    same(saved, after, row)
    await trial(p, false)
    await search(peer).fill('清风明月')
    await shown(byId(peer, 511))
    assert.equal(await quick(peer, 511).count(), 0)
    await p.reload()
    await discover(p)
    await input.fill('清风明月')
    await shown(byId(p, 511))
    assert.equal(await quick(p, 511).count(), 0)
    assert.deepEqual(await ledger(p), after)
    assert.equal(api.filter(item => item.path.includes('/search')).length, 0)
    return { ids: after.mediaShelf.map(r => r.sourceRef), events: after.recordEvents.length }
  })
  await step('分类查找旧卡编辑时换库', '保存被拦截，允许保留填写内容改手录，放弃后无新增', async () => {
    const checkpoint = await ledger(p)
    await button(p, '小说分类查找').click()
    const panel = p.locator('dialog').filter({ has: p.locator('.ms-find') })
    await field(panel, '作品标题').fill('深夜花园')
    await button(panel, '核对收藏').click()
    await field(panel, '当前章数').fill('6')
    await seed(peer, items.filter(item => item.sourceId !== '512'))
    await button(panel, '确认收藏').click()
    await text(panel, '重新核对')
    await button(panel, '保留草稿改手录').click()
    assert.equal(await field(panel, '当前章数').inputValue(), '6')
    await button(panel, '返回书架').click()
    await button(panel, '放弃更改').click()
    await gone(panel.locator('.ms-editor'))
    assert.deepEqual(await ledger(p), checkpoint)
    assert.equal(api.filter(item => item.path.includes('/search')).length, 0)
  })
}, 360, 'dark', 'reduce')

await main()
