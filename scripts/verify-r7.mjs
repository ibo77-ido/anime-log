/**
 * R7 A / U1 / G1–G6 隔离回归。根目录执行（先由集成方构建 dist）：
 *   $env:PLAYWRIGHT_MODULE='<本机已安装的 playwright 包目录>'
 *   node scripts/verify-r7.mjs
 *   node scripts/verify-r7.mjs --only=G6              # 情景名前缀；部分运行不算全量
 *   node scripts/verify-r7.mjs --check-fixtures       # 只验夹具，不启动浏览器
 * 只预览 dist；无 API 代理、外网、真实账号或现有浏览器资料。日志和截图均标注模拟性质。
 */
import assert from 'node:assert/strict'
import { blankPosition } from '../shared/media-shelf.mjs'
import { checkedJournal, mergeJournal } from '../shared/journal.mjs'
import {
  sizes, allAreas, allCategories, byId, recordId, record, first, second,
  story, opening, secret, otherSecret, branch, novel, drama, manga,
  doc, original, live, snapshotTables, legacy, journal, button, card,
  row, graph, picker, labels, shown, gone, text, category,
  area, editor, openGraph, snapshot, waitForWrite, settled, firstScreen, track,
  scenario, main,
} from './r7-browser.mjs'

async function matrix({ p, step, shot, width, theme, motion }) {
  await step('四区与平级分类', '主导航与分类各仅一组选中；两种主题与动效偏好实际生效', async () => {
    const nav = p.locator('nav[aria-label="主导航"]')
    const tools = p.locator('nav[aria-label="入口"]')
    await shown(button(tools, 'AI 助手'))
    await shown(button(tools, '设置'))
    const types = p.locator('[aria-label="作品分类"]')
    assert.deepEqual(await labels(nav.locator('button')), allAreas)
    assert.deepEqual(await labels(types.locator('button')), allCategories)
    assert.deepEqual(await labels(nav.locator('[aria-current=page]')), ['作品库'])
    await category(p, '全部')
    await shown(card(p, original))
    await text(p.locator('.cl-resume'), '旧译本')
    if (width === 320 || width === 360) await firstScreen(p, 2, '.cl-card', '.cl-quick')
    assert.equal(await card(p, record('removed')).count(), 0)
    assert.equal(await p.locator('.cl-card').count(), 13, '6 部动画 + 7 个未移除书架版本')
    const prefs = await p.evaluate(() => {
      const active = document.querySelector('.r7-categories [aria-pressed=true]')
      const seconds = getComputedStyle(active).transitionDuration.split(',').map(t => parseFloat(t))
      return { width: innerWidth, theme: document.documentElement.dataset.theme,
        reduce: matchMedia('(prefers-reduced-motion: reduce)').matches, transition: Math.max(...seconds) }
    })
    assert.equal(prefs.width, width)
    assert.equal(prefs.theme, theme)
    assert.equal(prefs.reduce, motion === 'reduce')
    if (prefs.reduce) assert.equal(prefs.transition, 0)
    else assert(prefs.transition > 0)
    await shot('library')
    return prefs
  })
  await step('六类与分类切换', '影视四种记录单位；漫画番外、小说版本和动画类型互不污染', async () => {
    await category(p, '影视')
    await text(card(p, live), '第7集')
    await text(card(p, record('show')), /2024-09-18.*第5期.*下段/)
    await text(card(p, record('doc')), /第2集.*2:12/)
    await text(card(p, record('movie')).locator('.cl-quick'), '看完')
    assert.equal(await p.locator('.cl-card').count(), 4)
    await category(p, '漫画')
    await text(card(p, record('comic')), /十四点五话.*番外.*第8页/)
    assert.equal(await p.locator('.cl-card').count(), 1)
    await category(p, '小说')
    await text(card(p, original), '第6章')
    assert.equal(await p.locator('.cl-card').count(), 2)
    const e = await editor(p, 'old')
    assert.equal(await e.getByLabel('当前章数', { exact: true }).inputValue(), '6')
    await shot('edition')
    await button(p, '关闭影视书架').click()
    await gone(e)
    await category(p, '动画')
    await shown(row(p, 's_first'))
    await button(p, '筛选和排序').click()
    await shot('filters')
    const result = await track(p, motion)
    await button(p, '关闭筛选').click()
    await shown(row(p, 's_first'))
    await shot('anime')
    return result
  })
  await step('动画详情→图谱→番外→双作品', '图与手机清单分别可用；两段来源同向、没有横溢', async () => {
    const g = await openGraph(p)
    if (width > 760) await button(g, '关系全景').click()
    await text(g.locator('.wn-hero'), /已看 8\s*\/\s*12 集/)
    if (width === 1440 && theme === 'light') {
      const hero = g.locator('.wn-card.wn-primary[data-focus=true]')
      await hero.hover()
      await settled(p)
      assert.equal(await hero.locator('.wn-copy b').evaluate(el => getComputedStyle(el).color), 'rgb(253, 252, 255)', '浅色主题主海报悬停时标题保持高对比浅色')
    }
    await shot('network')
    await chooseBranch(g, width)
    await text(g.locator('.wn-hero h2'), branch)
    await button(g, '返回上一步').click()
    await text(g.locator('.wn-hero h2'), opening)
    await compare(g, first, live)
    await commonOrigin(g)
    await shot('compare')
    await button(g, '关闭作品关系网').click()
    await gone(g)
    await text(p.locator('.hero-info h2'), story)
  })
}
for (const [width] of sizes) for (const theme of ['light', 'dark']) for (const motion of ['no-preference', 'reduce']) {
  scenario(`UI-${width}-${theme}-${motion}`, 'network', matrix, width, theme, motion)
}

