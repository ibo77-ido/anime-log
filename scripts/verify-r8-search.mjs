// 隔离生产构建。所有来源在请求边界拦截，检查实际参数及九表增量。
import assert from 'node:assert/strict'
import { area, button, category, main, scenario, shown, snapshot, snapshotTables, text } from './r7-browser.mjs'

const search = p => p.getByRole('searchbox', { name: '查找作品' })
const tables = p => snapshot(p, [...snapshotTables, 'graves'])
const field = (root, name) => root.getByLabel(name, { exact: true })
const card = p => p.locator('.dc-card')
function book(title, id = '6161', author = '周临、方雨', year = '2021') {
  return { kind: 'novel', source: 'bgm', sourceType: 'subject', sourceId: id, title, year, author,
    pageUrl: 'https://bgm.tv/subject/' + id, level: 'info' }
}

scenario('R8-privacy', 'empty', async ({ p, step, shot }) => {
  const before = await tables(p)
  const calls = []
  let release, complete
  const gate = new Promise(resolve => { release = resolve })
  const finished = new Promise(resolve => { complete = resolve })
  await p.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (!url.pathname.endsWith('/search')) return route.fallback()
    const params = Object.fromEntries(url.searchParams)
    calls.push({ path: url.pathname, ...params })
    if (url.pathname !== '/api/media/search') return route.fulfill({ json: { ok: true, items: [] } })
    const title = params.q
    if (title === '春风迟到') await gate
    try {
      const items = [book(title), book(title, '6162', '周临川'), book(title, '6163', '方雨', '2024')]
      await route.fulfill({ json: { state: 'ok', items } })
    } finally { if (title === '春风迟到') complete() }
  })
  await area(p, '发现')
  const input = search(p)
  await step('修改、清空、切类、输入法组合、仅作者和私人输入', '零检索请求，零最近搜索，零写入', async () => {
    await category(p, '全部')
    await input.fill('作者:周临 夜河来信')
    await p.waitForTimeout(550)
    await p.getByLabel('细分类型').selectOption('anime')
    await input.press('Enter')
    await text(p.locator('.dc-search [role=alert]'), '不支持作者')
    await category(p, '小说')
    await input.fill('作者:周临 夜河来信')
    await input.dispatchEvent('compositionstart')
    await input.press('Enter')
    await input.dispatchEvent('compositionend')
    for (const term of ['作者：周临', '作者 周临', 'https://invalid.example/r8-norecord', 'D:\\r8-norecord', '题名?access_token=r8-norecord']) {
      await input.fill(term)
      await input.press('Enter')
      await shown(p.locator('.dc-search [role=alert]'))
    }
    await button(p, '清空查找').click()
    await p.waitForTimeout(550)
    assert.equal(await p.locator('.dc-history').count(), 0)
    assert.equal(await p.evaluate(() => JSON.stringify(localStorage).includes('r8-norecord')), false)
    assert.deepEqual(await tables(p), before)
    assert.deepEqual(calls, [])
  })
  await step('限定作者、年份与候选', '只向小说 Bangumi 提交题名，只显示同年合著目标', async () => {
    await input.fill('作者:周临 《夜河来信》 ２０２１')
    await input.press('Enter')
    await text(card(p).locator('h3'), '夜河来信')
    assert.equal(await card(p).count(), 1)
    assert.deepEqual(calls, [{ path: '/api/media/search', kind: 'novel', source: 'bgm', q: '夜河来信' }])
    await p.locator('.dc-excluded summary').click()
    await text(p.locator('.dc-excluded'), '作者不同')
    await text(p.locator('.dc-excluded'), '年份不同')
    assert.equal(await p.locator('.dc-excluded button').count(), 0)
    await shot('author')
    return calls.slice()
  })
  await step('A 先发后回，B 后发先回', '拦截 A 并延迟交付，只留 B', async () => {
    const sent = p.waitForRequest(r => new URL(r.url()).searchParams.get('q') === '春风迟到')
    await input.fill('春风迟到 作者 周临')
    await input.press('Enter')
    await sent
    await input.fill('新雨 作者 ： 周临')
    await input.press('Enter')
    await text(card(p).locator('h3'), '新雨')
    release()
    await finished
    await p.waitForTimeout(230)
    assert.deepEqual(await card(p).locator('h3').allInnerTexts(), ['新雨'])
    assert.deepEqual(calls.map(c => c.q), ['夜河来信', '春风迟到', '新雨'])
    await button(p, '清空查找').click()
    await button(p.locator('.dc-history'), '清除').click()
    assert.equal(await p.locator('.dc-history').count(), 0)
    return calls.slice()
  })
  await step('动画快捷搜索主动提交', '输入时不外发，作者被拒绝，提交时不附带限定年份', async () => {
    await category(p, '动画')
    await button(p, '动画快速搜索').click()
    const quick = p.getByRole('textbox', { name: '搜索番库与来源' })
    await quick.fill('作者:周临 夜河来信')
    await quick.press('Enter')
    await quick.fill('雨路 2021')
    await p.waitForTimeout(650)
    assert.equal(calls.length, 3)
    await button(p, '搜公开动画资料').click()
    await p.waitForRequest(r => new URL(r.url()).searchParams.get('kw') === '雨路')
    await p.waitForTimeout(650)
    const anime = calls.slice(3)
    assert(anime.length > 0)
    assert(anime.every(c => !JSON.stringify(c).match(/周临|2021|夜河/)))
    assert.deepEqual(await tables(p), before)
    return anime
  })
  await step('动画手录不触发隐式补图', '仅保存题名和独立年份，九表仅新增作品和季', async () => {
    const quick = p.getByRole('textbox', { name: '搜索番库与来源' })
    const count = calls.length
    await quick.fill('作者:周临 雨路')
    assert.equal(await p.locator('.suggest-add').count(), 0)
    await quick.fill('《夏天 1999》 ２０２４')
    await p.locator('.suggest-add').click()
    await p.waitForTimeout(800)
    const saved = await tables(p)
    assert.equal(saved.works.length, 1)
    assert.equal(saved.works[0].title, '夏天 1999')
    assert.equal(saved.works[0].yearSeason, '2024')
    assert.equal(saved.works[0].skipAutoLookup, true)
    assert.equal(saved.seasons.length, 1)
    assert.deepEqual(saved, { ...before, works: saved.works, seasons: saved.seasons })
    assert.equal(calls.length, count)
  })
}, 390, 'dark', 'reduce')

