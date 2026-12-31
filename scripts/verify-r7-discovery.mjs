// node scripts/verify-r7-discovery.mjs [--only=U2|--only=U3]
// 用集成方现有 dist；外站只验跳转意图，服务响应全部来自本场景或公共隔离器。
import assert from 'node:assert/strict'
import { blankPosition } from '../shared/media-shelf.mjs'
import { area, button, category, editor, gone, main, novel, recordId, scenario, settled, shown,
  snapshot, snapshotTables, text, waitForWrite } from './r7-browser.mjs'

const labels = { anime: '动画', movie: '电影', series: '电视剧', documentary: '纪录片', variety: '综艺', novel: '小说', manga: '漫画' }
const kinds = Object.keys(labels)
const plan = [...kinds.map(k => k + ':bgm'), ...['movie', 'series', 'documentary', 'variety'].map(k => k + ':iqiyi')].sort()
const reading = kind => kind === 'novel' || kind === 'manga'
const ref = id => `bgm:subject:${id}`
const search = p => p.getByRole('searchbox', { name: '查找作品' })
const progress = p => p.locator('.dc-progress [role=status]')
const review = p => p.locator('dialog.dc-review')
const card = (p, kind, id) => p.locator(kind === 'anime' ? `.dc-card[data-bgm-id="${id}"]`
  : `.dc-card[data-kind="${kind}"][data-media-ref="${ref(id)}"]`)
const version = (candidate, edition) => candidate.locator('.dc-versions button').filter({ hasText: edition })
const field = (root, name) => root.getByLabel(name, { exact: true })
function entry(kind, title, id = 921000 + kinds.indexOf(kind) * 100, edition = '正式版') {
  if (kind === 'anime') return { seasonId: id, title, source: 'bgm', yearSeason: '2024', platform: 'TV',
    sourceTypeLabel: 'TV', totalEps: 12, type: 'tv', region: 'jp' }
  return { kind, title, source: 'bgm', sourceType: 'subject', sourceId: String(id), author: reading(kind) ? '林弦' : '',
    year: '2024', edition, pageUrl: `https://bgm.tv/subject/${id}`, level: 'info' }
}
const candidates = (title, count = 1) => Object.fromEntries(kinds.map((kind, i) => [kind,
  Array.from({ length: count }, (_, n) => entry(kind, title, 921000 + i * 100 + n, `定本 ${n + 1}`))]))

// 只接管此次随机端口的三个明确 GET；未知路径仍交公共拦截器，不开本机代理。
async function inject({ p, api, sample }, items, respond, onReply) {
  const calls = [], subjects = []
  await p.route(new URL(p.url()).origin + '/api/**', async route => {
    const request = route.request()
    const { pathname, searchParams: params } = new URL(request.url())
    const isAnime = pathname === '/api/bgm/search'
    if (request.method() !== 'GET' || (!isAnime && pathname !== '/api/media/search' && pathname !== '/api/bgm/subject')) return route.fallback()
    // 混合夹具启动时 App 按旧动画标题补封面（与本次发现标题无交集），保留公共日志及空响应。
    if (isAnime && sample.tables.works.some(w => !w.coverUrl && w.title === params.get('kw')) && params.size === 1) return route.fallback()
    api.push({ path: pathname, method: request.method(), source: '虚构响应' })
    if (pathname === '/api/bgm/subject') {
      const id = Number(params.get('id'))
      subjects.push(id)
      const item = items.anime?.find(row => row.seasonId === id)
      return route.fulfill({ json: item ? { ...item, id, ok: true, airedEps: 12, summary: '灯塔的守护者',
        episodes: [{ no: 1, title: '潮汐' }] } : { ok: false, error: '条目已失效' } })
    }
    const kind = isAnime ? 'anime' : params.get('kind')
    const source = isAnime ? 'bgm' : params.get('source')
    const query = params.get(isAnime ? 'kw' : 'q')
    const call = { kind, source, query }
    calls.push(call)
    const custom = await respond?.(call)
    const list = source === 'bgm' ? items[kind] ?? [] : []
    await route.fulfill({ json: custom ?? (isAnime ? { ok: true, items: list } : { state: list.length ? 'ok' : 'empty', items: list }) })
    onReply?.(call)
  })
  return { calls, subjects }
}
async function discover(p, scope = '全部') {
  await area(p, '发现')
  await category(p, scope)
  await shown(search(p))
}
async function submit(p, query) {
  await search(p).fill(query)
  await button(p.locator('.dc'), '公开搜索').click()
}
async function aggregate(p, calls, title, count, partial = false) {
  await discover(p)
  const term = title + ' 2024'
  await search(p).fill(term)
  await p.waitForTimeout(250) // 覆盖本机目录 150ms 防抖窗口。
  assert.deepEqual(calls, [], '输入期间不应查询任何来源')
  await button(p.locator('.dc'), '公开搜索').click()
  await text(progress(p), `${partial ? '部分来源未完成' : '检索完成'} · 11 / 11 个来源`)
  assert.deepEqual(calls.map(c => c.kind + ':' + c.source).sort(), plan)
  for (const c of calls) assert.equal(c.query, title, '只可发标题，年份留本机')
  await text(p.locator('.dc-heading'), `候选作品 · ${count}`)
  assert.equal(await p.locator('.dc-card').count(), Math.min(count, 12))
  return { term, sources: plan, count }
}
async function verifyReview(p, item, action = '核对并收藏') {
  const { kind, sourceId, title, year, edition, author } = item
  await button(card(p, kind, sourceId), action).click()
  const dialog = review(p)
  await text(dialog.locator('h2'), '核对并收藏 · ' + labels[kind])
  await text(dialog, 'Bangumi · ' + sourceId + ' · ' + title)
  assert.equal(await field(dialog, '作品标题').inputValue(), title)
  assert.equal(await field(dialog, reading(kind) ? '出版年份' : '年份').inputValue(), year)
  assert.equal(await field(dialog, reading(kind) ? '版本' : '版本 / 季度').inputValue(), edition)
  if (reading(kind)) assert.equal(await field(dialog, '作者').inputValue(), author)
  return dialog
}
function assertRow(row, item) {
  for (const key of ['title', 'kind', 'year', 'author', 'edition']) assert.equal(row[key], item[key], key)
  assert.equal(row.sourceRef, ref(item.sourceId))
  assert.deepEqual(row.links.map(link => [link.level, link.url]), [['info', item.pageUrl]])
  assert.deepEqual(row.position, blankPosition(item.kind))
}
async function saveMedia(p, item, before, twice = false) {
  assert.deepEqual(await snapshot(p), before, '核对前不得写库')
  const save = button(review(p), '确认收藏')
  if (twice) await save.evaluate(b => { b.click(); b.click() })
  else await save.click()
  await gone(review(p))
  await text(p.locator('.dc-saved'), '已收藏 · ' + item.title)
  const data = await snapshot(p)
  const additions = data.mediaShelf.filter(row => !before.mediaShelf.some(prev => prev.id === row.id))
  assert.equal(additions.length, 1, '每次确认只能创建一个新版本')
  assertRow(additions[0], item)
  assert.deepEqual({ ...data, mediaShelf: data.mediaShelf.filter(r => r.id !== additions[0].id) }, before, '旧版、进度及其余表均须保留')
  return additions[0].id
}
async function checkEditor(p, item) {
  const heading = p.locator('.ms-editor .ms-title')
  await text(heading.locator('h3'), item.title)
  for (const value of [labels[item.kind], item.edition, item.year, ref(item.sourceId)]) await text(heading.locator('small'), value)
}
async function back(p) {
  await button(p.locator('.ms-editor'), '返回上一页').click()
  await gone(p.locator('.ms-editor'))
  await shown(search(p))
}
async function animeReview(p, item) {
  await button(card(p, 'anime', item.seasonId), '查看条目').click()
  const details = p.getByRole('dialog', { name: 'Bangumi 条目详情' })
  await text(details, item.title)
  await text(details, '灯塔的守护者')
  await button(details, `核对并收藏 · #${item.seasonId}`).click()
  const preview = p.locator('dialog.collect-preview')
  await text(preview.locator('.collect-option-label'), item.title)
  await text(preview.locator('.collect-option-label'), item.yearSeason)
  await shown(button(preview, '确认收录'))
  return preview
}
async function saveAnime(p, item, before) {
  const preview = await animeReview(p, item)
  assert.deepEqual(await snapshot(p), before, '预览动画不得提前写入')
  await button(preview, '确认收录').click()
  await gone(preview)
  const data = await waitForWrite(p, snapshotTables, d => assert.equal(d.seasons.length, 1))
  assert.equal(data.works.length, 1)
  const [work] = data.works, [season] = data.seasons
  assert.equal(work.title, item.title)
  assert.equal(season.workId, work.id)
  assert.equal(season.source, 'bgm')
  assert.equal(String(season.sourceId), String(item.seasonId))
  assert.equal(season.watchedEps, 0)
  assert.equal(season.totalEps, 12)
  assert.equal(season.status, 'wish')
  assert.deepEqual({ ...data, works: [], seasons: [] }, before)
  await shown(button(p.locator('.dc-bgm-card'), '已在库 · 打开记录'))
  await button(p, '返回番账').click()
  await text(card(p, 'anime', item.seasonId), '已在库')
  return season.id
}
async function openAnime(p, item) {
  await card(p, 'anime', item.seasonId).locator('.dc-versions button').click()
  await text(p.locator('.hero-info h2'), item.title)
  await text(p.locator('.prog-num b'), /^0$/)
  await p.keyboard.press('Escape')
  await gone(p.locator('.hero-info h2'))
  await shown(search(p))
}

