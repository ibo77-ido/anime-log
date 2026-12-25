// 隔离 Vite 监听 127.0.0.1:5398，用 Playwright CLI run-code 执行本脚本。
async (page) => {
  const season = '星舟邮局 第二季'
  const episodes = (...names) => names.map((title, i) => ({ no: i + 1, title }))
  const first = ['雨后的归来', '约定之日', '海面的回音', '一封无名的来信']
  const next = ['远方的灯火', '无人知晓的夜航纪略']
  const make = (source, seasonId, title, names) => ({
    source, seasonId, title, yearSeason: null, cover: null, indexShow: `全 ${names.length} 集`,
    totalEps: names.length, airedEps: names.length, type: 'tv', styles: '', episodes: episodes(...names),
  })
  const bundle = make('bili', 101, season, [...first, ...next])
  const single = make('bgm', 201, '星舟邮局 2nd SEASON -暗潮-', first)
  const final = make('bgm', 202, '星舟邮局 Final SEASON -回港-', [next[0], '无人知晓的夜航记略'])
  const details = new Map([bundle, single, final].map(item => [item.seasonId, item]))
  const requests = []
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  await page.setViewportSize({ width: 390, height: 800 })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/search')) {
      const term = url.searchParams.get('kw') ?? ''
      const items = !term.includes('星舟邮局') ? [] : url.pathname.includes('/bili/') ? [bundle] :
        url.pathname.includes('/bgm/') ? [single, final] : []
      return route.fulfill({ json: { ok: true, items: items.map(item => ({ ...item, episodes: [] })) } })
    }
    const item = details.get(Number(url.searchParams.get('id')))
    if (!item) return route.fulfill({ json: { ok: false } })
    requests.push(item.seasonId)
    return route.fulfill({ json: { ok: true, ...item } })
  })
  await page.goto('http://127.0.0.1:5398')
  const search = page.locator('input.search')
  const result = page.locator('.suggest .cand-main, .suggest .series-item')
  await search.fill(season)
  const label = page.getByText('跨季合包', { exact: true })
  await label.waitFor()
  check((await result.first().innerText()).includes(single.title), '单季没有排在合包前')
  check(await result.filter({ hasText: season }).count() === 1, '合包条目缺失或重复')
  check(requests.length === 3 && new Set(requests).size === 3, '详情核对重复或超预算')
  await result.filter({ has: label }).click()
  await page.getByRole('dialog').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await search.fill('星舟邮局')
  await result.first().waitFor()
  check(await label.count() === 0, '普通搜索沿用了旧查询的合包提示')
  return { result: '通过：单季优先、合包保留且可打开、提示不串词', detailRequests: requests.length }
}