scenario('A-empty', 'empty', async ({ p, step, shot }) => {
  await step('空库→找第一部→四区往返', '无伪造收藏、最近记录或关系；空态有可用入口且返回仍为空库', async () => {
    await category(p, '全部')
    const empty = p.locator('.cl-empty')
    await text(empty, '还没有收藏')
    await shown(button(p.locator('.cl-toolbar'), '手动添加'))
    assert.equal(await p.locator('.cl-resume,.cl-card').count(), 0)
    await shot('empty')
    await button(empty, '找第一部').click()
    await shown(p.locator('.r7-nav[data-area=discover]'))
    await shot('discover')
    for (const name of ['日程', '足迹', '作品库']) { await area(p, name); await shot(name) }
    await text(empty, '还没有收藏')
    for (const [store, rows] of Object.entries(await snapshot(p))) assert.equal(rows.length, 0, store)
  })
}, 320, 'light', 'reduce')

scenario('A-novel', 'novel', async ({ p, step, shot }) => {
  await step('纯小说旧库→版本详情→返回', '无动画也能显示本机第 6 章；不能凭旧位置补造足迹', async () => {
    await category(p, '小说')
    await text(card(p, original), '第6章')
    await shot('only-novel')
    const e = await editor(p, 'old')
    assert.equal(await e.getByLabel('页码', { exact: true }).inputValue(), '17')
    await button(p, '关闭影视书架').click()
    await gone(e)
    await shown(card(p, original))
    const data = await snapshot(p)
    assert.deepEqual([data.works.length, data.mediaShelf.length, data.recordEvents.length], [0, 1, 0])
    assert.equal(byId(data.mediaShelf, recordId('old')).position.number, 6)
  })
}, 390, 'dark', 'reduce')

