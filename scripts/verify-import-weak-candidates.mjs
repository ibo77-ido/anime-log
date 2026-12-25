// 隔离 Vite 监听 127.0.0.1:5398，用 Playwright CLI run-code 执行本脚本。
async (page) => {
  const make = (seasonId, title) => ({
    source: 'bili', seasonId, title, cover: null, yearSeason: '2024', type: 'tv',
    totalEps: 12, airedEps: 12, indexShow: '全 12 集', styles: '',
  })
  const weak = make(701, '月之灯'), exact = make(702, '海边车站'), unrelated = make(703, '海风的故事')
  let batchRequests = 0
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  await page.setViewportSize({ width: 390, height: 800 })
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url())
    if (!url.pathname.endsWith('/search')) return route.fulfill({ json: { ok: false } })
    batchRequests++
    const term = url.searchParams.get('kw')
    const items = !url.pathname.includes('/bili/') ? [] : term === '月灯' ? [unrelated, weak] : term === exact.title ? [exact] : term === '云塔' ? [unrelated] : []
    return route.fulfill({ json: { ok: true, items } })
  })
  await page.goto('http://127.0.0.1:5398')
  const open = page.getByRole('button', { name: '导入', exact: true })
  await open.click()
  await page.locator('.imp-textarea').fill(`月灯\n${exact.title}\n云塔\n无此片名`)
  await page.getByRole('button', { name: '导入粘贴的 4 行' }).click()
  const summary = page.locator('.imp-summary')
  const submit = page.locator('.imp-foot .imp-go')
  await submit.waitFor()
  check((await summary.innerText()).includes('待确认 1') && (await summary.innerText()).includes('未找到 2'), '低置信候选没有和真空结果分开')
  check((await submit.innerText()) === '导入 1 部', '自动勾选不应纳入低置信条目')
  const requestsBeforePicking = batchRequests
  const disclosure = page.getByText('查看来源候选（未确认）', { exact: true })
  check(await disclosure.count() === 1, '来源返回了候选但没入口，或真空结果被误报有候选')
  await disclosure.click()
  const select = page.getByLabel('月灯：选择匹配条目')
  check(await select.inputValue() === '', '弱候选不能预选')
  check(await select.locator('option').count() === 2, '无关的零分条目不应出现在选择里')
  await select.selectOption({ label: '月之灯 · B 站 · 2024 · #701' })
  check((await submit.innerText()) === '导入 2 部', '人工确认没有进入导入名单')
  check(await page.getByText('· 已手选', { exact: false }).count() === 1, '手选未区别于自动匹配')
  check((await summary.innerText()).includes('已匹配 2') && (await summary.innerText()).includes('待确认 0'), '手选后未从待确认移出')
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await open.click()
  await select.waitFor()
  check(await select.inputValue() === '0', '手动确认未能从草稿恢复')
  await select.selectOption('')
  check((await submit.innerText()) === '导入 1 部', '清除手选后还在导入名单')
  check((await summary.innerText()).includes('待确认 1'), '清除手选后未回到待确认')
  check(batchRequests === requestsBeforePicking, '查看、选择或恢复候选发起了额外搜索')
  return { result: '通过：手动选择和草稿恢复有效，真实空结果不展示入口，不自动选择弱候选', batchRequests }
}