scenario('U2-seven', 'empty', async ctx => {
  const { p, step, shot } = ctx
  const title = '雾港星灯'
  const items = candidates(title)
  const { calls, subjects } = await inject(ctx, items)
  await step('全部分类输入同名标题和年份后主动搜索', '输入零请求；只发标题，11 条默认线路、七类各一张', async () => {
    const result = await aggregate(p, calls, title, 7)
    for (const kind of kinds) {
      const item = items[kind][0]
      await text(card(p, kind, item.sourceId ?? item.seasonId).locator('h3'), title)
    }
    await shot('seven')
    return result
  })
  for (const kind of kinds) await step(`${labels[kind]}：核对、确认、打开已收藏版本再返回`, '仅新增对应版本；其他表不动，打开不记进度，原词保留', async () => {
    const item = items[kind][0]
    const before = await snapshot(p)
    let id
    if (kind === 'anime') {
      id = await saveAnime(p, item, before)
      assert(subjects.length > 0 && subjects.every(s => s === item.seasonId), `条目错位：${subjects}`)
      await openAnime(p, item)
    } else {
      await verifyReview(p, item)
      id = await saveMedia(p, item, before)
      const target = card(p, kind, item.sourceId)
      await text(target, '已在库')
      await button(p.locator('.dc-saved'), '打开记录').click()
      await checkEditor(p, item)
      await shot(kind)
      await back(p)
      await version(target, item.edition).click()
      await checkEditor(p, item)
      await back(p)
    }
    assert.equal(await search(p).inputValue(), title + ' 2024')
    const data = await snapshot(p)
    assert.equal(data.works.length, 1)
    assert.equal(data.seasons.length, 1)
    assert.equal(data.seasons[0].watchedEps, 0)
    assert.equal(data.mediaShelf.length, kinds.indexOf(kind))
    for (const row of data.mediaShelf) assertRow(row, items[row.kind][0])
    assert.deepEqual([data.logs, data.recordEvents], [[], []])
    assert.equal(calls.length, plan.length, '返回不得自动重查')
    return { id, kind, sourceId: item.sourceId ?? item.seasonId, shelf: data.mediaShelf.length }
  })
  await shot('collected')
})

