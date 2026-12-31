/** 隔离生产包验收。使用已安装的 Playwright；第三方响应固定为测试样本，不作为可达性成绩。 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { preview } from 'vite'
import { withMediaServer } from './media-lab/service.mjs'
import { captureSearch, openProbePanel, selectProbeSources } from './media-lab/probe-ui.mjs'
import { parseBangumiMedia, requestMedia } from '../shared/media-discovery.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const cases = [
  ['movie','电影','电影','流浪地球2','部'], ['series','电视剧','华语剧','三体','集'],
  ['documentary','纪录片','纪录片','人生一串','集'], ['variety','综艺','综艺','歌手2024','期'],
  ['novel','小说','小说','开端','章'], ['manga','漫画','漫画','海贼王','话'],
]
const button = (loc, name) => loc.getByRole('button', { name, exact: true })
const click = (loc, name) => button(loc, name).click()
const fill = (loc, label, value) => loc.getByLabel(label, { exact: true }).fill(value)
const privateHost = 'private.example.com'
const errors = []
const idb = page => page.evaluate(async () => {
  const request = indexedDB.open('anime-log')
  const value = r => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error)
  })
  const db = await value(request)
  try { return await value(db.transaction('mediaShelf').objectStore('mediaShelf').getAll()) }
  finally { db.close() }
})
async function checkWidth(page) {
  const bad = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('dialog[open]')]
    .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => `${e.className} ${e.scrollWidth} > ${e.clientWidth}`))
  assert.deepEqual(bad, [])
}
async function setup(browser, base, mobile) {
  const ctx = await browser.newContext({ viewport: mobile ? { width: 360, height: 780 } : { width: 1280, height: 850 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', locale: 'zh-CN' })
  const page = await ctx.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  const requests = []
  let slowBgm = false
  await ctx.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url())
    if (u.hostname === privateHost || req.postData()?.includes(privateHost) || req.url().includes(privateHost)) errors.push('私链被外发')
    if (u.pathname === '/api/media/search' && u.searchParams.get('source')?.startsWith('weread')) {
      const source = u.searchParams.get('source'), query = u.searchParams.get('q')
      if (mobile || req.headers()['x-anime-log-source'] !== 'weread') errors.push('微信读书请求未隔离')
      requests.push([source,query])
      const { requestWeread } = await import('../server/media-weread.mjs')
      const books = [{title:query,author:'样本作家',bookId:'7890',deepLink:'https://weread.qq.com/book-detail?type=1&v=dcd326b0811e752b6g018459'}]
      const result = await requestWeread('novel',query,undefined,{ANIME_LOG_WEREAD:'1',WEREAD_API_KEY:'synthetic'},
        async () => Response.json({results:[{scope:source==='wereadNovel'?16:17,books:books.map(bookInfo=>({bookInfo}))}]}),source)
      return route.fulfill({json:result})
    }
    if (u.hostname === 'api.tvmaze.com') {
      const shows = [[53277,'3 Body Problem','2024','Scripted'],[65038,'Three-Body','2023','Scripted'],[56716,'San Ti','2022','Animation']]
      const q = u.searchParams.get('q')
      if (!q && !['/shows/53277/akas','/shows/65038/akas'].includes(u.pathname)) errors.push('不应查错误媒介或访问外链')
      requests.push(['tvmaze', q || u.pathname])
      return route.fulfill({headers:{'access-control-allow-origin':'*'},json:q ? shows.map(([id,name,year,type])=>({
        show:{id,name,premiered:year+'-01-15',type,url:'https://www.tvmaze.com/shows/'+id+'/test'}
      })):[{name:'三体'}]})
    }
    if (u.hostname === 'openlibrary.org' && u.pathname === '/search.json') {
      const q = u.searchParams.get('title')
      if (!u.searchParams.get('fields')?.split(',').includes('editions.isbn')) errors.push('未请求同版书号')
      requests.push(['openlibrary',q])
      return route.fulfill({headers:{'access-control-allow-origin':'*'},json:{numFound:1,start:0,
        docs:[{key:'/works/OL34294890W',title:'开端',author_name:['&#31048;&#31095;&#21531;'],first_publish_year:2022,
          editions:{numFound:1,start:0,docs:[{key:'/books/OL46511163M',title:'开端',isbn:['9781087911397']}]}}]}})
    }
    if (u.hostname === 'zh.wikipedia.org' || (u.pathname === '/api/media/search' && u.searchParams.get('source') === 'wikipedia')) {
      const query = mobile ? u.searchParams.get('titles').split('|')[0] : u.searchParams.get('q')
      requests.push(['wikipedia',query])
      return route.fulfill({json: mobile ? {error:{code:'maxlag'}} : {state:'blocked',items:[]},headers:{'access-control-allow-origin':'*'}})
    }
    const wiki = u.hostname === 'www.wikidata.org' && u.pathname === '/w/api.php'
    if (wiki || (u.pathname === '/api/media/search' && ['wikidata','wikidataAuthor'].includes(u.searchParams.get('source')))) {
      if (mobile !== wiki) errors.push('维基数据请求路径错误')
      const authors = {success:1,entities:{Q91:{id:'Q91',labels:{zh:{language:'zh',value:'林風'}}}}}
      const entities = {success:1,entities:{Q88:{id:'Q88',claims:{
        P31:[{rank:'normal',mainsnak:{property:'P31',snaktype:'value',datavalue:{value:{id:'Q21198342'}}}}],
        P50:[{rank:'normal',mainsnak:{property:'P50',snaktype:'value',datavalue:{value:{id:'Q91','entity-type':'item'}}}}],
        P973:[{rank:'normal',mainsnak:{property:'P973',snaktype:'value',datatype:'url',datavalue:{value:'https://manga.bilibili.com/detail/mc123'}}}],
      }}}}
      const mockWiki = params => {
        const labels = params.get('props') === 'labels'
        if (params.get('ids') !== (labels ? 'Q91' : 'Q88') || params.has('search')) errors.push('作者或作品编号错配')
        if (labels) requests.push(['labels',params.get('ids')])
        return labels ? authors : entities
      }
      if (wiki && u.searchParams.get('action')==='wbgetentities') return route.fulfill({json:mockWiki(u.searchParams),headers:{'access-control-allow-origin':'*'}})
      const query = u.searchParams.get(wiki ? 'search' : 'q')
      requests.push(['wikidata',query])
      const response = { success: 1, searchinfo: { search: query }, search: [{ id: 'Q88', label: '晴空', description: '日本漫畫' }] }
      const result = wiki ? null : await requestMedia('manga', query, u.searchParams.get('source'), undefined, async url => Response.json(url.includes('wbgetentities') ? mockWiki(new URL(url).searchParams) : response))
      return route.fulfill({ json: wiki ? response : result, headers: { 'access-control-allow-origin': '*' } })
    }
    const pwa = ['api.bgm.tv','bgmapi.anibt.net'].includes(u.hostname) && u.pathname.endsWith('/search/subjects')
    if (u.pathname === '/api/media/search' || pwa) {
      if (mobile !== pwa) errors.push('客户端搜索路径错误')
      const query = pwa ? req.postDataJSON().keyword : u.searchParams.get('q')
      const source = pwa ? (u.hostname==='api.bgm.tv'?'bgm':'bgmMirror') : u.searchParams.get('source')
      requests.push([source, query])
      if (query === '海航 11：归来' || query === '海航') {
        const mock = keyword => ({ data: keyword !== '海航' ? [] : ['海航', '海航 拾壹：归来', '海航 拾贰：归来'].map((name, i) => ({
          id: 600 + i, name: name.split('：')[0], name_cn: name, type: 1, platform: '小说', infobox: [{ key: '作者', value: '林风' }],
        })) })
        const json = pwa ? mock(query) : await requestMedia('novel',query,source,undefined,
          async (_url,init) => Response.json(mock(JSON.parse(init.body).keyword)))
        return route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } })
      }
      if (slowBgm && query === '晴空' && source === 'bgm') {
        slowBgm = false
        // 双端都让真实计时器触发首查超时，模拟迟到响应，不能污染后续查询。
        await new Promise(resolve => setTimeout(resolve, 5300))
        return route.fulfill({json:pwa?{data:[]}:{state:'empty',items:[]},headers:{'access-control-allow-origin':'*'}})
      }
      const i = cases.findIndex(c => c[3] === query || (query === '航海王' && c[0] === 'manga'))
      if (query === '晴空' && source === 'bgm') return route.fulfill({json:pwa?{data:[]}:{state:'empty',items:[]},headers:{'access-control-allow-origin':'*'}})
      if (i < 0 || source === 'iqiyi') return route.fulfill({ json: { state: 'blocked', items: [] } })
      const [kind,,platform] = cases[i]
      const data = query === '海贼王' ? [] : [{ name: query, platform, id: 3100+i, date: '2023-01-01', type: i < 4 ? 6 : 1 }]
      const items = parseBangumiMedia({ data }, kind, query)
      return route.fulfill({ json: pwa ? { data } : { state: items.length ? 'ok' : 'empty', items }, headers: { 'access-control-allow-origin': '*' } })
    }
    if (u.origin !== new URL(base).origin) return route.fulfill({ contentType: 'text/html', body: '<title>隔离落点</title>' })
    if (u.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, items: [] } })
    return route.continue()
  })
  await page.goto(base)
  await button(page.locator('nav[aria-label="入口"]'), '设置').waitFor()
  const categories = page.getByRole('group', { name: '作品分类' })
  assert.equal(await categories.count(), 0, '全新资料不应默认开启试用')
  const experiment = await dataSettings(page)
  const trial = experiment.getByLabel('试用影视书架', { exact: true })
  assert.equal(await trial.isChecked(), false)
  await trial.check()
  await click(experiment,'关闭设置')
  await page.reload()
  await button(categories, '全部').waitFor()
  return { ctx, page, requests, delayNextBgm: () => { slowBgm = true } }
}
async function openShelf(page, kind) {
  const categories = page.getByRole('group', { name: '作品分类' })
  await click(categories, '全部')
  await click(page.locator('.cl-toolbar'), '手动添加')
  await click(page.locator('[aria-label="选择手动添加的类型"]'), kind)
  const shelf = page.locator('.ms-dialog')
  await shelf.getByLabel('作品名', { exact: true }).waitFor()
  assert.equal(await shelf.locator('.ms-title .ms-spine').getAttribute('data-kind'), cases.find(c => c[1] === kind)[0])
  await click(shelf, '返回书架')
  const tabs = page.getByRole('group', { name: '查找分类' })
  assert.equal(await button(tabs, kind).getAttribute('aria-pressed'), 'true')
}
async function dataSettings(page) {
  await click(page.locator('nav[aria-label="入口"]'), '设置')
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('tab', { name: '数据', exact: true }).click()
  return settings
}
async function checkProbe(browser, base, mobile) {
  const { ctx, page, requests } = await setup(browser, base, mobile)
  try {
    const shelf = await openProbePanel(page)
    for (const [i, [, label,, query]] of cases.entries()) {
      assert.deepEqual(await selectProbeSources(shelf, label, ['bgm'], false), ['bgm'])
      await fill(shelf, '作品标题', query)
      const result = await shelf.evaluate(captureSearch)
      const ref = 'bgm:subject:' + (3100 + i)
      assert.deepEqual(result.states, { bgm: 'ok' })
      assert.deepEqual(result.results, [ref])
      assert.deepEqual(result.resultSources, { [ref]: 'bgm' })
      assert(result.firstCandidateMs !== null && result.firstCandidateMs <= result.ms)
    }
    assert.deepEqual(requests, [...cases.map(c => ['bgm', c[3]]), ['bgm', '航海王']])
    assert.deepEqual(await idb(page), [])
    console.log('通过：模拟六类采集入口、首候选、逐卡 ID 与来源，无实网或真实计分', mobile ? 'PWA' : '桌面')
  } finally { await ctx.close() }
}
async function exercise(browser, base, mobile) {
  await checkProbe(browser, base, mobile)
  const { ctx, page, requests, delayNextBgm } = await setup(browser, base, mobile)
  const shelf = page.locator('.ms-dialog'), launch = page.locator('.ml-dialog')
  const jump = async (label, target) => {
    await shelf.locator('.ms-feedback button').filter({hasText:label}).click()
    assert(await shelf.locator(target).evaluate(el => {
      const box = el.getBoundingClientRect(), body = el.closest('.ms-body').getBoundingClientRect()
      return document.activeElement === el && box.top >= body.top - 1 && box.top < body.bottom
    }), `搜索反馈未定位到 ${target}`)
  }
  await openShelf(page, '电影')
  for (const [kind,label,,query,unit] of cases) {
    await click(shelf, label)
    await fill(shelf, '作品标题', query)
    await click(shelf, '搜索')
    await button(shelf, '核对收藏').waitFor()
    if (!mobile && ['部','集','期'].includes(unit)) await shelf.getByText(/部分来源暂不可用/).waitFor()
    if (kind === 'manga') await shelf.getByText(/另查：航海王/).waitFor()
    await checkWidth(page)
    await jump(/查看 \d+ 条结果/, '.ms-find h4[tabindex]:focus')
    await click(shelf, '核对收藏')
    if (unit !== '部') await fill(shelf, `当前${unit}数`, '3')
    const reading = ['话','章'].includes(unit)
    if (reading) {
      await fill(shelf, '卷 / 册', '上册'); await fill(shelf, '章节名', '第三章'); await fill(shelf, '页码', '42')
      await fill(shelf, '作者 / 笔名', '示例作者')
    } else {
      await fill(shelf, '已播放秒数', '121')
      if (unit === '期') await fill(shelf, '播出日期', '2024-06-07')
    }
    await fill(shelf, '分段 / 番外', '上篇')
    await click(shelf, '确认收藏')
    await button(shelf, '保存进度').waitFor()
    const saved = (await idb(page)).find(r => r.kind === kind)
    assert.equal(saved.position.unit, unit)
    assert.equal(saved.position.part, '上篇')
    assert.equal(reading ? saved.position.page : saved.position.seconds, reading ? 42 : 121)
    if (unit === '期') assert.equal(saved.position.date, '2024-06-07')
    assert.equal(saved.position.number, unit === '部' ? 0 : 3)
    const completed = shelf.getByLabel('已完成这部作品')
    await completed.check(); await click(shelf, '保存进度'); await button(shelf, '撤销上次进度').waitFor()
    assert.equal((await idb(page)).find(r => r.kind === kind).position.done, true)
    await click(shelf, '撤销上次进度'); await shelf.getByText('已撤销上次记录').waitFor()
    const before = await idb(page)
    assert.deepEqual(before.find(r => r.kind === kind).position, saved.position)
    const trigger = reading ? '去哪读' : '去哪看'
    await click(shelf, trigger)
    await launch.getByText(/Bangumi · 作品资料/).waitFor()
    if (kind === 'novel') {
      await launch.getByText('添加本作私人链接').click()
      await fill(launch, '自定义平台名', '本机验证站'); await fill(launch, '私人作品链接', `https://${privateHost}/novel`)
      await click(launch, '保存私人链接'); await launch.getByText('已存到本机').waitFor()
      await click(launch, '设为首选 本机验证站')
      let asked = ''
      page.once('dialog', async d => { asked = d.message(); await d.dismiss() })
      await launch.locator('button.ml-private').filter({ hasText: /本机验证站/ }).click()
      assert.ok(asked.includes(privateHost))
      await click(launch, '关闭平台选择'); await click(shelf, trigger)
      await launch.locator('button.ml-private').filter({ hasText: /本机验证站.*本作首选/ }).waitFor()
    }
    await checkWidth(page)
    const [popup] = await Promise.all([ctx.waitForEvent('page', { timeout: 5000 }), launch.getByRole('link', { name: /Bangumi · 作品资料/ }).click()])
    await popup.waitForURL(saved.links[0].url); await popup.close()
    assert.deepEqual(await idb(page), before)
    await click(launch, '关闭平台选择')
    await shelf.getByText('管理收藏').click(); await click(shelf, '移到已移除')
    await click(shelf, '已移除'); await shelf.locator('button.ms-summary').click(); await click(shelf, '恢复收藏')
    await click(shelf, '返回收藏'); await shelf.locator('button.ms-summary').filter({ hasText: saved.title }).waitFor()
    assert.deepEqual((await idb(page)).find(r => r.kind === kind).position, saved.position)
    console.log('通过', mobile ? '360px 独立 PWA' : '桌面', label, '搜索、进度、撤销、打开、移除恢复')
  }
  assert.ok(requests.some(([,q]) => q === '航海王'))
  assert.ok(!requests.some(([source]) => ['wikidata','wikipedia','weread','wereadNovel'].includes(source)))
  const rescue = requests.length
  await fill(shelf,'作品标题','晴空'); await click(shelf,'搜索')
  await button(shelf,'补查 · 维基数据').waitFor();await checkWidth(page)
  await jump('查看来源状态', '.ms-states')
  assert.deepEqual(requests.slice(rescue),[['bgm','晴空']])
  await click(shelf,'补查 · 维基数据')
  await shelf.locator('[data-media-ref="wikidata:item:Q88"]').waitFor()
  assert.deepEqual(requests.slice(rescue),[['bgm','晴空'],['wikidata','晴空']])
  assert.equal(await shelf.getByLabel('维基数据',{exact:true}).isChecked(),false)
  assert.equal(await shelf.locator('[data-source="bgm"]').count(),1)
  assert.equal(await button(shelf,'补查 · 维基数据').count(),0)
  await fill(shelf,'作品标题','另一个标题');assert.equal(await shelf.locator('[data-source]').count(),0)
  console.log('通过：首查无结果后主动补查，仅请求点选来源，旧来源状态保留、换词清空、不改默认')
  // 一个源有结果、另一个不可用：补查不覆盖已有卡，不重发主源或借用平台补查授权。
  await shelf.getByLabel('中文维基百科',{exact:true}).check()
  const partialStart = requests.length
  await fill(shelf,'作品标题','海贼王'); await click(shelf,'搜索')
  await button(shelf,'补查 · 维基数据').waitFor()
  const original = shelf.locator('[data-media-source="bgm"][data-media-ref="bgm:subject:3105"]')
  await original.waitFor()
  await click(shelf,'补查 · 维基数据')
  await shelf.locator('[data-source="wikidata"][data-state="empty"]').waitFor()
  assert.equal(await original.count(),1)
  assert.equal(await shelf.locator('[data-source="wikipedia"][data-state="blocked"]').count(),1)
  assert.deepEqual(requests.slice(partialStart).sort(),[['bgm','海贼王'],['bgm','航海王'],['wikipedia','海贼王'],['wikidata','海贼王'],['wikidata','航海王']].sort())
  await shelf.getByLabel('中文维基百科',{exact:true}).uncheck()
  assert.equal(await shelf.locator('[data-source]').count(),0)
  console.log('通过：部分失败时主动补查保留已有候选、逐卡来源及故障状态，未重复首查')
  await shelf.getByLabel('维基数据',{exact:true}).check()
  delayNextBgm()
  await fill(shelf,'作品标题','晴空'); await click(shelf,'搜索')
  const preserved = shelf.locator('[data-media-ref="wikidata:item:Q88"]')
  await preserved.waitFor()
  await shelf.locator('[data-source="bgm"][data-state="timeout"]').waitFor()
  const beforeRetry = requests.length
  await checkWidth(page)
  await click(shelf,'重试 · Bangumi')
  await shelf.locator('[data-source="bgm"][data-state="empty"]').filter({hasText:'首次：超时'}).waitFor()
  assert.deepEqual(requests.slice(beforeRetry),[['bgm','晴空']])
  assert.equal(await preserved.count(),1)
  assert.equal(await shelf.locator('[data-retry-source]').count(),0)
  await shelf.getByLabel('维基数据',{exact:true}).uncheck()
  console.log('通过：超时单源重试，保留首次超时记录和其他来源候选，无匹配不再提示重试')
  await click(shelf,'小说')
  const byTitle = requests.length
  const full = '海航 11：归来'
  await fill(shelf,'作品标题',full+' 作者：林风'); await click(shelf,'搜索')
  await button(shelf,'按主书名补查').waitFor()
  assert.deepEqual(requests.slice(byTitle),[['bgm',full]])
  await click(shelf,'按主书名补查')
  await shelf.locator('[data-media-ref="bgm:subject:601"]').waitFor()
  assert.equal(await shelf.locator('[data-media-ref]').count(),1)
  assert.equal(await button(shelf,'按主书名补查').count(),0)
  await shelf.locator('[data-source="bgm"]').filter({hasText:'首次：无匹配'}).filter({hasText:'已按主书名补查：海航'}).waitFor()
  assert.deepEqual(requests.slice(byTitle),[['bgm',full],mobile?['bgm','海航']:['bgmBook',full]])
  await checkWidth(page)
  await click(shelf,'漫画')
  console.log('通过：编号题名点选主书名补查，排除整本和其他编号，保留首次无匹配，不发作者')
  const routeStart = requests.length
  assert.ok(!requests.some(([source])=>source==='bgmMirror'))
  await shelf.getByLabel('改用 Bangumi 镜像',{exact:true}).check()
  await click(shelf,'小说'); assert.equal(await shelf.getByLabel('改用 Bangumi 镜像',{exact:true}).isChecked(),false)
  await click(shelf,'漫画'); assert.equal(await shelf.getByLabel('改用 Bangumi 镜像',{exact:true}).isChecked(),true)
  await fill(shelf, '作品标题', '海贼王'); await click(shelf,'搜索'); await click(shelf,'另存版本')
  assert.deepEqual(requests.slice(routeStart),[['bgmMirror','海贼王'],['bgmMirror','航海王']])
  console.log('通过：主动切换单一镜像、别名沿用线路、按品类保存、同一资料身份')
  await click(shelf,'确认收藏'); await shelf.getByText(/此版本已在书架中/).waitFor()
  await fill(shelf,'版本 / 季度','文库版'); await click(shelf,'确认收藏'); await button(shelf,'保存进度').waitFor()
  const editions = (await idb(page)).filter(r => r.kind === 'manga')
  assert.equal(editions.length,2); assert.equal(editions.find(r => r.edition === '文库版').position.number,0)
  assert.equal(editions.find(r => !r.edition).position.number,3)
  await click(shelf,'返回书架')
  await shelf.getByLabel('Bangumi', {exact:true}).uncheck(); await shelf.getByLabel('维基数据',{exact:true}).check()
  await click(shelf,'电影'); await click(shelf,'漫画')
  const beforeAuthors = requests.length
  await fill(shelf,'作品标题','晴空 作者：林风'); await click(shelf,'搜索')
  await shelf.locator('[data-media-ref="wikidata:item:Q88"]').getByText(/林风/).waitFor()
  await fill(shelf,'作品标题','晴空 作者：林海'); await click(shelf,'搜索')
  await shelf.locator('[data-source="wikidata"][data-state="empty"]').waitFor()
  assert.equal(await shelf.locator('[data-media-ref]').count(),0)
  assert.deepEqual(requests.slice(beforeAuthors),[['wikidata','晴空'],['labels','Q91'],['wikidata','晴空'],['labels','Q91']])
  console.log('通过：阅读按同一作品的公开编号核对署名、繁简匹配、排除同名异作者、未外发作者')
  const last = requests.length
  await fill(shelf,'作品标题','晴空'); await click(shelf,'搜索'); await click(shelf,'核对收藏')
  assert.deepEqual(requests.slice(last),[['wikidata','晴空']])
  await click(shelf,'确认收藏'); await button(shelf,'保存进度').waitFor()
  const linkPanel = shelf.locator('.ms-public')
  const publicComic = 'https://ac.qq.com/Comic/comicInfo/id/234'
  await linkPanel.getByText('关联公开作品页').click()
  await fill(linkPanel,'公开作品页',publicComic+'?ref=share'); assert.equal(await button(linkPanel,'确认关联并同步').isDisabled(),true)
  const bind=async()=>{
    await fill(linkPanel,'公开作品页',publicComic); await click(linkPanel,'确认关联并同步')
    await button(linkPanel,'解除 腾讯动漫 · 自填作品页').waitFor()
  }
  await bind(); await checkWidth(page)
  await click(linkPanel,'解除 腾讯动漫 · 自填作品页'); await button(linkPanel,'解除 腾讯动漫 · 自填作品页').waitFor({state:'hidden'})
  await bind()
  assert.equal(requests.length,last+1)
  const stored = (await idb(page)).find(r=>r.sourceRef==='wikidata:item:Q88')
  assert.deepEqual(stored.links.map(l=>l.url),['https://manga.bilibili.com/detail/mc123','https://www.wikidata.org/wiki/Q88',publicComic])
  assert.equal(stored.links[2].origin,'user');assert.equal(stored.links[0].origin,undefined)
  await click(shelf,'去哪读'); await launch.getByRole('link',{name:/维基数据 · 作品资料/}).waitFor()
  assert.equal(await launch.getByRole('link',{name:/哔哩哔哩漫画 · 作品页/}).getAttribute('href'),stored.links[0].url)
  assert.equal(await launch.getByRole('link',{name:/腾讯动漫 · 自填作品页/}).getAttribute('href'),publicComic)
  console.log('通过：漫画自动作品页、手动补充第二平台、拒绝跟踪参数、逐站解除、补链不联网')
  await checkWidth(page); await click(launch,'关闭平台选择'); await click(shelf,'返回书架')
  console.log('通过：同源另存版本、进度隔离、关闭默认源、仅访问勾选的新源')
  await click(shelf, '小说')
  const countBefore = requests.length
  await fill(shelf,'作品标题','开端')
  await click(shelf.locator('.ms-find'), '去哪读')
  assert.equal(await launch.getByRole('link',{name:/搜索晋江文学城/}).getAttribute('href'), 'https://m.jjwxc.net/search?version=1&kw=%BF%AA%B6%CB&t=1')
  await click(launch, '关闭平台选择')
  await click(shelf,'手动添加'); await shelf.getByText('关联晋江作品（可选）').click()
  const publicBook = 'https://m.jjwxc.net/book2/4292425'
  await fill(shelf,'晋江书号或作品页',publicBook + '?ref=1'); await click(shelf,'确认收藏')
  await shelf.getByText(/请填写晋江数字书号/).waitFor()
  await fill(shelf,'晋江书号或作品页','https://www.jjwxc.net/onebook.php?novelid=4292425')
  await fill(shelf,'作者 / 笔名','祈祷君'); await fill(shelf,'当前章数','2'); await checkWidth(page)
  await click(shelf,'确认收藏'); await button(shelf,'保存进度').waitFor()
  await fill(shelf,'当前章数','6'); await click(shelf,'保存进度'); await click(shelf,'撤销上次进度')
  await shelf.getByText('已撤销上次记录').waitFor()
  await click(shelf,'去哪读'); await checkWidth(page)
  await click(launch,'设为首选 晋江文学城 · 自填作品页')
  const [landing] = await Promise.all([ctx.waitForEvent('page', {timeout:5000}), launch.getByRole('link',{name:/晋江文学城 · 自填作品页/}).click()])
  await landing.waitForURL(publicBook); await landing.close(); await click(launch,'关闭平台选择')
  const jj = (await idb(page)).find(r => r.sourceRef === 'jjwxc:book:4292425')
  assert.equal(jj.links[0].url,publicBook); assert.equal(jj.position.number,2); assert.equal(jj.author,'祈祷君')
  assert.equal(requests.length,countBefore); await click(shelf,'返回书架')
  console.log('通过：不联网检索即可跳转、晋江 GBK、拒绝跟踪地址、关联作品、打开不改进度、撤销')
  await shelf.getByLabel('Bangumi',{exact:true}).uncheck()
  await shelf.getByLabel('Open Library',{exact:true}).check()
  await fill(shelf,'作品标题','开端'); await click(shelf,'搜索')
  const ol = shelf.locator('[data-review-ref="openlibrary:work:OL34294890W"]')
  await ol.getByText(/祈祷君.*书目年份 2022.*版次 ISBN 9781087911397/).waitFor()
  await ol.getByText(/书目未标明体裁/).waitFor()
  assert.deepEqual(requests.slice(countBefore),[['openlibrary','开端']])
  assert.equal(await shelf.locator('[data-media-ref]').count(),0)
  await click(ol,'去哪读'); await launch.getByRole('link',{name:/Open Library · 作品资料/}).waitFor(); await click(launch,'关闭平台选择')
  await click(ol,'核对为小说'); await click(shelf,'确认收藏'); await button(shelf,'保存进度').waitFor()
  const olSaved = (await idb(page)).find(r => r.sourceRef === 'openlibrary:work:OL34294890W')
  assert.equal(olSaved.author,'祈祷君'); assert.equal(olSaved.links[0].url,'https://openlibrary.org/works/OL34294890W')
  await click(shelf,'返回书架')
  await fill(shelf,'作品标题','开端 作者：祈祷君'); await click(shelf,'搜索')
  await ol.getByRole('button',{name:/已核对收藏/}).click()
  assert.equal(await shelf.getByLabel('当前章数',{exact:true}).inputValue(),'')
  await click(shelf,'返回书架'); await shelf.getByLabel('Open Library',{exact:true}).uncheck()
  console.log('通过：公开书目作者解码、待核对不算命中、仅资料入口、与自填晋江书号独立保存')
  const wr = shelf.getByLabel('微信读书·书目',{exact:true})
  assert.equal(await wr.count(),mobile ? 0 : 1)
  if (!mobile) {
    await shelf.getByLabel('Bangumi',{exact:true}).uncheck(); await wr.check()
    await fill(shelf,'作品标题','晴空书目'); await click(shelf,'搜索')
    await shelf.getByText('待核对书目 · 未确认分类',{exact:true}).waitFor()
    await jump(/待核对 \d+ 条/, '.ms-untyped h4')
    assert.equal(await shelf.locator('[data-media-ref]').count(),0)
    await click(shelf,'核对为小说'); assert.equal(await shelf.getByLabel('作者 / 笔名').inputValue(),'样本作家'); await click(shelf,'返回书架')
    await shelf.getByLabel('微信读书·网文',{exact:true}).check()
    await fill(shelf,'作品标题','晴空书目'); await click(shelf,'搜索')
    await shelf.locator('[data-source="weread"][data-state="ok"]').waitFor()
    await shelf.locator('[data-source="wereadNovel"][data-state="ok"]').waitFor()
    assert.equal(await shelf.locator('.ms-untyped').count(),0)
    const book = shelf.locator('[data-media-ref="weread:book:7890"]')
    await click(book,'去哪读'); await launch.getByRole('link',{name:/微信读书 · 查看详情/}).waitFor(); await click(launch,'关闭平台选择')
    await click(book,'核对收藏'); await click(shelf,'确认收藏'); await button(shelf,'保存进度').waitFor()
    const row = (await idb(page)).find(r=>r.sourceRef==='weread:book:7890')
    assert.equal(row.position.number,0);assert.equal(row.links.length,1)
    assert.equal(row.author,'样本作家'); await click(shelf,'返回书架')
    console.log('通过：授权来源主动勾选、待核对不算命中、双渠道同书去重、作品页、收藏')
  }
  await click(shelf,'电视剧')
  await shelf.getByLabel('Bangumi',{exact:true}).uncheck()
  if (!mobile) await shelf.getByLabel('爱奇艺聚合',{exact:true}).uncheck()
  await shelf.getByLabel('TVmaze',{exact:true}).check()
  const tvStart = requests.length
  for (const [id,year] of [[53277,'2024'],[65038,'2023']]) {
    await fill(shelf,'作品标题','三体'); await click(shelf,'搜索')
    const tv = shelf.locator('[data-media-ref="tvmaze:show:'+id+'"]')
    await tv.getByText(new RegExp(year)).waitFor();await checkWidth(page)
    assert.equal(await shelf.locator('[data-media-ref]').count(),2)
    await click(tv,'去哪看');await launch.getByRole('link',{name:/TVmaze · 作品资料/}).waitFor();await click(launch,'关闭平台选择')
    await click(tv,'核对收藏');await click(shelf,'确认收藏');await button(shelf,'保存进度').waitFor();await click(shelf,'返回书架')
  }
  assert.equal(requests.length-tvStart,6)
  assert.equal((await idb(page)).filter(r=>r.sourceRef.startsWith('tvmaze:show:')).length,2)
  await fill(shelf,'作品标题','三体（2023）'); await click(shelf,'搜索')
  await shelf.locator('[data-media-ref="tvmaze:show:65038"]').waitFor()
  assert.equal(await shelf.locator('[data-media-ref]').count(),1)
  assert.equal(await shelf.locator('.ms-local').count(),2) // 本机早先保存的 Bangumi 和 TVmaze 版本
  assert.equal(await shelf.locator('.ms-local').filter({hasText:'2023'}).count(),2)
  assert.equal(requests[tvStart+6][1],'三体')
  await fill(shelf,'作品标题','三体 1999'); await click(shelf,'搜索')
  await shelf.getByText(/缺少指定年份或作者/).waitFor()
  assert.equal(await shelf.locator('[data-media-ref],.ms-local').count(),0)
  await checkWidth(page)
  console.log('通过：两种真人版本按独立节目保存，排除动画，按年筛选本机和联网结果，不猜播放地址')
  await click(shelf, '电影'); await fill(shelf,'作品标题','手动核对'); await click(shelf,'手动添加'); await click(shelf,'确认收藏')
  await button(shelf, '保存进度').waitFor(); await click(shelf, '关闭影视书架')
  // 新版在「全部」作品库续看。首选必须一次点击直达，不能改成打开平台选择器再点链接。
  const resume = page.locator('.cl-resume')
  const entry = resume.locator('[data-return="resume"]')
  await entry.filter({ hasText: '第2章' }).waitFor()
  await checkWidth(page)
  const unchanged = await idb(page)
  const host = mobile ? 'PWA' : '桌面'
  const failures = []
  const caption = await entry.innerText()
  if (!/祈祷君[\s\S]*第2章/.test(caption)) failures.push(`${host} 继续上次缺少作者和位置：${caption}`)
  const favorite = button(resume, '打开首选 晋江文学城 · 自填作品页')
  if (await favorite.count() !== 1) failures.push(`${host} 继续上次未提供唯一的晋江首选直达按钮`)
  else {
    const [direct] = await Promise.all([ctx.waitForEvent('page',{timeout:5000}), favorite.click()])
    await direct.waitForURL(publicBook); await direct.close(); assert.deepEqual(await idb(page), unchanged)
  }
  await entry.click()
  assert.equal(await shelf.getByLabel('当前章数',{exact:true}).inputValue(),'2')
  assert.equal(await shelf.getByLabel('作者 / 笔名',{exact:true}).inputValue(),'祈祷君')
  await click(shelf,'关闭影视书架')
  // 汇总两个端的缺项后统一失败，继续独立验证离线目录与恢复。
  if (failures.length) { errors.push(...failures); console.error('未通过：', ...failures) }
  else console.log('通过：首页最近进度、首选一键打开、未开始版本不抢占、不自动记进度、返回同一版本')
  const settings = await dataSettings(page)
  const [download] = await Promise.all([page.waitForEvent('download'), settings.locator('[data-workflow-control="export_json"]').click()])
  const buffer = await readFile(await download.path())
  assert.doesNotMatch(buffer.toString(), /private\.example\.com|本机验证站/)
  const snap = JSON.parse(buffer.toString())
  assert.equal(snap.mediaShelf.length, mobile ? 13 : 14); assert.deepEqual(snap.mediaShelf, await idb(page))
  const platforms = settings.locator('.ml-settings')
  await platforms.getByText('常用平台',{exact:true}).click()
  await platforms.getByLabel('腾讯视频',{exact:true}).uncheck()
  await platforms.getByText(/私人链接 · 仅本机/).click()
  await click(platforms,'查看地址')
  assert.equal(await platforms.getByLabel('私人链接地址').inputValue(), 'https://' + privateHost + '/novel')
  await checkWidth(page)
  await click(platforms,'解绑'); await click(platforms,'确认解绑')
  await platforms.getByText('此浏览器没有私人链接。').waitFor()
  await settings.getByText(/本机离线目录 ·/).click()
  const catalog = {kind:'novel',sourceId:'000',title:'独立离线小说',originalTitle:'Offline novel',aliases:['断网别名'],author:'作者',year:'2025',region:''}
  const volumes = ['海港（10）', '海港（02） 潮声'].map((title, i) => ({...catalog, title, originalTitle:'', aliases:[], sourceId:String(8980+i)}))
  const ndjson = '番账离线目录 v1\n' + [{...catalog,sourceId:'8999'}, ...volumes].map(row=>JSON.stringify(row)).join('\n') + '\n总计 3\n'
  await settings.getByLabel('导入本机离线目录').setInputFiles({name:'sample.ndjson',mimeType:'application/x-ndjson',buffer:Buffer.from(ndjson)})
  await settings.getByText('目录已更新，可断网按标题或别名查找。').waitFor()
  await click(settings,'关闭设置')
  await ctx.setOffline(true)
  const requestCount = requests.length
  await openShelf(page, '小说')
  await fill(shelf,'作品标题','海港 第二册：潮声 作者：作者')
  await shelf.locator('[data-media-ref="bgm:subject:8981"][data-offline="true"]').waitFor()
  assert.equal(await shelf.locator('[data-media-ref]').count(),1)
  await fill(shelf,'作品标题','断网别名')
  await shelf.getByText('独立离线小说',{exact:true}).waitFor()
  await click(shelf,'核对收藏'); await click(shelf,'确认收藏'); await button(shelf,'保存进度').waitFor()
  assert.ok((await idb(page)).some(r=>r.sourceRef==='bgm:subject:8999'))
  assert.equal(requestCount,requests.length)
  await click(shelf,'返回书架'); await click(shelf,'关闭影视书架')
  console.log('通过：全局管理解绑、离线目录导入、完全断网分册、别名检索和收藏')
  await ctx.close()
  const { ctx: second, page: next } = await setup(browser, base, mobile)
  const panel = await dataSettings(next)
  await click(panel.locator('.data-sheet'), '恢复')
  const [picker] = await Promise.all([next.waitForEvent('filechooser'), click(next.locator('dialog.move-wizard'), '选择备份文件')])
  await picker.setFiles({ name: 'test.json', mimeType: 'application/json', buffer })
  const wizard = next.locator('dialog.move-wizard')
  await click(wizard, '查看恢复预览'); await click(wizard, '确认恢复')
  await wizard.getByRole('table', { name: '搬家核对结果' }).waitFor()
  assert.deepEqual(await idb(next), snap.mediaShelf)
  assert.equal(await next.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('anime-log:launch:'))), false)
  await second.close()
  console.log('通过：导出、私链隔离、第二个空浏览器恢复',snap.mediaShelf.length,'条作品和进度')
}
// 只向隔离静态服务放行；固定响应覆盖第三方请求，DNS 预取/预连接也不出本机。
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
try {
  // withMediaServer 只在新建的临时目录运行，子进程不继承本机目录、账户或上游代理配置。
  for (const key of Object.keys(process.env)) if (/^(ANIME_LOG_|WEREAD_API_KEY$|HTTPS?_PROXY$)/i.test(key)) delete process.env[key]
  await withMediaServer(async (origin,cwd) => {
    await cp('dist', join(cwd, 'dist'), { recursive: true })
    await exercise(browser, origin, false)
  })
  const pwa = await preview({ configFile: false, envFile: false, base: '/anime-log/', mode: 'mobile-pwa', build: { outDir: 'logs/media-lab/pwa' }, preview: { host: '127.0.0.1', port: 0, strictPort: false, open: false } })
  try { await exercise(browser, `http://127.0.0.1:${pwa.httpServer.address().port}/anime-log/`, true) }
  finally { await pwa.close() }
  assert.deepEqual(errors, [])
} finally { await browser.close() }