for (const width of [320, 360]) scenario(`U1-legacy-${width}`, 'anime', async ({ p, step, shot }) => {
  await step('v8 纯动画库首屏直接 +1', '不切分类、不先开详情；完整可操作记录 320≥1、360≥2；只新增一条 4→5 记录', async () => {
    const target = row(p, 's_solo')
    await shown(target)
    const visible = await firstScreen(p, width === 320 ? 1 : 2, '.row', '.bump')
    await shot('before')
    await button(target, '记录一集，当前 4').click()
    await shown(button(target, '记录一集，当前 5'))
    const data = await waitForWrite(p, ['works', 'seasons', 'logs'], s => assert.equal(byId(s.seasons, 's_solo').watchedEps, 5))
    assert.equal(byId(data.seasons, 's_next').watchedEps, 3)
    assert.equal(data.logs.length, 3)
    assert.equal(data.logs.filter(l => l.seasonId === 's_solo' && l.fromEp === 4 && l.toEp === 5).length, 1)
    assert.deepEqual(data.works.map(w => w.type), ['tv', 'tv'])
    return { visible, progress: 5, logCount: data.logs.length }
  })
  await step('封面墙→动画详情→返回列表', '同一作品、同一进度，返回不清空视图偏好', async () => {
    await button(p, '切换到封面墙').click()
    const tile = p.locator('.tile').filter({ hasText: '渡口' })
    await text(tile.locator('.tile-prog'), /5\s*\//)
    await tile.click()
    await text(p.locator('.hero-info h2'), '渡口')
    await p.keyboard.press('Escape')
    await gone(p.locator('.hero-info'))
    await shown(tile)
    await shot('wall')
    await button(p, '切换到列表').click()
    await shown(button(row(p, 's_solo'), '记录一集，当前 5'))
  })
}, width, 'dark', 'reduce')

scenario('U1-thousand', 'thousand', async ({ p, step, shot }) => {
  await step('千季跨类库→加载更多→锚点→封面墙', '1000 季数据完整，第二批内容可达、返回保持焦点与位置', async () => {
    const start = performance.now()
    await category(p, '全部')
    await text(p.locator('.cl-count'), /1000 部\s*\/\s*1000 季/)
    const cards = p.locator('.cl-card')
    const initial = await cards.count()
    assert(initial > 0 && initial < 1000)
    await p.locator('.cl-more').click()
    await shown(cards.nth(initial))
    const id = await cards.nth(initial).getAttribute('data-group')
    const anchor = card(p, id).locator('.cl-summary')
    await anchor.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await settled(p)
    const before = (await anchor.boundingBox()).y
    await anchor.click()
    await text(p.locator('.hero-info h2'), '远航')
    await p.keyboard.press('Escape')
    await gone(p.locator('.hero-info'))
    await shown(anchor)
    await settled(p)
    assert(await anchor.evaluate(el => el === document.activeElement), '返回未恢复第二批原卡焦点')
    const after = (await anchor.boundingBox()).y
    assert(Math.abs(after - before) <= 2, `锚点偏移：${after - before}px`)
    await button(p, '切为封面墙').click()
    await shown(p.locator('.cl-wall'))
    assert(await anchor.evaluate(el => {
      const r = el.getBoundingClientRect()
      return r.bottom > document.querySelector('.cl-toolbar').getBoundingClientRect().bottom && r.top < innerHeight
    }), '切墙后原项应在可视区')
    await shot('wall')
    return { initial, id, before, after, flowMs: Math.round(performance.now() - start) }
  })
  await step('跨批搜索长标题→切分类→回原筛选', '能找到第 1000 季，查询只在原分类保留，清空后全库不丢失', async () => {
    await button(p, '搜索作品库').click()
    const input = p.locator('.cl-search input')
    await input.fill('最后一班')
    await shown(card(p, 'work:w_long_1000'))
    assert.equal(await p.locator('.cl-card').count(), 1)
    await shot('last')
    await category(p, '小说')
    await text(p.locator('.cl-empty'), '还没有收藏')
    assert.equal(await input.count(), 0)
    await category(p, '全部')
    assert.equal(await input.inputValue(), '最后一班')
    await shown(p.locator('.cl-wall [data-group="work:w_long_1000"]'))
    await input.fill('')
    await text(p.locator('.cl-count'), /1000 季/)
    const { seasons } = await snapshot(p, ['seasons'])
    assert.equal(seasons.length, 1000)
  })
}, 390, 'light', 'reduce')

const directions = elements => elements.evaluateAll(nodes => nodes.map(n => [...n.children]
  .map(el => (el.querySelector('.wn-end-title') ?? el).textContent.trim())))
const pathSteps = g => directions(g.locator('.wn-step .wn-direction'))
const ledger = g => directions(g.locator('.wn-ledger .wn-direction'))
const directOrigins = [[novel, '改编版本', opening], [novel, '改编版本', drama]]
const alternate = [[opening, '番外', branch], [manga, '改编版本', branch], [novel, '改编版本', manga], [novel, '改编版本', drama]]
const graphCard = (g, name) => g.locator('.wn-card').filter({ has: g.page().getByText(name, { exact: true }) })
const shield = g => g.getByRole('switch', { name: '防剧透' })
async function chooseBranch(g, width) {
  if (width <= 760) {
    assert.equal(await g.locator('.wn-viewport').count(), 0)
    const item = g.locator('.wn-mobile .wn-link').filter({ hasText: branch })
    await text(item.locator('.wn-pill'), '番外')
    await item.locator('.wn-jump').click()
  } else {
    await text(g.locator('.wn-card[aria-current=true] .wn-copy b'), opening)
    await graphCard(g, branch).click()
    await text(g.locator('.wn-card[data-focus=true] .wn-copy b'), branch)
  }
  await text(g.locator('.wn-hero h2'), branch)
  await text(g.locator('h1'), opening)
}
async function pair(g, a, b) {
  await picker(g, 'A').selectOption(a)
  await picker(g, 'B').selectOption(b)
  assert.deepEqual(await Promise.all(['A', 'B'].map(key => picker(g, key).inputValue())), [a, b])
}
async function compare(g, a, b) {
  await button(g, '查两部的关系').click()
  await pair(g, a, b)
}
async function commonOrigin(g, swapped = false) {
  await text(g.locator('.wn-callout'), `共同改编自《${novel}》。共用原著不能证明两者互相改编。`)
  assert.equal(await g.locator('.wn-callout .wn-direction').count(), 0, '不得显示互改')
  assert.deepEqual(await pathSteps(g), swapped ? [...directOrigins].reverse() : directOrigins)
  assert.equal(await button(g, '最短路径 · 2 段').getAttribute('aria-pressed'), 'true')
}
async function unrelated(g, a, b) {
  await pair(g, a, b)
  await text(g.locator('.wn-callout'), '当前范围暂无已核实路径。未找到证据不代表两部作品无关。')
  assert.deepEqual(await pathSteps(g), [])
}
async function checkLedger(g, expected) {
  if (!await g.getByRole('heading', { name: /^关系清单/ }).isVisible()) await button(g, '清单').click()
  const rows = await ledger(g)
  assert.deepEqual(rows.toSorted(), expected.toSorted())
  return rows
}
async function unchanged(p, before, except = []) {
  const after = await snapshot(p)
  for (const table of snapshotTables) if (!except.includes(table)) assert.deepEqual(after[table], before[table], `不应改变 ${table}`)
  return after
}

async function review(g) {
  await g.getByRole('button', { name: /^收录核对/ }).click()
  const check = g.locator('.wn-check')
  await text(check, '不代表完整目录')
  assert.doesNotMatch(await check.innerText(), /已集齐|已收齐|缺失 \d+ 部/)
  return check
}
scenario('G1-scope', 'catalog', async ({ p, step, shot }) => {
  const before = await snapshot(p)
  const g = await openGraph(p, 'series')
  await step('载入多重 ID、整季与上篇冲突、部分与过期来源', '线索可核对但不宣称齐全，不匹配不自动建边', async () => {
    const notice = g.locator('.wn-notice')
    for (const reason of ['一个公开 ID 对应多条记录', '分篇或版本范围不一致', '部分来源项未能核对', '已过期']) await text(notice, reason)
    await shield(g).click()
    const check = await review(g)
    const notes = check.locator('.wn-record')
    await text(notes.filter({ hasText: novel }), '有冲突')
    await text(notes.filter({ hasText: '归途' }), '有冲突')
    await text(notes.filter({ hasText: '游灯会' }), '已过期')
    await text(notes.filter({ hasText: doc }), '待核对')
    assert.equal(await notes.count(), 4)
    await shot('clues')
    return labels(notes)
  })
  await step('同名电影和动画、译本、上/下篇、未确认和过期线索逐对比较', '每对均无已核实路径；已移除记录不在选择器，原八表不变', async () => {
    await button(g, '返回作品信息').click()
    await compare(g, first, record('movie'))
    const options = picker(g, 'B').locator('option')
    assert.equal(await options.filter({ hasText: '已移除的灯' }).count(), 0)
    assert.equal(await options.filter({ hasText: opening }).count(), 2)
    const pairs = [[first, record('movie')], [original, record('new')], [live, original], [live, record('new')],
      [live, 'season:s_top'], ['season:s_top', 'season:s_bottom'], [live, record('doc')], [live, record('show')]]
    for (const [a, b] of pairs) await unrelated(g, a, b)
    await shot('no-path')
    await unchanged(p, before)
    return pairs
  })
}, 960, 'dark', 'reduce')

scenario('G2-lenses', 'network', async ({ p, step, shot }) => {
  const before = await snapshot(p)
  const g = await openGraph(p)
  await shield(g).click()
  await step('关系全景、正传、改编逐边核对', '全景含平行支线；正传仅第一季→第二季，改编及版本清单不混入番外和重制', async () => {
    const lenses = ['关系全景', '正传顺序', '改编脉络', '发行年表', '我的足迹']
    assert.deepEqual(await labels(g.locator('.wn-nav > div button')), lenses)
    const order = [[opening, '续作', secret]]
    const sources = [...directOrigins, alternate[1], alternate[2], [novel, '其他版本', novel]]
    const all = await checkLedger(g, [...order, ...sources, alternate[0], [opening, '总集篇', '剪灯总集'],
      [opening, '重制版', otherSecret], [story, '收录的季或卷', opening], [story, '收录的季或卷', secret]])
    await shot('all-edges')
    await button(g, '正传顺序').click()
    await text(g.locator('.wn-guide'), `先继续《${opening}》`)
    await checkLedger(g, order)
    await shot('main-only')
    await button(g, '改编脉络').click()
    await text(g.locator('.wn-guide'), '共用原著不等于互相翻拍')
    await checkLedger(g, sources)
    await shot('adaptations')
    return all
  })
  await step('发行年表、我的足迹、复位', '年份从早到晚；旧版位置不补造足迹；图谱仅查看不写库', async () => {
    await button(g, '发行年表').click()
    await text(g.locator('.wn-ledger'), '发行顺序不等于观看顺序')
    const years = await labels(g.locator('.wn-group > strong'))
    assert.deepEqual(years, ['2011 年', '2019 年', '2020 年', '2021 年', '2022 年', '2023 年', '年份待核对'])
    await shot('release')
    await button(g, '我的足迹').click()
    await text(g.locator('.wn-ledger'), '最近一次记录')
    const trail = await labels(g.locator('.wn-ledger .wn-jump'))
    assert.deepEqual(trail.map((title, i) => title.startsWith([opening, branch, '剪灯总集'][i])), [true, true, true])
    await shot('trail')
    await button(g, '复位').click()
    assert.equal(await button(g, '关系全景').getAttribute('aria-pressed'), 'true')
    assert(await button(g, '返回上一步').isDisabled())
    await unchanged(p, before)
    return { years, trail }
  })
})

scenario('G2-cycle', 'cycle', async ({ p, step, shot }) => {
  const before = await snapshot(p)
  const g = await openGraph(p)
  await step('首季→二季→首季，二季发行年反早于首季', '保留两条冲突供核对，不从日期、归属或番外推算顺序；可退出', async () => {
    await shield(g).click()
    await button(g, '发行年表').click()
    await text(g.locator('.wn-group').filter({ hasText: '2018 年' }), secret)
    await button(g, '正传顺序').click()
    await text(g.locator('.wn-guide'), '正传关系存在冲突，暂不建议顺序')
    await shot('no-order')
    await checkLedger(g, [])
    const check = await review(g)
    assert.deepEqual((await ledger(check)).toSorted(), [[opening, '续作', secret], [secret, '续作', opening]].toSorted())
    assert.equal(await check.locator('.wn-record').filter({ hasText: '有冲突' }).count(), 2)
    await shot('cycle')
    await button(g, '复位').click()
    await p.keyboard.press('Escape')
    await gone(g)
    await text(p.locator('.hero-info h2'), story)
    await unchanged(p, before)
  })
}, 360, 'dark', 'reduce')

scenario('G3-editions', 'network', async ({ p, step, shot }) => {
  const before = await snapshot(p)
  await category(p, '小说')
  const e = await editor(p, 'old')
  await step('旧译本第 6 章→图谱→同源重排译本', '不换算章号，改排版仍第 2 章；返回仍是第 6 章第 17 页；不写事件', async () => {
    await button(e, '关系网').click()
    const g = graph(p)
    await text(g.locator('.wn-hero'), '旧译本')
    await text(g.locator('.wn-hero'), '第6章')
    await g.locator('.wn-mobile .wn-jump').filter({ hasText: '新译本' }).click()
    await text(g.locator('.wn-hero'), '第2章')
    await text(g.locator('.wn-hero'), '改排章')
    await shot('new-edition')
    await button(g, '查看作品详情').click()
    await text(e.locator('.cl-current'), '新译本')
    assert.equal(await e.getByLabel('当前章数').inputValue(), '2')
    assert.equal(await e.getByLabel('章节名').inputValue(), '改排章')
    await button(e, '返回上一页').click()
    await text(g.locator('.wn-hero'), '新译本')
    await button(g, '关闭作品关系网').click()
    await text(e.locator('.cl-current'), '旧译本')
    assert.equal(await e.getByLabel('当前章数').inputValue(), '6')
    assert.equal(await e.getByLabel('页码').inputValue(), '17')
    await unchanged(p, before)
    await shot('back-to-six')
  })
  await step('同源另存空白版本', '新版本只继承作品与来源，位置清空；其他版本、事件和关联完全不动', async () => {
    await e.locator('.cl-tools > details > summary').click()
    await text(e.locator('.cl-edition'), '新译本')
    await e.getByLabel('另存版本 / 季度').fill('校订本')
    await button(e, '创建空白版本').click()
    await text(e.locator('.cl-current'), '校订本')
    const after = await unchanged(p, before, ['mediaShelf'])
    const fresh = after.mediaShelf.filter(r => r.edition === '校订本')
    assert.equal(fresh.length, 1)
    assert.deepEqual(fresh[0].position, blankPosition('novel'))
    assert.equal(fresh[0].sourceRef, byId(before.mediaShelf, recordId('old')).sourceRef)
    assert.deepEqual(after.mediaShelf.filter(r => r.id !== fresh[0].id), before.mediaShelf)
    await shot('blank-edition')
    return fresh[0].position
  })
}, 390, 'light', 'reduce')

const docKey = record('doc')
const relation = (g, from, to) => g.locator('.wn-ledger .wn-record').filter({ hasText: from }).filter({ hasText: to })
const details = g => g.locator('.wn-panel')
async function receipt(g, message, keep = false) {
  const toast = g.locator('.wn-toast')
  await text(toast, message)
  if (!keep) await button(toast, '关闭提示').click()
}
async function editRelation(g, a, b) {
  await button(g, '添加关联').click()
  await pair(g, a, b)
  await g.getByLabel('关系类型').selectOption('adaptation')
}
async function inspectDoc(g, expected) {
  if (!await g.getByRole('heading', { name: /^关系清单/ }).isVisible()) await button(g, '清单').click()
  const row = relation(g, doc, opening)
  await text(row, '我的关联')
  assert.deepEqual(await directions(row.locator('.wn-direction')), [expected])
  await row.click()
  await text(details(g).locator('.wn-evidence'), '我的关联')
}
const asJournal = data => checkedJournal(Object.fromEntries(Object.keys(journal).map(k => [k, data[k]])))
scenario('G4-personal', 'mixed', async ({ p, step, shot }) => {
  const initial = await snapshot(p)
  const g = await openGraph(p)
  let created, edited, deleted
  await step('个人关联→交换方向→写入→阻止重复', '读回独立个人依据、适用范围和准确方向；重复提交不可用；不动进度', async () => {
    await editRelation(g, first, docKey)
    await button(g, '交换方向').click()
    assert.equal(await picker(g, 'A').inputValue(), docKey)
    assert.equal(await picker(g, 'B').inputValue(), first)
    await text(details(g).locator('.wn-callout'), /海底光年.*改编自.*灯市初章/)
    await g.getByLabel('个人依据（选填）').fill('作者后记')
    await g.getByLabel('适用范围（选填）').fill('仅初章')
    await shot('swap')
    await button(g, '确认添加').click()
    await receipt(g, '已保存个人关联')
    const data = await unchanged(p, initial, ['relations'])
    assert.equal(data.relations.length, 1)
    created = data.relations[0]
    assert.deepEqual(created, { id: created.id, from: docKey, to: first, kind: 'adaptation', source: 'user',
      status: 'confirmed', scope: '仅初章', evidence: '作者后记', updatedAt: created.updatedAt })
    await editRelation(g, docKey, first)
    await text(details(g), '这条关联已经存在，无需重复添加。')
    assert(await button(g, '确认添加').isDisabled())
    await shot('duplicate')
    await button(g, '返回作品信息').click()
    await unchanged(p, data)
    return created
  })
  await step('由清单修改已建关系的方向与依据', '同一个 ID，方向反转，只有一条活跃关联，修订递增', async () => {
    await inspectDoc(g, [opening, '改编版本', doc])
    await text(details(g).locator('.wn-evidence'), '作者后记')
    await button(g, '编辑关联').click()
    await button(g, '交换方向').click()
    await g.getByLabel('个人依据（选填）').fill('修订后记')
    await button(g, '保存修改').click()
    await receipt(g, '已保存个人关联')
    edited = await unchanged(p, initial, ['relations'])
    assert.equal(edited.relations.length, 1)
    const edge = byId(edited.relations, created.id)
    assert(edge.updatedAt > created.updatedAt)
    assert.deepEqual(edge, { ...created, from: first, to: docKey, evidence: '修订后记', updatedAt: edge.updatedAt })
    await inspectDoc(g, [doc, '改编版本', opening])
    await text(details(g).locator('.wn-evidence'), '修订后记')
    await shot('revised')
    return edge
  })
  async function remove() {
    await button(g, '解除关联').click()
    await button(g, '确认解除').click()
    await receipt(g, '已解除个人决定', true)
    const state = await unchanged(p, initial, ['relations'])
    assert.equal(state.relations.length, 1)
    const edge = byId(state.relations, created.id)
    assert(edge.deletedAt > edited.relations[0].updatedAt)
    assert.equal(edge.deletedAt, edge.updatedAt)
    return state
  }
  await step('二次确认解除→撤销→再次解除→浏览器重新载入', '墓碑可撤销且不重复；重新打开仍无路径；旧快照合并不复活', async () => {
    deleted = await remove()
    await button(g.locator('.wn-toast'), '撤销').click()
    await gone(g.locator('.wn-toast'))
    const restored = await unchanged(p, initial, ['relations'])
    assert.equal(restored.relations.length, 1)
    const edge = byId(restored.relations, created.id)
    assert(edge.updatedAt > deleted.relations[0].deletedAt)
    assert.deepEqual(edge, { ...edited.relations[0], updatedAt: edge.updatedAt })
    await inspectDoc(g, [doc, '改编版本', opening])
    deleted = await remove()
    assert(deleted.relations[0].deletedAt > edge.updatedAt)
    await shot('deleted')
    // 以真实 UI 生成的快照调用同步共用合并器；不是整机同步或备份恢复测试。
    for (const old of [edited, restored]) for (const [a, b] of [[old, deleted], [deleted, old]]) {
      assert.deepEqual(mergeJournal(asJournal(a), asJournal(b)), asJournal(deleted))
    }
    await p.reload()
    await openGraph(p)
    await compare(g, first, docKey)
    await unrelated(g, first, docKey)
    await unchanged(p, deleted)
    await shot('no-revival')
    return { tombstone: deleted.relations[0], staleMergeChecks: 4 }
  })
}, 1440, 'light', 'reduce')

scenario('G4-candidate', 'catalog', async ({ p, step, shot, sample }) => {
  const initial = await snapshot(p)
  const g = await openGraph(p, 'series')
  const decisions = async () => {
    const state = await unchanged(p, initial, ['relations'])
    assert.deepEqual(byId(state.relations, initial.relations[0].id), initial.relations[0])
    assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('anime-log-r7-relations-public-v1'))), sample.cache)
    return state.relations.filter(r => r.id !== initial.relations[0].id)
  }
  await step('公开候选→仅个人忽略→管理已忽略项→恢复核对', '忽略不是确认，恢复只撤销个人决定；模拟来源不被改写', async () => {
    const check = await review(g)
    await relation(check, drama, doc).click()
    await text(details(g).locator('.wn-evidence'), 'Bangumi #910001')
    await button(g, '忽略候选').click()
    await receipt(g, '已忽略候选')
    const ignored = await decisions()
    assert.equal(ignored.length, 1)
    assert.deepEqual([ignored[0].status, ignored[0].source, ignored[0].from, ignored[0].to], ['ignored', 'user', live, docKey])
    await review(g)
    assert.equal(await check.locator(':scope > .wn-ledger .wn-record').filter({ hasText: doc }).count(), 0)
    await check.locator('summary').filter({ hasText: '管理已忽略项' }).click()
    await text(relation(check, drama, doc), '已忽略')
    await shot('ignored')
    await relation(check, drama, doc).click()
    await button(g, '恢复核对').click()
    await button(g, '确认恢复').click()
    await receipt(g, '已解除个人决定')
    const restored = byId(await decisions(), ignored[0].id)
    assert(restored.deletedAt > ignored[0].updatedAt)
    await review(g)
    await text(relation(check, drama, doc), '待核对')
    return { ignored: ignored[0], restored }
  })
  await step('确认候选→个人依据→比较', '只生成一条活跃个人关联，来源记录不覆盖；路径显示本人确认的方向', async () => {
    await relation(g.locator('.wn-check'), drama, doc).click()
    await button(g, '确认候选').click()
    await g.getByLabel('个人依据（选填）').fill('本人核过片尾')
    await button(g, '确认为我的关联').click()
    await receipt(g, '已保存个人关联')
    const rows = await decisions()
    assert.equal(rows.length, 2)
    const active = rows.filter(r => !r.deletedAt)
    assert.equal(active.length, 1)
    const e = active[0]
    assert.deepEqual([e.from, e.to, e.status, e.source, e.kind, e.evidence], [live, docKey, 'confirmed', 'user', 'adaptation', '本人核过片尾'])
    await compare(g, live, docKey)
    assert.deepEqual(await pathSteps(g), [[doc, '改编版本', drama]])
    await g.locator('.wn-step summary').click()
    await text(g.locator('.wn-evidence'), '本人核过片尾')
    await shot('confirmed')
    return e
  })
}, 390, 'dark', 'reduce')