// 不用 click / scrollIntoView 帮返回后的页面滚动；当场测原卡位置与版本按钮是否可点。
async function anchor(candidate, expectedTop) {
  const pos = await candidate.evaluate(node => {
    const button = node.querySelector('.dc-versions button') ?? node.querySelector('.dc-actions button:last-child')
    const rect = button.getBoundingClientRect()
    return { top: Math.round(node.getBoundingClientRect().top), y: Math.round(rect.y),
      hit: button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)) }
  })
  assert(pos.hit, `原卡操作不在可点区域：${JSON.stringify(pos)}`)
  if (expectedTop !== undefined) assert(Math.abs(expectedTop - pos.top) <= 8, `原卡偏移：${expectedTop} → ${pos.top}`)
  return pos.top
}
for (const kind of ['novel', 'anime']) scenario(`U2-page3-${kind}`, 'empty', async ctx => {
  const { p, step, shot } = ctx
  const title = '深海来信', items = candidates(title, 6)
  const item = kind === 'anime' ? items.anime[4] : items.novel[4]
  const target = card(p, kind, item.seasonId ?? item.sourceId)
  let disconnected = true
  const { calls } = await inject(ctx, items, call => {
    if (disconnected && call.kind === 'movie' && call.source === 'iqiyi') return { state: 'network', items: [] }
  })
  await step('断开电影的爱奇艺聚合，翻到第 3 页', '其余来源可看，失败明确，42 张候选分 4 页', async () => {
    const result = await aggregate(p, calls, title, 42, true)
    await shot('outage')
    const details = p.locator('.dc-progress details')
    assert(!await details.evaluate(el => el.open), '有候选时来源明细不应挤占首屏')
    await details.locator('summary').click()
    await text(p.locator('.dc-status[data-state=network]'), '爱奇艺聚合 · 网络不可用')
    await details.locator('summary').click()
    for (const page of [2, 3]) {
      await button(p.locator('.dc-pages'), '下一页').click()
      await text(p.locator('.dc-pages'), `第 ${page} / 4 页`)
    }
    await shown(target)
    await target.evaluate(n => n.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await shot('page3')
    return result
  })
  const before = await snapshot(p)
  await step(kind === 'anime' ? '第三页进入 Bangumi 并确认收录再返回' : '第三页同轮连续两次提交确认',
    '不跳回库；原词、原页、原位置、已在库可点，八表仅增加一个目标版本', async () => {
      const top = await anchor(target)
      let id
      if (kind === 'anime') {
        id = await saveAnime(p, item, before)
        await p.waitForFunction(() => document.activeElement?.matches('.dc-card .dc-preview'))
        assert(await target.locator('.dc-preview').evaluate(n => document.activeElement === n))
      }
      else {
        await verifyReview(p, item)
        id = await saveMedia(p, item, before, true)
      }
      await text(target, '已在库')
      await text(p.locator('.dc-pages'), '第 3 / 4 页')
      assert.equal(await search(p).inputValue(), title + ' 2024')
      assert.equal(calls.length, 11)
      await shot('saved')
      const after = await anchor(target, top)
      const data = await snapshot(p)
      if (kind === 'anime') await openAnime(p, item)
      else {
        await version(target, item.edition).click()
        await checkEditor(p, item)
        await back(p)
      }
      await shot('return')
      const returned = await anchor(target, top)
      assert.equal(await p.getByLabel('细分类型').inputValue(), '')
      assert(await target.evaluate(n => n.contains(document.activeElement)), '焦点须返回原页原候选')
      await text(p.locator('.dc-pages'), '第 3 / 4 页')
      assert.equal(await search(p).inputValue(), title + ' 2024')
      assert.deepEqual(await snapshot(p), data)
      return { id, top, after, returned, sourceId: item.seasonId ?? item.sourceId }
    })
  await step('仅手动重试失败来源', '沿用原词与线路，恢复状态，保留原页和已收录版本，不再写库', async () => {
    const saved = await snapshot(p)
    assert.equal(calls.length, 11)
    disconnected = false
    await p.locator('.dc-progress summary').click()
    await button(p, '重试 · 电影 · 爱奇艺聚合').click()
    await text(progress(p), '检索完成 · 11 / 11 个来源')
    assert.deepEqual(calls.slice(11), [{ kind: 'movie', source: 'iqiyi', query: title }])
    await text(p.locator('.dc-pages'), '第 3 / 4 页')
    await text(target, '已在库')
    assert.deepEqual(await snapshot(p), saved)
    return calls.slice(11)
  })
}, 390, 'dark', 'reduce')

scenario('U2-edition', 'mixed', async ctx => {
  const { p, step, shot } = ctx
  const before = await snapshot(p)
  const item = { ...entry('novel', novel, 910003, '旧译本'), year: '2011', author: '柳序' }
  const twin = { ...entry('manga', novel, 910003, '旧译本'), author: '柳序' }
  const target = card(p, 'novel', item.sourceId)
  const { calls } = await inject(ctx, { novel: [item, item], manga: [twin] })
  await step('同名、同来源不同译本和跨类同号', '只查两类，作者不出本机；重复响应折叠，不跨类串联，不预选唯一版本', async () => {
    await discover(p)
    const query = `${novel} 作者：柳序`
    await search(p).fill(query)
    await text(p.locator('.dc-local'), '本机收藏 · 2')
    assert.deepEqual(calls, [])
    await submit(p, query)
    await text(progress(p), '检索完成 · 2 / 2 个来源')
    assert.deepEqual(calls.map(c => c.kind).sort(), ['manga', 'novel'])
    assert(calls.every(c => c.source === 'bgm' && c.query === novel))
    assert.equal(await p.locator('.dc-card').count(), 2)
    await text(target, '同来源记录 · 请核对版本')
    assert.doesNotMatch(await target.innerText(), /已在库/)
    assert.equal(await target.locator('.dc-versions button').count(), 2)
    const other = card(p, 'manga', twin.sourceId)
    await shown(button(other, '核对并收藏'))
    assert.equal(await other.locator('.dc-versions').count(), 0)
    await shot('ambiguous')
    return calls
  })
  await step('逐个打开两个同号译本', '旧译本 6 章 17 页，新译本 2 章改排章；核对过程零写入', async () => {
    for (const [edition, year, chapter, page, name] of [['旧译本', '2011', '6', '17', ''], ['新译本', '2019', '2', '', '改排章']]) {
      await version(target, edition).click()
      await checkEditor(p, { ...item, edition, year })
      const e = p.locator('.ms-editor')
      assert.equal(await field(e, '当前章数').inputValue(), chapter)
      assert.equal(await field(e, '页码').inputValue(), page)
      assert.equal(await field(e, '章节名').inputValue(), name)
      await back(p)
    }
    assert.deepEqual(await snapshot(p), before)
  })
  await step('另存旧版、取消，再明确填写新版并重复提交', '重名冲突不覆盖、不写入；第三个译本仅一条且零进度，原译本不变', async () => {
    const dialog = await verifyReview(p, item, '另存版本')
    assert.equal(await dialog.locator('.dc-compare button').count(), 2)
    await button(dialog, '确认收藏').click()
    await text(dialog.getByRole('alert'), '此版本已在书架中')
    await shot('duplicate')
    await button(dialog, '取消收录').click()
    await gone(dialog)
    assert.deepEqual(await snapshot(p), before)
    await verifyReview(p, item, '另存版本')
    const next = { ...item, edition: '修订本', year: '2025' }
    await field(dialog, '版本').fill(next.edition)
    await field(dialog, '出版年份').fill(next.year)
    const id = await saveMedia(p, next, before, true)
    await shown(version(target, next.edition))
    assert.equal(await target.locator('.dc-versions button').count(), 3)
    const data = await snapshot(p)
    await version(target, next.edition).click()
    await checkEditor(p, next)
    await back(p)
    assert.deepEqual(await snapshot(p), data)
    await shot('three-editions')
    return { id, distinct: 3, originalIds: ['old', 'new'].map(recordId) }
  })
}, 768)

scenario('U2-stale', 'empty', async ctx => {
  const { p, step, shot } = ctx
  const before = await snapshot(p)
  const old = entry('novel', '暮山旧信', 941051), fresh = entry('novel', '清晨新信', 941052)
  const delayed = Promise.withResolvers(), finished = Promise.withResolvers()
  const { calls } = await inject(ctx, { novel: [fresh] }, async call => {
    if (call.query === old.title) {
      await delayed.promise
      return { state: 'ok', items: [old] }
    }
    // 同名漫画误投到小说结果，不得出现可收录的错类卡。
    return { state: 'ok', items: [fresh, entry('manga', fresh.title, 941053)] }
  }, call => {
    if (call.query === old.title) finished.resolve()
  })
  await step('挂起旧词，停止后重新提交新词，再释放旧响应', '取消不会写库；旧响应不能覆盖新词、数量、ID 或核对资料，丢弃错类', async () => {
    await discover(p, '小说')
    const requested = p.waitForRequest(r => new URL(r.url()).pathname === '/api/media/search')
    try {
      await submit(p, old.title)
      await requested
      await text(progress(p), '检索中 · 0 / 1 个来源')
      await button(p.locator('.dc'), '停止').click()
      await text(p.locator('.dc-status'), '已中断')
      await submit(p, fresh.title)
      await text(progress(p), '检索完成 · 1 / 1 个来源')
      await text(card(p, 'novel', fresh.sourceId), fresh.title)
    } finally { delayed.resolve() }
    await Promise.race([finished.promise, new Promise((_, reject) => {
      setTimeout(() => reject(new Error('旧响应未释放')), 4000).unref()
    })])
    await settled(p)
    assert.equal(await search(p).inputValue(), fresh.title)
    assert.deepEqual(calls, [old, fresh].map(item => ({ kind: 'novel', source: 'bgm', query: item.title })))
    await text(p.locator('.dc-heading'), '候选作品 · 1')
    assert.equal(await p.locator('.dc-card').count(), 1)
    await verifyReview(p, fresh)
    await shot('fresh')
    await button(review(p), '取消收录').click()
    assert.deepEqual(await snapshot(p), before)
    return calls
  })
  await step('无公开源手动收录，重提相同资料', '明确分类，未发额外搜索，空来源版本只写一条、可打开、无初始进度', async () => {
    const title = '手写的潮汐'
    await search(p).fill(title)
    const add = async () => {
      await button(p.locator('.dc'), '手动收录').click()
      assert.equal(await field(review(p), '作品标题').inputValue(), title)
      await field(review(p), '版本').fill('独立印本')
      await button(review(p), '确认收藏').click()
    }
    await add()
    await text(p.locator('.dc-saved'), title)
    await button(p.locator('.dc-saved'), '打开记录').click()
    await text(p.locator('.ms-editor .ms-title'), '独立印本')
    await back(p)
    await add()
    await text(review(p).getByRole('alert'), '库中已有相同资料')
    const data = await snapshot(p)
    assert.equal(data.mediaShelf.length, 1)
    const [row] = data.mediaShelf
    assert.deepEqual([row.kind, row.title, row.edition, row.sourceRef, row.links, row.position],
      ['novel', title, '独立印本', '', [], blankPosition('novel')])
    assert.deepEqual({ ...data, mediaShelf: [] }, before)
    assert.equal(calls.length, 2)
    await shot('manual-duplicate')
  })
}, 360, 'dark', 'reduce')

const privateName = 'R7Private77391'
const host = 'r7-vault.example.org'
const vault = `https://${host}/book/r7-private-77391`
const launchKey = (kind, id) => `anime-log:launch:1:${kind}:${encodeURIComponent(id)}`
const panel = p => p.locator('dialog.ml-dialog')
const entryState = (p, key) => p.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null'), key)
const opens = p => p.evaluate(() => window.__r7Opens)
function noPrivate(value, where) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value)
  for (const marker of [host, privateName, 'r7-private-77391']) {
    assert(!raw.toLowerCase().includes(marker.toLowerCase()), `${where} 检出私人标记`)
  }
}
async function guard(p) {
  const requests = []
  p.on('request', r => requests.push(r))
  await p.evaluate(() => {
    window.__r7Opens = []
    window.open = (...args) => { window.__r7Opens.push(args); return null }
  })
  const start = p.url()
  return async () => {
    assert.equal(p.url(), start, '不应导航到外部页面或把私链写入地址栏')
    for (const r of requests) {
      noPrivate([r.url(), await r.allHeaders(), r.postDataBuffer()?.toString('utf8')], '请求 URL、头或正文')
      assert.equal(new URL(r.url()).origin, new URL(start).origin)
    }
    return { checkedRequests: requests.length, opened: (await opens(p)).length }
  }
}
async function addPrivate(p, key) {
  const dialog = panel(p)
  await dialog.locator('summary').filter({ hasText: '添加本作私人链接' }).click()
  const save = async (name, url, message) => {
    await field(dialog, '自定义平台名').fill(name)
    await field(dialog, '私人作品链接').fill(url)
    await button(dialog, '保存私人链接').click()
    await text(dialog.getByRole('status'), message)
  }
  await save(privateName, vault + '?token=fictitious', '请填写名称和有效 HTTPS 作品地址')
  assert.equal(await entryState(p, key), null)
  await save(privateName, vault, '已存到本机')
  await save(privateName, vault + '-second', '该名称或链接已存在')
  await save(privateName + 'B', vault, '该名称或链接已存在')
  assert.equal(await dialog.locator('.ml-private').count(), 1)
  await button(dialog, `设为首选 ${privateName}`).click()
  await text(dialog.locator('[data-level=private][data-favorite=true]'), '本作首选')
  const state = await entryState(p, key)
  assert.equal(state.favorite, `local:${privateName}`)
  assert.deepEqual(state.bookmarks.map(b => [b.name, b.url]), [[privateName, vault]])
  assert.deepEqual(await opens(p), [])
  return state
}
async function confirmLaunch(p, target, accept) {
  const confirmation = p.waitForEvent('dialog')
  const click = target.click()
  const d = await confirmation
  const msg = d.message()
  if (accept) await d.accept()
  else await d.dismiss()
  await click
  assert.equal(d.type(), 'confirm')
  assert(msg.includes(host) && msg.includes('请核对域名') && !msg.includes('/book/'), '必须确认私人域名，不展示完整地址')
  assert.deepEqual(await opens(p), accept ? [[vault, '_blank', 'noopener,noreferrer']] : [])
}
async function closePanel(p) {
  await button(panel(p), '关闭平台选择').click()
  await gone(panel(p))
}

