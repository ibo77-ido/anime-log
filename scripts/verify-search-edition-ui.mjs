// 启动 npm run dev -- --host 127.0.0.1 --port 5297，再用独立 Playwright CLI 会话运行：
// playwright-cli run-code --filename scripts/verify-search-edition-ui.mjs
async (page) => {
  const origin = 'http://127.0.0.1:5297'
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const make = (seasonId, source, title, yearSeason, extra) => ({
    seasonId, source, title, yearSeason, cover: null, indexShow: '全 4 集',
    totalEps: 4, airedEps: 4, type: 'tv', styles: '', ...extra,
  })
  const episodes = [{ no: 1, title: '送达无声港' }, { no: 4, title: '海面的回音' }]
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const [, source] = url.pathname.match(/^\/api\/(\w+)\/search$/) ?? []
    if (!source) return route.fulfill({ json: { ok: false } })
    const term = url.searchParams.get('kw') ?? ''
    const split = {
      bili: [make(1, 'bili', '星舟邮局（国语版）', '2003'), make(2, 'bili', '云顶远足', '2003')],
      bgm: [make(3, 'bgm', '星舟邮局（中配）', '2003')],
      iqiyi: [make(4, 'iqiyi', '星舟邮局（粤语版）', '2004', { site: '爱奇艺', externalVerified: true })],
    }
    const grouped = {
      bili: [make(5, 'bili', '深海信号', '2005', { episodes })],
      bgm: [make(6, 'bgm', '深海信号', '2006', { episodes })],
      tencent: [make(7, 'iqiyi', '深海信号', null, { episodes, site: '腾讯视频' })],
    }
    const scoped = {
      bili: [make(8, 'bili', '星舟邮局', '2003', { catalogAliases: ['星舟邮局 第二季'] }),
        make(9, 'bili', '星舟邮局 第二季', '2003'), make(10, 'bili', '星舟邮局 第三季', '2003')],
    }
    const items = term.includes('深海信号') ? grouped[source] : term.includes('第二季') ? scoped[source] : split[source]
    return route.fulfill({ json: { ok: true, items: items ?? [] } })
  })
  await page.goto(origin)
  const rows = page.locator('.suggest .cand-main, .suggest .series-item')
  const search = page.locator('input.search')
  const query = async (text) => {
    await search.fill(text)
    await rows.first().waitFor()
    await page.waitForFunction(() => !/正在.*搜索|仍在检索/.test(document.querySelector('.suggest')?.textContent ?? ''))
  }
  const row = (title) => rows.filter({ has: page.getByText(title, { exact: true }) })
  const status = (result) => result.locator('.cand-edition').allTextContents()
  const expectStatus = async (result, ...expected) => {
    const labels = await status(result)
    check(JSON.stringify(labels) === JSON.stringify(expected), `版本提示错误：${await result.first().innerText()} ${JSON.stringify(labels)}，应为 ${JSON.stringify(expected)}`)
  }

  await query('星舟邮局 国语版（2003）')
  await expectStatus(row('星舟邮局（国语版）'), '版本已证实')
  await expectStatus(row('星舟邮局（中配）'), '版本待核对')
  await expectStatus(row('星舟邮局（粤语版）'), '版本明确不符')
  await expectStatus(row('云顶远足'))
  await query('星舟邮局 粤语版（2003）')
  await expectStatus(rows.first(), '版本待核对')
  check(await page.getByText('版本已证实', { exact: true }).count() === 0, '无匹配版本时不能标已证实')

  await query('星舟邮局 第二季（2003）')
  await expectStatus(row('星舟邮局'), '版本待核对')
  await expectStatus(row('星舟邮局 第二季'), '版本已证实')
  await expectStatus(row('星舟邮局 第三季'))

  await query('深海信号 国语版')
  check(await rows.count() === 1, '三源应保留原有归组')
  await expectStatus(rows.first(), '版本待核对')
  await query('深海信号')
  check(await rows.count() === 1, '普通查询应保留原有归组')
  await expectStatus(rows.first())

  await query('深海信号（2005）')
  await expectStatus(rows.first(), '版本已证实')
  check(/B 站 · 版本已证实/.test(await rows.first().ariaSnapshot()), '已证实必须对应 B 站代表条目')

  await query('深海信号（2007）')
  const groupedRow = rows.first()
  await expectStatus(groupedRow, '版本待核对')
  check(/腾讯视频 · 版本待核对/.test(await groupedRow.ariaSnapshot()), '切换代表来源后，不能沿用其他源的状态')
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 760 })
    check(await groupedRow.evaluate((button) => {
      const body = button.querySelector('.cand-body').getBoundingClientRect()
      const panel = button.closest('.suggest')
      return panel.scrollWidth <= panel.clientWidth + 1 &&
        [...button.querySelectorAll('.cand-edition')].every((label) => [...label.getClientRects()]
          .every((rect) => rect.left >= body.left - 1 && rect.right <= body.right + 1))
    }), `${width}px 下版本提示溢出`)
  }
  await search.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  check(await groupedRow.evaluate((el) => el === document.activeElement), '提示不应增加 Tab 停靠点')
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: '比较来源' }).waitFor()
  return '通过：三态、首位未确认、季号歧义、多源去重、普通查询、可访问名称、键盘预览与三种宽度'
}