// 通过真实 Tab 顺序到达目标，不用 element.focus()/强制点击代替键盘可达性。
async function tabTo(p, target) {
  await shown(target)
  for (let i = 0; i < 100; i++) {
    if (await target.evaluate(el => document.activeElement === el)) return i
    await p.keyboard.press('Tab')
  }
  assert.fail(`Tab 未能到达 ${target}`)
}
async function enter(p, target) {
  const count = await tabTo(p, target)
  await p.keyboard.press('Enter')
  return count
}
async function keyboardSelect(p, select, value) {
  await tabTo(p, select)
  await p.keyboard.press('Home')
  const count = await select.locator('option').count()
  for (let i = 0; i < count && await select.inputValue() !== value; i++) await p.keyboard.press('ArrowDown')
  assert.equal(await select.inputValue(), value)
}
async function masked(g, oneRevealed = false) {
  const aria = await g.ariaSnapshot()
  const dom = await g.evaluate(el => [el.textContent, ...[...el.querySelectorAll('[title],[aria-label],img')]
    .flatMap(n => ['aria-label', 'title', 'alt', 'src'].map(k => n.getAttribute(k)))].join('\n'))
  const sensitive = [otherSecret, '机密重制证据', ...(oneRevealed ? [] : [secret, '机密终章证据'])]
  for (const word of sensitive) {
    assert(!dom.includes(word), 'DOM、工具提示或图片泄漏：' + word)
    assert(!aria.includes(word), '可访问性快照泄漏：' + word)
  }
  assert.match(aria, /后续作品 \d+/)
  return { checked: sensitive, ariaLength: aria.length }
}
scenario('G5-keyboard', 'network', async ({ p, step, shot, api }) => {
  const before = await snapshot(p)
  const g = graph(p)
  await step('从本机动画列表仅用键盘打开关系网，直达比较与单段依据', '可获取键盘焦点；遮蔽状态标题、证据、辅助名称和图片均不泄漏', async () => {
    const target = row(p, 's_first')
    await shown(target)
    // 原动画列表是光标快捷键，不是 button；按实际「下一行→打开」操作。
    for (let i = 0; i < before.seasons.length && !await target.evaluate(el => el.classList.contains('cursor')); i++) {
      await p.keyboard.press('ArrowDown')
    }
    await shown(p.locator('.row.cursor[data-pick-row="s_first"]'))
    await p.keyboard.press('Enter')
    const tabs = [await enter(p, button(p, '作品关系网'))]
    await text(g.locator('.wn-hero h2'), opening)
    assert.equal(await shield(g).getAttribute('aria-checked'), 'true')
    const main = await masked(g)
    tabs.push(await enter(p, button(g, '关系全景')))
    tabs.push(await enter(p, button(g, '查两部的关系')))
    await keyboardSelect(p, picker(g, 'B'), second)
    assert.equal(await picker(g, 'A').inputValue(), first)
    const route = g.locator('.wn-step').first()
    await text(route, '续作')
    tabs.push(await enter(p, route.locator('summary')))
    await text(route.locator('.wn-evidence'), '及依据')
    const hidden = await masked(g)
    await shot('protected')
    return { tabs, main, hidden }
  })
  await step('单项揭示→关闭保护→重新开启', '仅所选后续解锁；显式关闭后可见另一部，再保护时清除揭示状态；Esc 返回同季', async () => {
    const reveal = g.locator('.wn-choices').getByRole('button', { name: /^揭示后续作品 \d+$/ })
    await enter(p, reveal)
    await text(g.locator('.wn-step').first(), secret)
    await text(g.locator('.wn-step').first().locator('.wn-evidence'), '机密终章证据')
    await masked(g, true)
    await shot('only-one')
    await enter(p, shield(g))
    assert.equal(await shield(g).getAttribute('aria-checked'), 'false')
    await shown(graphCard(g, otherSecret))
    await enter(p, shield(g))
    assert.equal(await shield(g).getAttribute('aria-checked'), 'true')
    await text(g.locator('.wn-hero h2'), opening)
    await masked(g)
    await shot('protected-again')
    await p.keyboard.press('Escape')
    await gone(g)
    await text(p.locator('.hero-info h2'), story)
    assert.equal(await p.locator('.detail-season-picker select').inputValue(), 's_first')
    assert(await button(p, '作品关系网').evaluate(el => el === document.activeElement), '对话框未还原入口焦点')
    assert.deepEqual(api.filter(x => x.path.startsWith('/api/assistant/') && x.method !== 'GET'), [], '浏览关系网不应请求模型')
    await unchanged(p, before)
  })
}, 1366, 'dark', 'reduce')