scenario('U3-private', 'anime', async ({ p, step, shot }) => {
  const audit = await guard(p)
  const before = await snapshot(p)
  const key = launchKey('anime', 's_solo')
  const resume = p.locator('.mr-card')
  const go = resume.locator('.mr-go')
  const choose = button(resume, '去哪看')
  let original
  await step('继续上次：拒绝签名地址、添加私人页、尝试同名和同址、设首选', '拒绝重复，仅目标季本机有一条；设置不打开、不写库', async () => {
    await category(p, '动画')
    await text(resume, '渡口')
    await text(resume, '已看 4 集')
    assert.equal(await go.count(), 0)
    await choose.click()
    original = await addPrivate(p, key)
    await shot('private-favorite')
    await closePanel(p)
    await text(go, privateName)
    assert.equal(await entryState(p, launchKey('anime', 's_next')), null)
    assert.deepEqual(await snapshot(p), before)
    return audit()
  })
  await step('私人首选：取消一次、确认一次；拦截 window.open，Chromium 切至隔离空页后历史返回',
    '两次均确认域名；只有确认时产生安全新窗口意图，返回原作原进度，八表不变', async () => {
      await confirmLaunch(p, go, false)
      assert.equal((await entryState(p, key)).last, undefined)
      await confirmLaunch(p, go, true)
      assert.equal((await entryState(p, key)).last, original.favorite)
      const start = p.url()
      assert.equal((await opens(p)).length, 1)
      assert.deepEqual(await snapshot(p), before)
      // headless 下强制前台，单独冻结不会产生 visibilitychange。使用隔离器空页做真实跨文档离开与返回。
      const recordVisibility = () => {
        const record = () => sessionStorage.setItem('r7-transition', JSON.stringify([
          ...JSON.parse(sessionStorage.getItem('r7-transition') ?? '[]'), document.visibilityState,
        ]))
        document.addEventListener('visibilitychange', record)
        window.addEventListener('pageshow', record)
      }
      await p.evaluate(recordVisibility)
      await p.addInitScript(() => { window.__r7Opens = []; window.open = (...a) => { window.__r7Opens.push(a); return null } })
      await p.goto(new URL('/__r7_seed__', start).href)
      await p.addInitScript(recordVisibility)
      await p.goBack()
      await shown(p.locator('nav[aria-label="主导航"]'))
      await settled(p)
      const states = await p.evaluate(() => JSON.parse(sessionStorage.getItem('r7-transition')))
      assert.deepEqual(states.slice(-2), ['hidden', 'visible'])
      assert.deepEqual(await opens(p), [], '恢复页面不应再次触发跳转')
      await category(p, '动画')
      await text(resume, '渡口')
      await text(resume, '已看 4 集')
      await text(go, privateName)
      assert.deepEqual(await snapshot(p), before)
      await shot('returned')
      return { states, intentsBeforeLeaving: 1, ...await audit() }
    })
  for (const duplicate of [true, false]) await step(duplicate ? '模拟旧资料中的同名双入口' : '保留失效首选，另有可用私人站点',
    '快捷入口撤销，选择器显示具体原因；不替换首选、不打开其他站、不产生进度', async () => {
      const [first] = original.bookmarks
      const alternate = { ...first, url: vault + '-second', name: duplicate ? first.name : first.name + 'B' }
      const state = { ...original, bookmarks: duplicate ? [first, alternate] : [alternate], last: 'local:' + alternate.name }
      // 只在隔离浏览器播种 UI 已禁止新增的历史冲突。模拟同源另一标签页的 storage 通知。
      await p.evaluate(({ key, state }) => {
        const newValue = JSON.stringify(state)
        localStorage.setItem(key, newValue)
        window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }))
      }, { key, state })
      await gone(go)
      await choose.click()
      await text(panel(p).locator('.ml-hint'), duplicate ? '首选私人链接有重名' : '首选私人链接已不可用')
      assert.equal(await panel(p).locator('.ml-private').count(), state.bookmarks.length)
      assert.equal(await panel(p).locator('[data-favorite=true]').count(), 0)
      await shot(duplicate ? 'collision' : 'expired')
      await closePanel(p)
      assert.equal(await go.count(), 0)
      assert.deepEqual(await entryState(p, key), state)
      assert.deepEqual(await opens(p), [])
      assert.deepEqual(await snapshot(p), before)
      return audit()
    })
}, 390, 'dark', 'reduce')

