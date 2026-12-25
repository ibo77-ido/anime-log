// 使用隔离 Vite 和 Playwright CLI 验证首页一次补查、排序和切词。
async (page) => {
  const name = '星河邮局', short = '小星河', query = short + '第二季', retry = name + ' 第二季'
  const make = (source, seasonId, title, extra = {}) => ({
    source, seasonId, title, cover: null, yearSeason: null, type: 'tv', totalEps: 12,
    airedEps: null, indexShow: '全 12 集', styles: '', episodes: [], ...extra,
  })
  const prior = make('bgm', 101, name, { originalTitle: 'Star Post', catalogAliases: ['星河'] })
  const corroboration = make('bili', 201, name, { searchAliases: ['Star Post'] })
  const correct = make('bgm', 102, retry)
  const wrong = make('bgm', 103, name + ' 第三季')
  const nextQuery = '海边书店', nextItem = make('bili', 204, nextQuery)
  const typo = '星禾舟', typoTitle = '星河舟'
  const typoBili = make('bili', 205, typoTitle, { searchAliases: ['Star Boat'] })
  const typoBgm = make('bgm', 105, typoTitle, { originalTitle: 'Star Boat' })
  let retryCount = 0, typoRetryCount = 0
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  await page.setViewportSize({ width: 390, height: 800 })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (!url.pathname.endsWith('/search')) return route.fulfill({ json: { ok: false } })
    const term = url.searchParams.get('kw')
    const provider = url.pathname.split('/')[2]
    if (term === retry && provider === 'bgm') {
      retryCount++
      return route.fulfill({ json: { ok: true, items: [wrong, correct] } })
    }
    if (term === '星舟' && provider === 'bili') return route.fulfill({ json: { ok: true, items: [typoBili] } })
    if (term === typoTitle && provider === 'bgm') {
      typoRetryCount++
      return route.fulfill({ json: { ok: true, items: [typoBgm] } })
    }
    const items = term === short ? provider === 'bili' ? [corroboration] : provider === 'bgm' ? [prior] : []
      : term === nextQuery && provider === 'bili' ? [nextItem] : []
    return route.fulfill({ json: { ok: true, items } })
  })
  await page.goto('http://127.0.0.1:5398')
  const search = page.locator('input.search')
  const titles = page.locator('.suggest .cand-title')
  await search.fill(query)
  await titles.getByText(retry, { exact: true }).waitFor()
  check(await titles.first().innerText() === retry, '核对过的第二季没有排在第一季前')
  check(await titles.filter({ hasText: wrong.title }).count() === 0, '错季进入了原结果')
  check(retryCount === 1, '同一查询重复发出了补查')
  await search.fill(nextQuery)
  await titles.getByText(nextQuery, { exact: true }).waitFor()
  check(await titles.filter({ hasText: retry }).count() === 0, '旧查询的补查结果没有清除')
  await search.fill(typo)
  const typoBgmRow = page.locator('.suggest button.cand-main').filter({ hasText: typoTitle }).filter({ hasText: 'Bangumi' })
  await typoBgmRow.waitFor()
  check(await titles.getByText(typoTitle, { exact: true }).count() === 2, '同音补回须保留可区分的两个来源')
  check(typoRetryCount === 1, '同音补查超过一次')
  await search.fill(nextQuery)
  await titles.getByText(nextQuery, { exact: true }).waitFor()
  check(await typoBgmRow.count() === 0, '切换搜索词后仍有同音补查结果')
  return { result: '通过：季度及同音补查均只发一次，保留来源与切词行为', retryCount, typoRetryCount }
}