async function activeLines(g, count) {
  const lines = g.locator('.wn-lines g[data-active=true] .wn-stroke')
  assert.equal(await lines.count(), count)
  const valid = await lines.evaluateAll(paths => paths.every(path => {
    const target = /url\("?#([^"\)]+)"?\)/.exec(path.getAttribute('marker-end'))?.[1]
    return target && document.getElementById(target)?.tagName === 'marker' && path.getTotalLength() > 0
  }))
  assert(valid, '高亮的关系线必须使用真实方向箭头')
}
scenario('G6-branch-pair', 'network', async ({ p, step, shot, width }) => {
  const before = await snapshot(p)
  const g = await openGraph(p)
  const season = await p.locator('.hero-season').textContent()
  await step('悬停番外→查看边依据→聚焦番外→回起点', '邻居高亮、远端变暗，标签可点；番外显示自己的来源及进度，根节点不变', async () => {
    await button(g, '关系全景').click()
    const target = graphCard(g, branch)
    await target.hover()
    assert.equal(await graphCard(g, opening).getAttribute('data-dim'), 'false')
    assert.equal(await graphCard(g, drama).getAttribute('data-dim'), 'true')
    const tag = button(g, `${opening} · 番外 · ${branch}，查看依据`)
    await tag.click()
    await text(g.locator('.wn-evidence'), '风铃归属说明')
    await shot('label')
    await button(g, '返回作品信息').click()
    await chooseBranch(g, width)
    await text(g.locator('.wn-hero'), /已看 1\s*\/\s*12 集/)
    await text(g.locator('.wn-panel .wn-near'), manga)
    await shot('branch')
    await button(g, '返回上一步').click()
    await text(g.locator('.wn-hero h2'), opening)
  })
  await step('查两部→共源最短路径→交换 A/B→四段替代路径', '互换只改变叙述次序；逐段原方向、原证据、箭头和高亮数严格一致', async () => {
    await compare(g, first, live)
    await commonOrigin(g)
    await activeLines(g, 2)
    await shot('short')
    await button(g, '交换两部作品').click()
    await commonOrigin(g, true)
    await button(g, '交换两部作品').click()
    await button(g, '路径 2 · 4 段').click()
    assert.deepEqual(await pathSteps(g), alternate)
    await activeLines(g, 4)
    const evidence = ['风铃归属说明', '短篇漫画依据', '漫画取材记录', '真人剧改编说明']
    for (const [i, item] of evidence.entries()) {
      const part = g.locator('.wn-step').nth(i)
      await part.locator('summary').click()
      await text(part.locator('.wn-evidence'), item)
    }
    await shot('alternate')
    return { alternate, evidence }
  })
  await step('比较时 1440→360→清单→返回详情', '保留 A/B、路径与逐段依据；清单含所有路径边且手机无画布依赖；返回同季', async () => {
    await p.setViewportSize({ width: 360, height: 780 })
    await gone(g.locator('.wn-viewport'))
    assert.deepEqual(await Promise.all(['A','B'].map(k => picker(g, k).inputValue())), [first, live])
    assert.equal(await button(g, '路径 2 · 4 段').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await pathSteps(g), alternate)
    await g.locator('.wn-step').first().scrollIntoViewIfNeeded()
    await shot('compact-pair')
    await button(g, '结束比较').click()
    await text(g.locator('.wn-mobile .wn-hero h2'), opening)
    await g.locator('.wn-mobile .wn-link').filter({ hasText: branch }).locator('.wn-pill').click()
    await text(g.locator('.wn-evidence'), '风铃归属说明')
    await button(g, '返回作品信息').click()
    await button(g, '清单').click()
    const lines = await ledger(g)
    for (const expected of [...directOrigins, ...alternate]) {
      assert.equal(lines.filter(row => row.join('|') === expected.join('|')).length, 1, `窄屏清单缺失或重复：${expected}`)
    }
    await shot('compact-ledger')
    await button(g, '关闭作品关系网').click()
    await gone(g)
    await text(p.locator('.hero-info h2'), story)
    assert.equal(await p.locator('.hero-season').textContent(), season)
    await button(p, '作品关系网').click()
    await text(g.locator('h1'), opening)
    await unchanged(p, before)
    return { season, lines }
  })
}, 1440, 'light')

