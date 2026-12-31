/** node scripts/verify-r7-shelf-ui.mjs [--before]，PLAYWRIGHT_MODULE 可指向缓存里的 playwright。 */
import assert from 'node:assert/strict'
import { mkdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const before = process.argv.includes('--before')
const root = resolve(process.env.R7_DIST || (before ? 'logs/r7/round-launch/dist' : 'dist'))
const out = resolve('logs/r7/shelf-ui', before ? 'before' : 'after')
await stat(resolve(root, 'index.html'))
await mkdir(out, { recursive: true })
const origin = 'http://127.0.0.1:5273'
const title = '夜航档案：在第七座灯塔熄灭之前找到失落的地图' + 'BeyondTheLastLighthouse'.repeat(3)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block', reducedMotion: 'reduce', hasTouch: true })
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.setDefaultTimeout(5000)
// 所有请求在浏览器内截获，不连接开发服务、个人资料或外部来源。
await page.route('**/*', route => {
  const url = new URL(route.request().url())
  if (url.origin !== origin) return route.abort()
  if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, items: [] } })
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
  if (!/^(assets\/)?[\w.-]+$/.test(file)) return route.abort()
  return route.fulfill({ path: resolve(root, file) })
})
const shelf = page.locator('.ms-dialog')
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const click = name => button(shelf, name).click()
const field = name => shelf.getByLabel(name, { exact: true })
async function visibleControl(control) {
  const hit = await control.evaluate(el => {
    const { left, right, top, bottom } = el.getBoundingClientRect()
    return [top + 3, bottom - 3].every(y => el.contains(document.elementFromPoint((left + right) / 2, y)))
  })
  assert.ok(hit, `控件被遮挡：${control}`)
}
async function shot(name) {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: resolve(out, `${name}.png`) })
  const overflow = await page.locator('html,.ms-body,.ms-editor,.ms-progress,.ms-title,.mr-card').evaluateAll(nodes =>
    nodes.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => [n.className, n.scrollWidth, n.clientWidth]))
  console.log(name, overflow)
  if (!before) assert.deepEqual(overflow, [])
}
try {
  await page.goto(origin)
  await button(page.locator('nav[aria-label="入口"]'), '设置').click()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('tab', { name: '数据', exact: true }).click()
  await settings.getByLabel('试用影视书架', { exact: true }).check()
  await button(settings, '关闭设置').click()
  await page.reload()
  await button(page.getByRole('group', { name: '作品分类' }), '全部').click()
  await button(page.locator('.cl-toolbar'), '手动添加').click()
  await button(page.locator('[aria-label="选择手动添加的类型"]'), '小说').click()
  await shot('01-shelf')
  if (before) await click('手动添加')
  else {
    await field('作品名').waitFor()
    assert.equal(await button(shelf, '手动添加').count(), 0, '选择类型后应直接填写，不重复确认入口')
  }
  await shot('02-first')
  if (!before) {
    await visibleControl(button(shelf, '确认收藏'))
    await click('确认收藏')
    await shelf.getByText('请填写作品名').waitFor()
    assert.ok(await field('作品名').evaluate(el => el === document.activeElement))
    await visibleControl(field('作品名'))
    await shot('02-required')
  }
  await field('作品名').fill(title)
  await field('作者 / 笔名').fill('云间')
  await field('版本 / 季度').fill('修订版')
  await field('当前章数').fill('32')
  await field('页码').fill('175')
  await shot('03-entry')
  if (!before) {
    await page.keyboard.press('Tab')
    await visibleControl(field('章节名'))
    await page.keyboard.press('Tab')
    await visibleControl(field('分段 / 番外'))
    await visibleControl(button(shelf, '确认收藏'))
    await shot('03-end')
  }
  await click('确认收藏')
  await button(shelf, '保存进度').waitFor()
  await shot('04-saved')
  if (!before) {
    await visibleControl(button(shelf, '返回书架'))
    await shelf.getByText('已收藏到本机').waitFor()
  }
  await shelf.locator('.ms-body').evaluate(n => n.scrollTop = 0)
  await shot('05-detail')
  const step = button(shelf, '增加1章')
  const y = (await step.boundingBox()).y
  await step.click()
  if (!before) {
    assert.equal((await step.boundingBox()).y, y)
    await shelf.getByText('进度未保存').waitFor()
    await click('关闭影视书架')
    await click('继续编辑')
    assert.equal(await field('当前章数').inputValue(), '33')
  }
  await click('保存进度')
  await button(shelf, '撤销上次进度').waitFor()
  await shot('06-edit')
  if (!before) {
    await field('当前章数').fill('34')
    assert.ok(await button(shelf, '撤销上次进度').isDisabled())
    await click('减少1章')
    await click('撤销上次进度')
    await shelf.getByText('已撤销上次记录').waitFor()
    assert.equal(await field('当前章数').inputValue(), '32')
    await click('增加1章')
    await click('保存进度')
    await button(shelf, '撤销上次进度').waitFor()
  }
  await click('关闭影视书架')
  await page.reload()
  const card = page.locator('.cl-resume')
  await card.locator('[data-return=resume]').waitFor()
  await shot('07-resume')
  await button(card, '收起继续上次').click()
  await shot('08-folded')
  await button(card, '展开继续上次').click()
  await card.locator('[data-return=resume]').click()
  assert.equal(await field('当前章数').inputValue(), '33')
  for (const [width, height] of [[320, 640], [1280, 900]]) {
    await page.setViewportSize({ width, height })
    await shot(`09-detail-${width}`)
    if (!before) {
      await visibleControl(button(shelf, '保存进度'))
      const heading = shelf.locator('.ms-title h3')
      assert.equal(await heading.innerText(), title)
      assert.ok(await heading.evaluate(h => h.clientHeight <= 2 * parseFloat(getComputedStyle(h).lineHeight) + 1))
      await click('展开完整标题')
      assert.ok(await heading.evaluate(h => h.clientHeight >= h.scrollHeight - 1))
      await shot(`09-expanded-${width}`)
      await click('收起标题')
    }
  }
  await click('关闭影视书架')
  if (!before) {
    await page.setViewportSize({ width: 320, height: 568 })
    await button(page.locator('.cl-toolbar'), '手动添加').click()
    await button(page.locator('[aria-label="选择手动添加的类型"]'), '电视剧').click()
    await field('作品名').waitFor()
    await visibleControl(button(shelf, '确认收藏'))
    await click('确认收藏')
    await shelf.getByText('请填写作品名').waitFor()
    await shot('09-required-320')
    await visibleControl(field('作品名'))
    await visibleControl(field('当前集数'))
    await field('作品名').fill('海岸车站')
    await click('确认收藏')
    await button(shelf, '保存进度').waitFor()
    assert.equal(await shelf.locator('.ms-title .ms-position').innerText(), '未开始')
    await click('增加1集')
    await field('已播放秒数').fill('65')
    await click('增加1分钟')
    assert.equal(await field('已播放秒数').inputValue(), '125')
    await shelf.locator('.ms-step').getByText('2:05').waitFor()
    await shot('09-video')
    await click('保存进度')
    await button(shelf, '撤销上次进度').waitFor()
    assert.equal(await shelf.locator('.ms-title .ms-position').innerText(), '第1集 · 2:05')
    await click('再录一部')
    for (const name of ['作品名', '当前集数', '已播放秒数']) assert.equal(await field(name).inputValue(), '')
    assert.ok(await field('作品名').evaluate(el => el === document.activeElement))
    await field('作品名').fill('月夜新站')
    await field('当前集数').fill('4')
    await field('当前集数').press('Control+Enter')
    await button(shelf, '保存进度').waitFor()
    assert.equal(await shelf.locator('.ms-title .ms-position').innerText(), '第4集')
    await shot('09-next')
    await click('关闭影视书架')
  }
  // 独立的 MediaResume 只挂在动画列表；仅在本次临时上下文内造一条带时间点的测试记录。
  await page.evaluate(async title => {
    const db = await new Promise((ok, fail) => {
      const req = indexedDB.open('anime-log')
      req.onsuccess = () => ok(req.result)
      req.onerror = () => fail(req.error)
    })
    const tx = db.transaction(['works', 'seasons'], 'readwrite')
    const at = Date.now()
    tx.objectStore('works').add({ id: 'w_ui', title, type: 'tv', origin: 'jp', deletedAt: null, aliases: [],
      coverSeed: title, createdAt: at, updatedAt: at, pinned: false })
    tx.objectStore('seasons').add({ id: 's_ui', workId: 'w_ui', label: '第二季', order: 1, status: 'watching',
      watchedEps: 7, totalEps: 12, airedEps: 10, lastWatchedAt: at, updatedAt: at, resumeAt: at,
      resume: { episode: 8, seconds: 729 } })
    await new Promise((ok, fail) => { tx.oncomplete = ok; tx.onabort = () => fail(tx.error) })
    db.close()
  }, title)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.reload()
  await button(page.getByRole('group', { name: '作品分类' }), '动画').click()
  const resume = page.locator('.mr-card')
  await resume.locator('.mr-record').waitFor()
  await shot('10-anime')
  await button(resume, '收起继续上次').click()
  await shot('11-anime-folded')
  if (!before) {
    const progress = resume.locator('.mr-fold-progress')
    assert.equal(await progress.innerText(), '第 8 集 12:09')
    assert.ok(await progress.evaluate(n => n.scrollWidth <= n.clientWidth))
    await page.reload()
    await button(resume, '展开继续上次').click()
    await resume.locator('.mr-record').click()
    await page.locator('.hero-info h2').waitFor()
  }
  assert.deepEqual(errors, [])
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(-700))
  throw error
} finally {
  await browser.close()
}