scenario('R8-concurrent', 'empty', async ({ p, peer, step, shot }) => {
  const before = await tables(p)
  await peer.goto(p.url())
  const pages = [p, peer]
  const review = page => page.locator('dialog.dc-review')
  await step('两个同源标签页独立核对同版', '先在两页分别看到草稿，不提前写入', async () => {
    for (const page of pages) {
      await area(page, '发现')
      await category(page, '漫画')
      await search(page).fill('星桥 作者 迟青')
      await button(page, '手动收录').click()
      const dialog = review(page)
      assert.equal(await field(dialog, '作品标题').inputValue(), '星桥')
      await field(dialog, '版本').fill('初译本')
      await field(dialog, '当前话数').fill('5')
    }
    assert.deepEqual(await tables(p), before)
  })
  await step('两页并发保存后，再填写第九话并放弃', '一条资料一笔事件，另一页提示查重，保留第五话', async () => {
    await Promise.all(pages.map(page => button(review(page), '收藏并记进度').click()))
    await Promise.any(pages.map(page => shown(page.locator('.dc-saved'))))
    const other = await review(p).isVisible() ? p : peer
    const dialog = review(other)
    await text(dialog.locator('[role=alert]'), '已有')
    const held = await tables(p)
    const [row] = held.mediaShelf
    assert.equal(row.position.number, 5)
    assert.equal(row.edition, '初译本')
    assert.equal(held.recordEvents[0].recordId, row.id)
    assert.equal(held.recordEvents[0].after.number, 5)
    assert.deepEqual(held, { ...before, mediaShelf: [row], recordEvents: [held.recordEvents[0]] })
    await field(dialog, '当前话数').fill('9')
    await button(dialog, '取消收录').click()
    await button(dialog, '放弃更改').click()
    assert.deepEqual(await tables(p), held)
    await button(other, '手动收录').click()
    await field(dialog, '版本').fill('新译本')
    assert.equal(await field(dialog, '当前话数').inputValue(), '')
    await button(dialog, '确认收藏').click()
    await shown(other.locator('.dc-saved'))
    const after = await tables(p)
    const alt = after.mediaShelf.find(b => b.edition === '新译本')
    assert.equal(alt.position.number, 0)
    assert.notEqual(alt.id, row.id)
    assert.deepEqual(after, { ...held, mediaShelf: [row, alt].sort((a, b) => a.id < b.id ? -1 : 1) })
    await shot('concurrent')
    await p.reload()
    await shown(p.locator('nav[aria-label="主导航"]'))
    assert.deepEqual(await tables(p), after)
    return { versions: after.mediaShelf.map(r => [r.id, r.edition, r.position.number]), events: after.recordEvents.length }
  })
}, 1366)