async function exportBackup(p) {
  // 捕获产品导出动作生成的实际 Blob；不写磁盘，也不走文件系统选择器。
  await p.evaluate(() => {
    document.addEventListener('click', e => {
      const a = e.target.closest('a[download]')
      if (!a?.href.startsWith('blob:')) return
      e.preventDefault()
      window.__r7Export = { name: a.download, body: fetch(a.href).then(r => r.text()) }
    }, true)
  })
  await button(p.locator('.r7-nav-tools'), '设置').click()
  await p.getByRole('tab', { name: '数据', exact: true }).click()
  await p.locator('[data-workflow-control=export_json]').click()
  await p.waitForFunction(() => !!window.__r7Export)
  const { name, body } = await p.evaluate(async () => ({ name: window.__r7Export.name, body: await window.__r7Export.body }))
  await button(p, '关闭设置').click()
  assert.match(name, /^番账备份-\d{8}-\d{4}\.json$/)
  noPrivate(body, '导出 JSON')
  const data = JSON.parse(body)
  assert.equal(data.app, 'anime-log')
  assert.equal(data.version, 1, '无个人记录的旧库完整备份')
  assert.match(data.checksum, /^fnv1a32:[0-9a-f]{8}$/)
  return data
}
async function dialogue({ p, api }) {
  const bodies = []
  const answer = '灯市样本只读查证完成'
  const question = '请从片名的意境谈谈夜景的色彩搭配'
  const model = 'R7 样本模型'
  await p.route(new URL(p.url()).origin + '/api/assistant/**', route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path !== '/api/assistant/status' && path !== '/api/assistant/step') return route.fallback()
    api.push({ path, method: req.method(), source: '虚构模型' })
    if (path.endsWith('/status')) return route.fulfill({ json: { ok: true, model, configured: true, appActions: true } })
    if (req.method() !== 'POST') return route.fallback()
    bodies.push(req.postDataJSON())
    const next = bodies.length === 1 ? { kind: 'library', args: { title: null, status: null, view: 'titles' } }
      : { kind: 'answer', args: { message: answer, sources: null } }
    return route.fulfill({ json: { ok: true, model, next } })
  })
  await button(p.locator('.r7-nav-tools'), 'AI 助手').click()
  await text(p.locator('.ai-model'), model)
  await field(p, '发给番账 AI 助手').fill(question)
  await button(p, '发送').click()
  await shown(p.getByText(answer, { exact: true }))
  assert.equal(bodies.length, 2)
  noPrivate(bodies, '模型输入或查库结果')
  assert(bodies.every(b => b.text === question && b.turnId && b.turnId === bodies[0].turnId))
  assert.deepEqual(bodies[0].observations, [])
  const [result] = bodies[1].observations
  assert.equal(result.tool, 'library')
  assert.equal(result.scope, 'private')
  assert.match(JSON.stringify(result.facts), /行灯记|灯市初章/, '必须实际读到设了私人首选的作品')
  return { posts: bodies.length, libraryFacts: result.facts.length }
}

scenario('U3-boundary', 'mixed', async ctx => {
  const { p, step, shot } = ctx
  const audit = await guard(p)
  const before = await snapshot(p)
  const bookKey = launchKey('novel', recordId('old')), animeKey = launchKey('anime', 's_first')
  await step('旧译本添加私人首选，经平台选择器取消；新译本与动画分别核对', '译本不串首选，动画同名书签独立保存，八表无私人信息', async () => {
    await category(p, '小说')
    const book = await editor(p, 'old')
    await button(book, '去哪读').click()
    await text(panel(p).locator('.ml-work'), '旧译本')
    await addPrivate(p, bookKey)
    await confirmLaunch(p, panel(p).locator('.ml-private'), false)
    await closePanel(p)
    await button(book, '返回上一页').click()
    await gone(book)
    const other = await editor(p, 'new')
    await button(other, '去哪读').click()
    await text(panel(p).locator('.ml-work'), '新译本')
    assert.equal(await panel(p).locator('.ml-private, [data-favorite=true]').count(), 0)
    assert.equal(await entryState(p, launchKey('novel', recordId('new'))), null)
    await closePanel(p)
    await button(other, '返回上一页').click()
    await gone(other)
    await category(p, '动画')
    await text(p.locator('.mr-card'), '灯市初章')
    await button(p.locator('.mr-card'), '去哪看').click()
    await addPrivate(p, animeKey)
    await closePanel(p)
    assert.deepEqual(await snapshot(p), before)
    noPrivate(await snapshot(p), '八表')
    return audit()
  })
  await step('含本机私链的隔离库实际导出 JSON', '生产导出含两译本、季、进度、校验值，不含私人域名、路径、别名', async () => {
    const backup = await exportBackup(p)
    for (const table of ['works', 'seasons', 'logs', 'mediaShelf']) assert.deepEqual(backup[table], before[table])
    await shot('exported')
    return { version: backup.version, mediaShelf: backup.mediaShelf.length, seasons: backup.seasons.length, ...await audit() }
  })
  await step('虚构模型请求本机查库再答复', '真实前端发两次 POST，第二次含本机作品证据，均无私人域名、路径、别名', async () => {
    const result = await dialogue(ctx)
    await shot('assistant')
    await button(p, '关闭 AI 助手').click()
    for (const key of [bookKey, animeKey]) assert.equal((await entryState(p, key)).bookmarks[0].url, vault)
    assert.deepEqual(await snapshot(p), before)
    assert.deepEqual(await opens(p), [])
    return { ...result, ...await audit() }
  })
})

