// 在 127.0.0.1:5398 启动隔离的 Vite，并在全新 Playwright 会话中运行。
async (page) => {
  const origin = 'http://127.0.0.1:5398'
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const titles = Array.from({ length: 151 }, (_, i) => `离线导入样本${i + 1001}`)
  const sources = ['bili', 'tencent', 'iqiyi', 'bgm']
  const chunk = 24
  const bgmGates = Array.from({ length: Math.ceil(titles.length / chunk) }, () => Promise.withResolvers())
  const releaseLast = Promise.withResolvers()
  let resumedTail = null
  let fixture = titles
  const calls = []
  await page.addInitScript(() => {
    // CLI 遇到原生对话框会提前返回，即使脚本注册了 dialog 处理器。
    const confirm = window.confirm
    window.confirm = (message) => message === '确定放弃这份导入草稿？' || confirm.call(window, message)
    const stats = window.draftStats = { reads: 0, writes: 0, puts: 0, lastPut: 0, resultAt: 0, committed: 0, atResult: 0 }
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, ...options) {
      if (mode === 'readwrite' && (typeof stores === 'string' ? [stores] : stores).includes('importDraft')) stats.writes++
      return transaction.call(this, stores, mode, ...options)
    }
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'importDraft' && key === 'draft') stats.reads++
      return get.call(this, key)
    }
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...args) {
      const request = put.call(this, value, ...args)
      if (this.name === 'importDraft' && typeof value.key === 'number') {
        stats.puts++
        this.transaction.addEventListener('complete', () => { stats.lastPut = performance.now(); stats.committed++ })
        if (stats.failNext) {
          stats.failNext = false
          this.transaction.abort()
        }
      }
      return request
    }
    new MutationObserver(() => {
      if (!stats.resultAt && document.querySelector('.imp-foot')) {
        stats.resultAt = performance.now()
        stats.atResult = stats.committed
      }
    }).observe(document, { childList: true, subtree: true })
  })
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const source = url.pathname.match(/^\/api\/(\w+)\/search$/)?.[1]
    if (!sources.includes(source)) return route.fulfill({ json: { ok: false } })
    const title = url.searchParams.get('kw')
    const index = fixture.indexOf(title)
    check(index >= 0, `意外查询：${title}`)
    calls.push(`${source}:${title}`)
    const group = Math.floor(index / chunk)
    if (fixture === titles && source === 'bili' && index === Math.min((group + 1) * chunk, titles.length) - 1) bgmGates[group].resolve()
    if (fixture === titles && source === 'bgm') {
      await bgmGates[group].promise
      if (index === titles.length - 1) await releaseLast.promise
    }
    if (resumedTail && source === 'bgm' && index > 0) await resumedTail.promise
    return route.fulfill({ json: { ok: true, items: [{
      title, seasonId: index * 10 + sources.indexOf(source) + 1,
      source: source === 'tencent' ? 'iqiyi' : source,
      ...(source === 'tencent' ? { site: '腾讯视频', pageUrl: `https://v.qq.com/x/cover/sample${index}.html` } : {}),
      cover: null, yearSeason: '2024', type: 'tv', styles: '', indexShow: '全12集', totalEps: 12, airedEps: 12,
    }] } })
  })

  await page.goto(origin)
  const open = () => page.getByRole('button', { name: '导入', exact: true }).click()
  const discard = () => page.getByRole('button', { name: '放弃草稿' }).click()
  const progress = page.locator('.imp-count b')
  const resume = page.getByRole('button', { name: '继续检索' })
  await open()
  const input = page.locator('.imp-pick input[type=file]')
  const results = page.locator('.imp-row')
  const submit = () => input.setInputFiles({ name: 'fixture.txt', mimeType: 'text/plain', buffer: Buffer.from(fixture.join('\n')) })
  const draftRows = () => page.evaluate(async () => {
    const { db } = await import('/src/db.ts')
    const entries = await db.importDraft.toArray()
    return entries.filter((entry) => typeof entry.key === 'number')
  })
  const libraryCount = () => page.evaluate(async () => {
    const { db } = await import('/src/db.ts')
    return await db.works.count() + await db.seasons.count()
  })

  check(await libraryCount() === 0 && (await draftRows()).length === 0, '必须使用空番库、空草稿的新会话')
  await submit()
  await page.waitForFunction((n) => Number(document.querySelector('.imp-count b')?.textContent) === n, titles.length - 1, { timeout: 100_000 })
  check(await results.count() === 0, '最后一条未返回前不应显示最终可导入结果')
  const tailAt = await page.evaluate(() => performance.now())
  releaseLast.resolve()
  await results.first().waitFor()
  const rows = await draftRows()
  const stats = await page.evaluate(() => window.draftStats)
  check(stats.atResult === titles.length, '最后一行还未提交就显示了结果')
  check(rows.length === titles.length && await results.count() === titles.length, '未完整保存或展示结果')
  check(rows.every(({ key, row }, i) => i === key && row.input === titles[i] && row.picked?.title === titles[i] && !row.excluded), '默认选择或行顺序有变化')
  check(calls.length === titles.length * sources.length && new Set(calls).size === calls.length, '四源请求缺失或重复')
  check(stats.puts === titles.length && stats.writes === stats.reads + 1 && stats.reads < titles.length / 2, '草稿没有合并写入，或重复提交已有行')
  const digest = await page.evaluate(async (value) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))), (b) => b.toString(16).padStart(2, '0')).join(''), rows)
  const largeBatch = { ...stats, tailCommitMs: stats.lastPut - tailAt, tailResultMs: stats.resultAt - tailAt, rowCount: rows.length, requests: calls.length, digest }

  await discard()
  fixture = ['湖边远足', '夜行列车', '山谷信号']
  // Close and reopen as soon as the first completed row is rendered.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('.imp-count b')?.textContent !== '1') return
      observer.disconnect()
      document.querySelector('.imp-head-actions .imp-close:last-child').click()
      document.querySelector('.head-link').click()
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await submit()
  await resume.waitFor()
  check((await progress.textContent()) === '1', '立即关闭重开时丢失已完成行')
  calls.length = 0
  await resume.click()
  await results.first().waitFor()
  check(calls.length === 8 && calls.every((call) => !call.endsWith(fixture[0])), '继续检索重复请求已保存行')
  check((await draftRows()).map(({ row }) => row.input).join() === fixture.join(), '继续检索后草稿行缺失或错序')

  await discard()
  fixture = ['极地航行', '雨中灯塔', '峡谷营地']
  await submit()
  await page.waitForFunction(() => document.querySelector('.imp-count b')?.textContent === '1')
  await page.reload()
  await open()
  await resume.waitFor()
  check((await progress.textContent()) === '1', '刷新后丢失了已显示完成的行')
  calls.length = 0
  resumedTail = Promise.withResolvers()
  await resume.click()
  await page.waitForFunction(() => document.querySelector('.imp-count b')?.textContent === '1')
  const end = Date.now() + 5000
  while (calls.length < 8 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10))
  check(calls.length === 8 && calls.every((call) => !call.endsWith(fixture[0])), '刷新后重复请求已保存行')
  resumedTail.resolve()
  await results.first().waitFor()
  check(await page.evaluate(() => window.draftStats.atResult) === 2, '剩余两行未全部落盘就显示了结果')
  await page.reload()
  await open()
  await results.first().waitFor()
  check(await results.count() === 3 && calls.length === 8, '完整草稿刷新后未直接恢复结果')

  await discard()
  fixture = ['花园来信', '午后列车', '群岛探险']
  resumedTail = Promise.withResolvers()
  await page.evaluate(() => { window.draftStats.failNext = true })
  await submit()
  await page.getByRole('alert').filter({ hasText: '本地草稿未能完整保存' }).waitFor()
  check((await progress.textContent()) === '0' && (await draftRows()).length === 0, '事务失败不应计入已保存进度')
  resumedTail.resolve()
  await results.first().waitFor()
  check(await results.count() === 3 && (await draftRows()).map(({ key }) => key).join() === '1,2', '失败不应丢弃当前候选或后续草稿')
  await page.reload()
  await open()
  await resume.waitFor()
  check((await progress.textContent()) === '2', '刷新后应按实际已保存行恢复进度')
  calls.length = 0
  await resume.click()
  await results.first().waitFor()
  check(calls.length === 4 && calls.every((call) => call.endsWith(fixture[0])), '事务失败后只应补查未保存行')
  check((await draftRows()).map(({ row }) => row.input).join() === fixture.join(), '事务失败恢复后草稿行缺失或错序')
  check(await libraryCount() === 0, '验证不应写入作品或季度表')
  return { 结果: '通过：151 行、关闭重开、刷新续查、1–2 行尾部、事务异常、番库未写入', largeBatch }
}
