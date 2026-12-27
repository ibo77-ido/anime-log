// 使用当前 dist（可用 R7_DIST 指定独立构建）、临时库、断网和截图报告。
import assert from 'node:assert/strict'
import { area, button, gone, main, scenario, settled, shown, sizes, snapshot, text } from './r7-browser.mjs'

// 不让 Playwright 自动滚动掩盖首屏遮挡：点击前检查控件中央和上下边缘。
async function reachable(control) {
  await shown(control)
  const state = await control.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    const hit = [y + 2, y + height / 2, y + height - 2].every(top => el.contains(document.elementFromPoint(x + width / 2, top)))
    return { label: el.getAttribute('aria-label') || el.innerText, x, y, width, height, hit }
  })
  assert(state.hit, JSON.stringify(state))
  return state
}

for (const [width, height, theme] of [[320, 480, 'dark'], [667, 320, 'light'], [844, 390, 'dark'], [1366, 768, 'light']]) {
  // scenario 按宽度取高度；只在本进程注册时临时加入该尺寸，使报告与首帧相符。
  sizes.unshift([width, height])
  scenario(`calendar-${width}-${height}`, 'covered', async ({ p, step, shot }) => {
    assert.deepEqual(p.viewportSize(), { width, height })
    const week = p.locator('.r7-week')
    const trail = p.locator('.trail-page')
    await step(`${width}×${height} ${theme} · 周三 → 详情 → 待看`, '首条操作无遮挡，末条详情可打开，待看可返回', async () => {
      await area(p, '日程')
      await week.locator('.weekly-day').nth(2).click()
      const details = week.locator('.r7-week-item .weekly-row-action')
      await shown(details.first())
      await shot('week')
      const first = await reachable(details.first())
      await details.last().click()
      await shown(button(p, '关闭排期详情'))
      await shot('detail')
      await p.keyboard.press('Escape')
      await week.locator('.weekly-pending').click()
      await shown(button(p, '关闭待看列表'))
      await p.keyboard.press('Escape')
      await gone(week.locator('dialog[open]'))
      return first
    })
    await step('推荐、筛选与计划', '折叠时仍能抽卡、手选；可以切换计划与追更', async () => {
      const choose = button(week, '帮我选')
      if (height <= 560) await choose.click()
      await button(week, '抽一张').click()
      await shown(week.locator('.watch-draw[open]'))
      await p.keyboard.press('Escape')
      if (height <= 560) await choose.click()
      const filter = button(week, '日程筛选')
      if (await filter.isVisible()) await filter.click()
      await button(week, '手动选择').click()
      await button(week, '选作品').click()
      await week.locator('.weekly-picker-list input').last().check()
      await button(week, '保存选择').click()
      await shown(week.locator('.r7-week-item'))
      assert.equal(await week.locator('.r7-week-item').count(), 1)
      await shot('filters')
      const wrapped = await week.locator('.weekly-view button').evaluateAll(buttons => buttons.filter(button => {
        const range = document.createRange()
        range.selectNodeContents(button)
        return range.getClientRects().length > 1
      }).map(button => button.innerText))
      assert.deepEqual(wrapped, [], '已手选标记不应挤换行视图标签')
      await button(week, '全库作品').click()
      if (await filter.isVisible()) await filter.click()
      await button(week, '我的计划').click()
      await shown(week.locator('.weekly-empty'))
      await button(week, '我的追更').click()
      await shown(week.locator('.r7-week-item').first())
    })
    await step('记录 → 回顾 → 分类 → 重置 → 末条', '筛选无记录可恢复，展开后末条可操作', async () => {
      await area(p, '足迹')
      await shown(trail.locator('.trail-item').first())
      await shot('trail')
      await button(trail, '回顾').click()
      await shown(trail.locator('.trail-metrics'))
      await shot('review')
      await button(trail, '记录').click()
      await trail.getByLabel('作品分类').selectOption({ label: '小说' })
      await button(trail, '查看全部时间与分类').click()
      const last = trail.locator('.trail-item').last()
      await last.locator('[data-trail-action=more]').click()
      await trail.evaluate(el => { el.scrollTop = el.scrollHeight })
      await shot('last')
      await reachable(last.locator('[data-trail-action=undo]'))
      return reachable(last.locator('.trail-target'))
    })
    await step('修改日期 → 保存 → 撤销', '保存按钮初始完整可点，日期改变且撤销后还原，进度不变', async () => {
      const before = await snapshot(p, ['logs', 'seasons'])
      await trail.locator('[data-trail-action=date]').last().click()
      const save = button(trail, '保存日期')
      await shown(save)
      await shot('edit')
      const box = await reachable(save)
      const date = trail.locator('input[type=date]')
      const old = await date.inputValue()
      await button(trail, '昨天').click()
      if (await date.inputValue() === old) await button(trail, '今天').click()
      await save.click()
      const notice = trail.locator('.trail-notice')
      await text(notice, '日期已改至')
      await shot('saved')
      const after = await snapshot(p, ['logs', 'seasons'])
      assert.deepEqual(after.seasons.map(s => s.watchedEps), before.seasons.map(s => s.watchedEps))
      const dates = data => data.logs.map(log => log.watchedAt)
      assert.notDeepEqual(dates(after), dates(before))
      await button(notice, '撤销').click()
      await gone(button(notice, '撤销'))
      await settled(p)
      assert.deepEqual(dates(await snapshot(p, ['logs'])), dates(before))
      return box
    })
  }, width, theme, 'reduce')
  sizes.shift()
}

await main()