scenario('U3-destinations', 'empty', async ctx => {
  const { p, step, shot } = ctx
  const audit = await guard(p)
  const before = await snapshot(p)
  const title = '灯塔索引'
  const book = { ...entry('novel', title, 'Q934421'), source: 'wikidata', sourceType: 'item',
    pageUrl: 'https://www.wikidata.org/wiki/Q934421', qidianId: '935731' }
  const { calls } = await inject(ctx, {}, call => call.source === 'wikidata' ? { state: 'ok', items: [book] } : undefined)
  await step('误贴私人网址和带签名的词；改为公开标题，手动单源补查', '前两次阻止提交，补查仅增加维基数据；不带年份、不改常用范围', async () => {
    await discover(p, '小说')
    for (const input of [vault, title + '?token=fictitious']) {
      await submit(p, input)
      await text(p.locator('.dc [role=alert]'), '请勿发送网址、路径或私人信息')
    }
    await search(p).fill('')
    await settled(p)
    assert.equal(await p.locator('.dc-history').count(), 0)
    assert.deepEqual(calls, [])
    await submit(p, title + ' 2024')
    await text(progress(p), '检索完成 · 1 / 1 个来源')
    await text(p.locator('.dc-empty'), '所选来源没有匹配作品')
    assert.deepEqual(calls, [{ kind: 'novel', source: 'bgm', query: title }])
    await p.locator('.dc-progress summary').click()
    await button(p, '小说补查维基数据').click()
    await text(progress(p), '检索完成 · 2 / 2 个来源')
    await text(p.locator('.dc-card'), '维基数据 #Q934421')
    assert.deepEqual(calls, ['bgm', 'wikidata'].map(source => ({ kind: 'novel', source, query: title })))
    assert.equal(await p.evaluate(() => localStorage.getItem('anime-log:media:sources:1:novel')), null)
    return audit()
  })
  await step('核对直达、资料和站内搜索；将只有资料的入口标星', '只检查 href，不导航；资料不能冒充作品页，不自动转去可用站点', async () => {
    await button(p.locator('.dc-card'), '去哪读').click()
    const dialog = panel(p)
    for (const heading of ['可直达', '作品资料 · 仅供查阅', '去平台搜索 · 不代表已收录']) await text(dialog, heading)
    const links = await dialog.locator('.ml-entry a').evaluateAll(nodes => nodes.map(a => ({
      level: a.parentElement.dataset.level, href: a.href, target: a.target, rel: a.rel, referrer: a.referrerPolicy,
    })))
    const urls = level => links.filter(l => l.level === level).map(l => l.href)
    assert.deepEqual(urls('work'), [`https://www.qidian.com/book/${book.qidianId}/`])
    assert.deepEqual(urls('info'), [book.pageUrl])
    assert.deepEqual(urls('episode'), [])
    assert(urls('search').includes('https://www.qidian.com/search?kw=' + encodeURIComponent(title)))
    for (const link of links) {
      assert.equal(new URL(link.href).protocol, 'https:')
      assert.equal(link.target, '_blank')
      assert.deepEqual(link.rel.split(' ').sort(), ['noopener', 'noreferrer'])
      assert.equal(link.referrer, 'no-referrer')
    }
    const info = dialog.locator('[data-level=info]')
    await info.getByRole('button', { name: /^设为首选/ }).click()
    await text(dialog.locator('.ml-hint'), '只有资料页')
    assert.equal(await dialog.locator('[data-favorite=true]').count(), 0)
    await shot('destinations')
    await closePanel(p)
    assert.deepEqual(await opens(p), [])
    assert.deepEqual(await snapshot(p), before)
    assert.equal(calls.length, 2)
    return { levels: links.map(l => l.level), ...await audit() }
  })
}, 360)

scenario('U2-expired', 'novel', async ctx => {
  const { p, step, shot } = ctx
  const before = await snapshot(p)
  const item = entry('anime', novel, 953787)
  const items = { anime: [item] }
  const { calls, subjects } = await inject(ctx, items)
  await step('发现显示已有小说，关闭试用再用同词检索', '原书架保留但不可见，检索和手动收录仅限动画，不因旧词自动外发', async () => {
    await discover(p)
    await search(p).fill(novel)
    await text(p.locator('.dc-local'), '旧译本')
    await button(p.locator('.r7-nav-tools'), '设置').click()
    await p.getByRole('tab', { name: '数据', exact: true }).click()
    await p.getByRole('checkbox', { name: '试用影视书架' }).uncheck()
    await button(p, '关闭设置').click()
    await gone(p.getByRole('group', { name: '作品分类' }))
    await text(p.locator('.dc'), '动画 · 按标题查找')
    assert.doesNotMatch(await p.locator('.dc').innerText(), /小说|漫画|旧译本|书架|分类查找/)
    await search(p).fill(novel)
    await button(p.locator('.dc'), '手动收录').click()
    await shown(review(p).getByRole('combobox', { name: '动画类型', exact: true }))
    assert.equal(await review(p).getByRole('combobox').count(), 1)
    assert.doesNotMatch(await review(p).innerText(), /^(作品分类|小说|漫画)$/m)
    assert.deepEqual(await review(p).locator('option').evaluateAll(opts => opts.map(o => o.value)), ['tv', 'movie', 'ova', 'short', 'comic', 'other'])
    await button(review(p), '取消收录').click()
    assert.deepEqual(calls, [])
    await submit(p, novel)
    await text(progress(p), '检索完成 · 1 / 1 个来源')
    assert.deepEqual(calls, [{ kind: 'anime', source: 'bgm', query: novel }])
    assert.equal(await p.locator('.dc-local, .dc-versions, [data-media-ref]').count(), 0)
    await text(card(p, 'anime', item.seasonId), novel)
    assert.deepEqual(await snapshot(p), before)
    await shot('anime-only')
    return calls
  })
  await step('Bangumi 详情失效，重试原编号后取消收录', '显式失败、不换版、不自动写库；同号重试恢复，撤销回原词原卡', async () => {
    items.anime = []
    const target = card(p, 'anime', item.seasonId)
    await button(target, '查看条目').click()
    const details = p.getByRole('dialog', { name: 'Bangumi 条目详情' })
    await text(details.locator('.bgm-error'), '条目已失效')
    assert.equal(await details.locator('a.bgm-open').count(), 0)
    assert.deepEqual(subjects, [item.seasonId])
    assert.deepEqual(await snapshot(p), before)
    await shot('expired')
    items.anime = [item]
    await button(details, '重试').click()
    await text(details, '灯塔的守护者')
    assert.deepEqual(subjects, [item.seasonId, item.seasonId])
    assert.equal(await details.locator('a.bgm-open').getAttribute('href'), `https://bgm.lat/subject/${item.seasonId}`)
    await button(details, `核对并收藏 · #${item.seasonId}`).click()
    const preview = p.locator('dialog.collect-preview')
    await shown(button(preview, '确认收录'))
    await p.keyboard.press('Escape')
    await gone(preview)
    await button(p, '返回番账').click()
    await shown(button(target, '核对并收藏'))
    assert.equal(await search(p).inputValue(), novel)
    assert.equal(calls.length, 1)
    assert(subjects.every(id => id === item.seasonId))
    assert.deepEqual(await snapshot(p), before)
    return { subjects, searches: calls.length }
  })
}, 320, 'light', 'reduce')