scenario('A-mixed-restart', 'mixed', async ({ p, step, shot, restart }) => {
  const initial = await snapshot(p)
  let anime, saved
  await step('旧混合库→第一季详情→+1→返回', '仅第一季 8→9，第二季、原作品类型和六类书架不变；只新增一条观看记录', async () => {
    await category(p, '动画')
    await row(p, 's_first').locator('.title').click()
    await text(p.locator('.hero-info h2'), story)
    await shown(button(p, '作品关系网'))
    await shown(button(p, '加计划'))
    await text(p.locator('.prog-num b'), '8')
    await p.locator('.step-btn.plus').click()
    await text(p.locator('.prog-num b'), '9')
    await shot('anime-plus')
    await p.keyboard.press('Escape')
    await gone(p.locator('.hero-info'))
    await shown(button(row(p, 's_first'), '记录一集，当前 9'))
    anime = await unchanged(p, initial, ['works', 'seasons', 'logs'])
    const otherSeasons = s => s.seasons.filter(r => r.id !== 's_first')
    assert.deepEqual(otherSeasons(anime), otherSeasons(initial))
    assert.equal(byId(anime.seasons, 's_first').watchedEps, 9)
    assert.deepEqual(anime.works.map(w => ({ ...w, updatedAt: byId(initial.works, w.id).updatedAt })), initial.works)
    const added = anime.logs.filter(r => !initial.logs.some(l => l.id === r.id))
    assert.equal(added.length, 1)
    assert.deepEqual(anime.logs.filter(r => r.id !== added[0].id), initial.logs)
    assert.deepEqual([added[0].seasonId, added[0].fromEp, added[0].toEp], ['s_first', 8, 9])
    return added[0]
  })
  await step('旧译本第 6 章 17 页→第 7 章 23 页→查看新译本', '事件前后位置精确对应；另一版改排章仍是第 2 章，动画记录和其他媒体不变', async () => {
    await category(p, '小说')
    const e = await editor(p, 'old')
    await shown(button(e, '加计划'))
    const old = byId(initial.mediaShelf, recordId('old'))
    assert.equal(await e.getByLabel('当前章数').inputValue(), '6')
    await e.getByLabel('当前章数').fill('7')
    await e.getByLabel('页码').fill('23')
    await button(e, '保存进度').click()
    await shown(button(e, '撤销上次进度'))
    await text(e.locator('.cl-current'), '第7章')
    await text(e.locator('.cl-current'), '第23页')
    await shot('saved-chapter')
    await button(p, '关闭影视书架').click()
    await gone(e)
    await text(card(p, original), '第7章')
    await editor(p, 'new')
    assert.equal(await e.getByLabel('当前章数').inputValue(), '2')
    assert.equal(await e.getByLabel('章节名').inputValue(), '改排章')
    await button(p, '关闭影视书架').click()
    await gone(e)
    saved = await unchanged(p, anime, ['mediaShelf', 'recordEvents'])
    const peers = s => s.mediaShelf.filter(r => r.id !== old.id)
    assert.deepEqual(peers(saved), peers(initial))
    const after = { ...old.position, number: 7, page: 23 }
    assert.deepEqual(byId(saved.mediaShelf, old.id).position, after)
    assert.equal(saved.recordEvents.length, 1)
    const event = saved.recordEvents[0]
    assert.deepEqual([event.recordId, event.before, event.after], [old.id, old.position, after])
    assert(!event.deletedAt && !event.undoOf)
    return event
  })
  await step('关闭专属 Chromium 进程并用同一临时资料目录重新启动', '不再播种，八表逐条一致；库、详情与多季选择器读到新值；不重放事件', async () => {
    p = await restart()
    await unchanged(p, saved)
    await shown(p.locator('[aria-label="作品分类"] button[aria-pressed=true]').filter({ hasText: '小说' }))
    await text(card(p, original), '第7章')
    await text(card(p, record('new')), '第2章')
    const e = await editor(p, 'old')
    assert.equal(await e.getByLabel('当前章数').inputValue(), '7')
    assert.equal(await e.getByLabel('页码').inputValue(), '23')
    await shot('restarted-chapter')
    await button(p, '关闭影视书架').click()
    await gone(e)
    await category(p, '全部')
    const multi = card(p, 'work:w_story')
    const chooser = multi.locator('select')
    await chooser.selectOption(second)
    await text(multi.locator('.cl-position'), '0 / 12 集')
    await chooser.selectOption(first)
    await text(multi.locator('.cl-position'), '9 / 12 集')
    await multi.locator('.cl-summary').click()
    await text(p.locator('.hero-info h2'), story)
    await text(p.locator('.prog-num b'), '9')
    await shot('restarted-season')
    await unchanged(p, saved)
    return { launches: 2, first: 9, second: 0, old: '7 章 / 23 页', new: '2 章 / 改排章', eventCount: saved.recordEvents.length }
  })
}, 390, 'dark', 'reduce', true)

await main()