scenario('R8-scope', 'empty', async ({ p, step, shot }) => {
  const before = await tables(p)
  const calls = []
  const item = { seasonId: 1400, title: '海上塔楼', source: 'bgm', yearSeason: '2024', platform: 'TV',
    sourceTypeLabel: 'TV', totalEps: 12, type: 'tv', region: 'jp' }
  await p.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url())
    if (!pathname.endsWith('/search') && pathname !== '/api/bgm/subject') return route.fallback()
    calls.push(pathname)
    return route.fulfill({ json: pathname === '/api/bgm/subject' ? { ...item, title: item.title + ' 第二季', ok: true } : { ok: true, items: [item] } })
  })
  await area(p, '发现')
  await step('小说无匹配，扩大范围，只查本机', '沿用原词，不自动提交，区分未导入目录和未查公开来源', async () => {
    await category(p, '小说')
    await search(p).fill('《夏天 1999》 2024')
    await text(p.locator('.dc-local-empty'), '尚未导入离线目录')
    await button(p, '用原词查全部收藏').click()
    await text(p.locator('.dc-local-empty'), '全部范围没有匹配收藏')
    assert.equal(await search(p).inputValue(), '《夏天 1999》 2024')
    await text(p.locator('.dc-local-empty'), '尚未查询公开来源')
    await shot('scope')
    assert.deepEqual(calls, [])
  })
  await step('动画核对同一编号回读变为另一季', '禁用确认，保留原卡和原词，九表不变', async () => {
    await category(p, '动画')
    await search(p).fill(item.title)
    await button(p, '公开搜索').click()
    await button(card(p), '核对并收藏').click()
    const dialog = p.locator('dialog.collect-preview')
    await text(dialog.getByRole('alert'), '未能核实原条目')
    assert(await button(dialog, '确认收录').isDisabled())
    await shot('different')
    await button(dialog, '取消').click()
    await text(card(p).locator('h3'), item.title)
    assert.equal(await search(p).inputValue(), item.title)
    assert.deepEqual(calls, ['/api/bgm/search', '/api/bgm/subject'])
    assert.deepEqual(await tables(p), before)
    return calls
  })
}, 320, 'light', 'reduce')

scenario('R8-ime', 'empty', async ({ p, step, shot }) => {
  const before = await tables(p)
  const searches = []
  await p.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (!url.pathname.endsWith('/search')) return route.fallback()
    searches.push([url.pathname, url.searchParams.get('kw') ?? url.searchParams.get('q')])
    return route.fulfill({ json: { state: 'empty', items: [], ok: true } })
  })
  async function compose(field, sample) {
    await field.fill(sample)
    await field.dispatchEvent('compositionstart')
    await field.press('Enter')
    await field.dispatchEvent('compositionend')
    await p.waitForTimeout(620)
  }
  await area(p, '发现')
  await step('分类查找、专区和动画快捷入口的输入法组合', '组合时按回车不提交，结束后一次明确提交只发题名', async () => {
    await category(p, '小说')
    await button(p, '小说分类查找').click()
    const shelf = p.locator('.ms-dialog')
    await compose(field(shelf, '作品标题'), '作者:周临 归来 2021')
    await button(shelf, '关闭影视书架').click()
    await category(p, '动画')
    await button(p, 'Bangumi 专区').click()
    const input = field(p, '搜索番名')
    await compose(input, '远航 2021')
    await input.fill('作者:周临 归来')
    await input.press('Enter')
    await text(p.locator('.bgm-error').first(), '不支持作者')
    await input.fill('读物（private.example/hidden）')
    await input.press('Enter')
    await text(p.locator('.bgm-error').first(), '私人信息')
    await input.fill('《远航 1999》 2021')
    await Promise.all([p.waitForResponse(r => new URL(r.url()).searchParams.get('kw') === '远航 1999'), input.press('Enter')])
    await button(p, '返回番账').click()
    await area(p, '发现')
    await category(p, '动画')
    await button(p, '动画快速搜索').click()
    await compose(field(p, '搜索番库与来源'), '山中 2021')
    assert.deepEqual(searches, [['/api/bgm/search', '远航 1999']])
    assert.deepEqual(await tables(p), before)
    assert.equal(await p.evaluate(() => JSON.stringify(localStorage).includes('private.example')), false)
    await shot('ime')
    return searches
  })
}, 360, 'light', 'reduce')

await main()