// 新路径额外验证，上一版的专区详情、分页、重复和权限用例全部保留。
async function reachable(locator) {
  await shown(locator)
  assert(await locator.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }), '无需滚动即可操作：' + locator)
}

for (const width of [320, 390, 1366]) scenario(`UX-entry-${width}`, 'empty', async ctx => {
  const { p, step, shot, api } = ctx
  const term = '《溪桥 1984》 2024 作者：青灯'
  const saved = p.locator('.dc-saved'), shelf = p.locator('.ms-dialog')
  const manual = button(p.locator('.cl-toolbar'), '手动添加')
  const add = button(p.locator('.dc'), '手动收录')
  const form = review(p)
  await step('库内带限定词手动添加 → 原词找资料', '直达预填表单，不主动查询；关闭、再查不串状态', async () => {
    await category(p, '小说')
    await button(p, '搜索作品库').click()
    const library = p.getByRole('searchbox', { name: '搜索小说收藏' })
    await library.fill(term)
    await shown(manual)
    await button(p.locator('.cl-empty'), '用搜索词添加小说').click()
    await shown(field(shelf, '作品名'))
    assert.equal(await field(shelf, '作品名').inputValue(), '溪桥 1984')
    assert.equal(await field(shelf, '年份').inputValue(), '2024')
    assert.equal(await field(shelf, '作者 / 笔名').inputValue(), '青灯')
    assert(await field(shelf, '作品名').evaluate(n => n === document.activeElement))
    await reachable(field(shelf, '当前章数'))
    await reachable(button(shelf, '确认收藏'))
    await shot('prefill')
    await button(shelf, '返回书架').click()
    assert.equal(await field(shelf, '作品标题').inputValue(), term)
    await button(shelf, '手动添加').click()
    assert.equal(await field(shelf, '作品名').inputValue(), '溪桥 1984')
    await button(shelf, '关闭影视书架').click()
    assert.equal(await library.inputValue(), term)
    await button(p, '到发现查找').click()
    assert.equal(await search(p).inputValue(), term)
    await search(p).fill('另一本')
    await button(p, '← 返回原任务').click()
    await button(p, '到发现查找').click()
    assert.equal(await search(p).inputValue(), term)
    await button(p, '小说分类查找').click()
    await shown(button(shelf, '手动添加'))
    assert.equal(await field(shelf, '作品标题').inputValue(), term)
    await button(shelf, '关闭影视书架').click()
    assert.equal((await snapshot(p)).mediaShelf.length, 0)
  })
  let key
  await step('带词收藏并记进度 → 明天计划', '只写一次版本、一次足迹；日期快选不自动保存；取消保护不误删', async () => {
    await add.click()
    assert.equal(await field(form, '作品标题').inputValue(), '溪桥 1984')
    await field(form, '版本').fill('春季版')
    await field(form, '当前章数').fill('7')
    await p.keyboard.press('Escape')
    await text(form.getByRole('alert'), '未保存')
    await button(form, '继续编辑').click()
    assert.equal(await field(form, '当前章数').inputValue(), '7')
    assert.equal(await field(form, '版本').inputValue(), '春季版')
    await shot('review')
    await reachable(button(form, '收藏并记进度'))
    await button(form, '收藏并记进度').click()
    await text(saved, '已收藏 · 溪桥 1984')
    await shot('saved')
    await reachable(button(saved, '加计划'))
    const data = await snapshot(p)
    assert.equal(data.mediaShelf.length, 1)
    const [book] = data.mediaShelf
    assert.deepEqual([book.author, book.edition, book.year, book.position.number], ['青灯', '春季版', '2024', 7])
    key = 'record:' + book.id
    assert.deepEqual(data.recordEvents.map(r => [r.recordId, r.before.number, r.after.number]), [[book.id, 0, 7]])
    await button(saved, '加计划').click()
    const plan = p.locator('dialog.r7-plan')
    await text(plan, '春季版')
    const tomorrow = plan.locator('.r7-plan-quick button').filter({ hasText: '明天' })
    await tomorrow.click()
    const day = await tomorrow.locator('time').getAttribute('datetime')
    assert.equal(await plan.locator('input').inputValue(), day)
    assert.deepEqual(await snapshot(p), data)
    await shot('plan')
    await reachable(button(plan, '加入日程'))
    await button(plan, '加入日程').click()
    await text(plan, '已加入日程')
    await button(plan, '取消这天的计划').click()
    await shown(button(plan, '确认取消'))
    await button(plan, '保留计划').click()
    await button(plan, '关闭计划').click()
    assert.deepEqual((await snapshot(p)).personalPlans.map(r => [r.target, r.day, r.deletedAt]), [[key, day, undefined]])
  })
  await step('连续手录 → 对照已有版本', '上一部的标题、作者、版本和进度不会复制；打开已有记录不写入', async () => {
    await button(saved, '再录一部').click()
    for (const label of ['作品标题', '出版年份', '作者', '版本', '当前章数']) assert.equal(await field(form, label).inputValue(), '')
    assert(await field(form, '作品标题').evaluate(n => n === document.activeElement))
    await field(form, '作品标题').fill('山谷来信')
    await button(form, '确认收藏').click()
    await text(saved, '山谷来信')
    const data = await snapshot(p)
    assert.equal(data.mediaShelf.length, 2)
    assert.equal(data.recordEvents.length, 1)
    await add.click()
    await text(form.locator('.dc-compare'), '春季版')
    await field(form, '当前章数').fill('3')
    await form.locator('.dc-compare button').click()
    await text(form.getByRole('alert'), '草稿进度不会写入')
    await p.keyboard.press('Escape')
    assert.equal(await field(form, '当前章数').inputValue(), '3')
    await form.locator('.dc-compare button').click()
    await button(form, '放弃更改').click()
    assert.equal(await field(shelf, '当前章数').inputValue(), '7')
    await button(shelf, '关闭影视书架').click()
    assert.deepEqual(await snapshot(p), data)
    assert(!api.some(r => r.path.includes('search')))
  })
  await step('返回原任务 → 按收录前的搜索词找回版本', '不必清掉作者、书名号或年份；只匹配目标版本，直接定位到原进度', async () => {
    await button(p, '← 返回原任务').click()
    assert.equal(await p.getByRole('searchbox', { name: '搜索小说收藏' }).inputValue(), term)
    const result = p.locator('.cl-card')
    await text(result, '溪桥 1984')
    await text(result, '春季版')
    await text(result, '7')
    assert.equal(await result.count(), 1)
    await shot('found')
  })
  await step('补记最近版本 → 改选并保留草稿 → 确认', '不搜索也能找到刚才那一版，明确保存才写入', async () => {
    await area(p, '足迹')
    assert.equal(await p.locator('.trail-page select[aria-label=作品分类]').inputValue(), 'all')
    await button(p, '补记').click()
    const edit = p.locator('.trail-editor')
    const before = await snapshot(p)
    await text(edit.locator('.trail-search'), '最近记录')
    await shot('recent')
    await field(edit, '查找收藏').fill(term)
    await text(edit.locator('.trail-search'), '匹配结果 · 1')
    await field(edit, '查找收藏').fill('')
    await edit.locator('.trail-choice').filter({ hasText: '春季版' }).click()
    assert.equal(await edit.locator('select').first().inputValue(), key)
    await field(edit, '第几章').fill('8')
    await field(edit, '查找收藏').fill('山谷')
    await field(edit, '查找收藏').press('Enter')
    await button(edit, '继续编辑').click()
    assert.equal(await field(edit, '第几章').inputValue(), '8')
    assert.deepEqual(await snapshot(p), before)
    await button(edit, '确认补记').click()
    await gone(edit)
    const data = await snapshot(p)
    assert.equal(data.recordEvents.length, 2)
    assert.deepEqual(data.recordEvents.map(r => 'record:' + r.recordId), [key, key])
    assert.equal(data.mediaShelf.find(r => 'record:' + r.id === key).position.number, 8)
  })
}, width, width === 390 ? 'light' : 'dark', width === 1366 ? 'no-preference' : 'reduce')

scenario('UX-library-direct', 'empty', async ({ p, step, shot, api }) => {
  const manual = button(p.locator('.cl-toolbar'), '手动添加')
  const shelf = p.locator('.ms-dialog'), form = review(p)
  const term = '《候鸟 1999》 2024'
  const library = p.getByRole('searchbox', { name: '搜索全部收藏' })
  await step('全部收藏 → 带词收录动画', '不跳转发现；取消、重开保留题名和年份；首次保存后打开精确新季', async () => {
    await category(p, '全部')
    await button(p, '搜索作品库').click()
    await library.fill(term)
    const start = async () => {
      await manual.click()
      await button(p.locator('.cl-panel'), '动画').click()
      assert.equal(await field(form, '作品标题').inputValue(), '候鸟 1999')
      assert.equal(await field(form, '年份').inputValue(), '2024')
    }
    await start()
    await field(form, '已看集数').fill('9')
    await p.keyboard.press('Escape')
    await button(form, '放弃更改').click()
    await gone(form)
    assert.equal(await library.inputValue(), term)
    assert.equal((await snapshot(p)).works.length, 0)
    await start()
    assert.equal(await field(form, '已看集数').inputValue(), '')
    await field(form, '已看集数').fill('2')
    await button(form, '收藏并记进度').click()
    await text(p.locator('.hero-info h2'), '候鸟 1999')
    await text(p.locator('.prog-num b'), /^2$/)
    const data = await snapshot(p)
    assert.equal(data.seasons.length, 1)
    assert.deepEqual(data.logs.map(row => [row.seasonId, row.toEp]), [[data.seasons[0].id, 2]])
    assert(await p.locator('.sheet-mask .sheet').evaluate(el => el.contains(document.activeElement)))
    await p.keyboard.press('Escape')
    await gone(p.locator('.hero-info'))
    assert.equal(await library.inputValue(), term)
    assert(await manual.evaluate(el => el === document.activeElement))
    await text(p.locator('.cl-card'), '候鸟 1999')
    await shot('anime')
  })
  await step('同名漫画 → 连录重复版本 → 打开旧版', '查重拦截且不修改原进度，确认放弃重复草稿后直接回到第 5 话', async () => {
    await button(p, '关闭搜索').click()
    await category(p, '漫画')
    await manual.click()
    await field(shelf, '作品名').fill('候鸟 1999')
    await field(shelf, '当前话数').fill('5')
    await button(shelf, '确认收藏').click()
    await button(shelf, '再录一部').click()
    const before = await snapshot(p)
    assert.equal(before.mediaShelf.length, 1)
    assert.equal(before.recordEvents.length, 1)
    await field(shelf, '作品名').fill('候鸟 1999')
    await field(shelf, '当前话数').fill('9')
    await button(shelf, '确认收藏').click()
    await text(shelf.locator('.ms-duplicates'), '第5话')
    await shot('duplicate')
    await button(shelf, '打开已有记录').click()
    await text(shelf.locator('.ms-discard'), '草稿进度不会写入')
    await button(shelf, '放弃更改').click()
    await shown(button(shelf, '保存进度'))
    assert.equal(await field(shelf, '当前话数').inputValue(), '5')
    assert.deepEqual(await snapshot(p), before)
    assert(!api.some(call => call.path.includes('search')))
  })
}, 320, 'light', 'reduce')

scenario('UX-anime-direct', 'empty', async ctx => {
  const { p, step, shot } = ctx
  const item = entry('anime', '灯塔的守护者'), items = { anime: [item] }
  const { calls, subjects } = await inject(ctx, items)
  await discover(p, '动画')
  await submit(p, item.title)
  const target = card(p, 'anime', item.seasonId), preview = p.locator('dialog.collect-preview')
  const before = await snapshot(p)
  await step('发现动画候选 → 失效后重试', '无需绕到专区，原编号详情未核实时绝不提交', async () => {
    await shown(target)
    items.anime = []
    await button(target, '核对并收藏').click()
    await text(preview.getByRole('alert'), '未能核实原条目')
    assert(await button(preview, '确认收录').isDisabled())
    await button(preview, '取消').click()
    assert.deepEqual(await snapshot(p), before)
    items.anime = [item]
  })
  await step('原卡直接预览、收藏并记进度，打开正确季', '不重复搜索；拒绝越界，确认前零写；只增加单季及一条进度', async () => {
    await button(target, '核对并收藏').click()
    await text(preview, '潮汐')
    await field(preview, '已看集数').fill('13')
    await text(preview.getByRole('alert'), '0 至 12')
    assert(await button(preview, '确认收录').isDisabled())
    await field(preview, '已看集数').fill('4')
    assert.deepEqual(await snapshot(p), before)
    await shot('direct')
    await reachable(button(preview, '收藏并记进度'))
    await button(preview, '收藏并记进度').click()
    await gone(preview)
    await text(target, '已在库')
    await text(p.locator('.dc-saved'), item.title)
    assert.equal(calls.length, 1)
    assert.deepEqual(subjects, [item.seasonId, item.seasonId])
    const data = await snapshot(p)
    assert.equal(data.seasons.length, 1)
    const [season] = data.seasons
    assert.deepEqual([season.sourceId, season.watchedEps, season.status], [item.seasonId, 4, 'watching'])
    assert.deepEqual(data.logs.map(r => [r.seasonId, r.toEp]), [[season.id, 4]])
    await button(p.locator('.dc-saved'), '打开记录').click()
    await text(p.locator('.hero-info h2'), item.title)
    await text(p.locator('.prog-num b'), /^4$/)
    await p.keyboard.press('Escape')
    await shown(target)
    assert.deepEqual(await snapshot(p), data)
  })
}, 360, 'dark', 'reduce')

await main()
