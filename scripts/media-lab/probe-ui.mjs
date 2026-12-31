// 用成品 UI 跑固定公开开发词，或只读事先拆出的匿名盲测任务。没有 --live 绝不联网。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { cases, probes, kinds } from './cases.mjs'
import { taskDigest } from './blind.mjs'
import { withMediaServer } from './service.mjs'

const labels = { tvmaze:'TVmaze', openlibrary:'Open Library', bgm:'Bangumi', wikidata:'维基数据', wikipedia:'中文维基百科', iqiyi:'爱奇艺聚合' }
const click = (loc,name) => loc.getByRole('button',{ name,exact:true }).click()
const valid = state => ['ok','empty'].includes(state)

// 探针与离线复核共用：逐源累计连续故障。混排有结果不代表每个来源都正常。
export function probeOutcome({ states, results }, streaks) {
  const failures = []
  for (const [source, state] of Object.entries(states)) {
    if (!valid(state)) failures.push({ source, state })
    streaks.set(source, valid(state) ? 0 : (streaks.get(source) || 0) + 1)
  }
  const stopped = failures.some(({ state }) => state === 'blocked' || state === 'invalid') ||
    [...streaks.values()].some(n => n >= 2)
  return { state: results.length ? 'ok' : failures[0]?.state || 'empty', failures, stopped }
}

// 整个函数由 Playwright 发送到页面执行。按最终卡片取来源，不能从合并后的 QID 或来源开关反推。
export async function captureSearch(panel) {
  const finder = panel.querySelector('.ms-find')
  const view = panel.ownerDocument.defaultView
  const start = view.performance.now()
  finder.querySelector('button[type=submit]').click()
  let firstCandidateMs = null
  while (view.performance.now() - start < 8000) {
    await new Promise(resolve => view.requestAnimationFrame(resolve))
    const cards = Array.from(finder.querySelectorAll('[data-media-ref]'))
    const sources = Array.from(finder.querySelectorAll('[data-source]'))
    const states = Object.fromEntries(sources.map(e => [e.dataset.source, e.dataset.state]))
    const ms = Math.ceil(view.performance.now() - start)
    if (cards.length && firstCandidateMs === null) firstCandidateMs = ms
    const all = Object.values(states)
    if (!all.length || all.includes('pending')) continue
    // R2 的 data-state 仅表示标题检索和本地过滤结果；署名补查故障另见同一状态行。
    // 无法证明完整核对时中止，不能把限流等失败算作有效空响应或推断其 HTTP 状态。
    if (sources.some(e => e.dataset.source === 'wikidata' && /暂无法核对作者|部分署名未核对/.test(e.textContent))) {
      throw Error('维基数据署名核对不完整，停止采集；保留此前记录，不可计分或回填')
    }
    const results = cards.map(card => card.dataset.mediaRef)
    // 未标明实际来源或来自本地目录的卡片保留原位并标记无证据，不能删掉后让下一位递补。
    const resultSources = Object.fromEntries(cards.map(card => [card.dataset.mediaRef,
      card.dataset.offline === 'false' ? card.dataset.mediaSource || null : null]))
    return { states, ms, firstCandidateMs, results, resultSources,
      reviewOnly: Array.from(finder.querySelectorAll('[data-review-ref]'), e => e.dataset.reviewRef) }
  }
  throw Error('未取得完整的可见搜索状态')
}

function checkTasks(tasks) {
  assert(/^[a-f0-9]{64}$/.test(tasks.digest) && Array.isArray(tasks.jobs) && tasks.jobs.length === 100, '需使用 blind.mjs 生成的 100 条匿名任务')
  const ids = new Set()
  for (const job of tasks.jobs) {
    const { id, kind, query } = job
    assert.deepEqual(Object.keys(job).sort(), ['id','kind','query'], '执行端不得接收目标或答案')
    assert(typeof id === 'string' && id.trim() && !ids.has(id) && kinds.includes(kind) && kind === tasks.jobs[0].kind, '编号或分类错误')
    assert(typeof query === 'string' && query.length <= 100 && query.trim() && !/[:：]\/\/|[\x00-\x1f]/.test(query), '不允许网址或无效词')
    ids.add(id)
  }
  return tasks
}
// 与模拟自检共用实际入口与勾选路径。此处不替换来源响应，也不读写采集答案。
export async function openProbePanel(page) {
  await click(page.getByRole('navigation', { name: '主导航' }), '发现')
  await click(page.getByRole('group', { name: '作品分类' }), '小说')
  await click(page, '小说分类查找')
  return page.locator('.ms-dialog')
}
export async function selectProbeSources(shelf, kind, selected, mirror) {
  await click(shelf, kind)
  const enabled = []
  for (const [source, label] of Object.entries(labels)) {
    const box = shelf.getByLabel(label, { exact: true })
    if (!await box.count()) continue
    await box.setChecked(selected.includes(source))
    if (selected.includes(source)) enabled.push(source)
  }
  if (enabled.includes('bgm')) await shelf.getByLabel('改用 Bangumi 镜像', { exact: true }).setChecked(mirror)
  return enabled
}
async function exercise(origin,mobile,selected,tasks,report) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined})
  try {
    const page = await browser.newPage({serviceWorkers:'block',locale:'zh-CN', viewport:{width:mobile?360:1280,height:800},isMobile:mobile,hasTouch:mobile})
    page.setDefaultTimeout(9000)
    const base = new URL(origin).origin
    // 只放行成品文件及实际检索。不带已有用户数据，不访问其他服务，也不模拟任何资料源响应。
    await page.route('**/*',route=>{
      const u = new URL(route.request().url())
      if (u.origin === base && (!u.pathname.startsWith('/api/') || (!mobile && u.pathname === '/api/media/search'))) return route.continue()
      if (selected.includes('tvmaze') && u.origin === 'https://api.tvmaze.com' && /^\/(?:search\/shows|shows\/[1-9]\d*\/akas)$/.test(u.pathname)) return route.continue()
      if (selected.includes('openlibrary') && u.origin === 'https://openlibrary.org' && u.pathname === '/search.json') return route.continue()
      if (mobile && ((selected.includes('bgm') && u.origin === (report.bgmMirror ? 'https://bgmapi.anibt.net' : 'https://api.bgm.tv') && u.pathname === '/v0/search/subjects') ||
        (selected.includes('wikipedia') && u.origin === 'https://zh.wikipedia.org' && u.pathname === '/w/api.php') ||
        (selected.includes('wikidata') && u.origin === 'https://www.wikidata.org' && u.pathname === '/w/api.php'))) return route.continue()
      return route.abort('blockedbyclient')
    })
    await page.goto(origin)
    await click(page,'设置')
    await page.getByRole('tab',{name:'数据',exact:true}).click()
    await page.getByLabel('试用影视书架',{exact:true}).check()
    await click(page,'关闭设置')
    const shelf = await openProbePanel(page)
    const streaks = new Map()
    for (const {kind,id,query} of tasks.jobs) {
      const enabled = await selectProbeSources(shelf, kind, selected, report.bgmMirror)
      if (!enabled.length) continue
      if(report.platforms && !mobile && kind !== '漫画') await shelf.getByLabel('同时核对哔哩哔哩作品页',{exact:true}).check()
      if(report.rows.length) await delay(1600)
      await shelf.getByLabel('作品标题',{exact:true}).fill(query)
      const result = await shelf.evaluate(captureSearch)
      assert.deepEqual(Object.keys(result.states).sort(),enabled.sort())
      const { state, stopped } = probeOutcome(result, streaks)
      if (report.platforms) {
        // 只检查程序渲染出的原始入口，不点击外链，不认定落地有效，也不作为独立盲测。
        result.destinations = []
        for (const ref of result.results.slice(0,5)) {
          const card = shelf.locator(`[data-media-ref="${ref}"]`)
          await click(card,kind === '漫画' ? '去哪读' : '去哪看')
          const panel = page.locator('.ml-dialog')
          const urls = await panel.locator('a').evaluateAll(nodes=>nodes.filter(n=>!n.textContent.startsWith('搜索')).map(n=>n.href))
          await click(panel,'关闭平台选择')
          result.destinations.push({ref,urls})
        }
        console.log(query,result.destinations)
      }
      report.rows.push({id,kind,state,...result})
      console.log(id,kind,result.states,result.firstCandidateMs,'ms',result.results.slice(0,5),'待核对',result.reviewOnly)
      if(stopped) {
        report.stopped=true; break
      }
    }
  } finally { await browser.close() }
}
if (import.meta.main) await main()
async function main() {
  const { values } = parseArgs({ options: { live: {type:'boolean'}, client:{type:'string'}, sources:{type:'string'}, mirror:{type:'boolean'}, platforms:{type:'boolean'}, tasks:{type:'string'} } })
  if(!values.live) return console.log('未联网。仅在获准低频访问时使用 --live --client desktop|pwa --sources bgm,wikidata [--tasks 独立任务.json]。pwa 是 Windows 浏览器，不是真机。')
  assert(['desktop','pwa'].includes(values.client),'必须指定 --client desktop 或 pwa')
  const selected=values.sources?.split(',') || []
  assert(selected.length && selected.every(s=>Object.hasOwn(labels,s)) && new Set(selected).size===selected.length,'请明确指定来源 --sources bgm,wikidata')
  assert(values.client!=='pwa'||!selected.includes('iqiyi'),'静态包不支持爱奇艺聚合')
  assert(!values.mirror || selected.includes('bgm'),'切换镜像需要选择 bgm')
  assert(!values.tasks || !selected.includes('openlibrary'),'Open Library 仅限低频交互检索，不接受批量盲测任务')
  if(values.platforms) assert(!values.tasks && selected.join() === 'wikidata','作品页开发探针仅限单选 wikidata，不用于盲测')
  const tasks=values.platforms ? {digest:'platform-development-only',jobs:cases.filter(row=>[4,11,32,33,43,44].includes(row.id))} : values.tasks ? checkTasks(JSON.parse((await readFile(values.tasks,'utf8')).replace(/^\uFEFF/,''))) :
    {digest:'development-only',jobs:probes.filter(p=>!p.alias && selected.some(s=>s==='openlibrary'?['漫画','小说'].includes(p.kind):s==='tvmaze'?['电视剧','综艺','纪录片'].includes(p.kind):s!=='iqiyi'||!['漫画','小说'].includes(p.kind)))}
  const started=new Date().toISOString()
  const report={started,platform:process.platform,client:values.client,selected,platforms:!!values.platforms,bgmMirror:!!values.mirror,digest:tasks.digest,jobsDigest:taskDigest(tasks.jobs),rows:[],stopped:false}
  const out=join('logs','media-lab',`ui-${values.client}-${started.replace(/[:.]/g,'-')}.json`)
  await mkdir('logs/media-lab',{recursive:true})
  try {
    if(values.client==='desktop') await withMediaServer(async (origin,cwd)=>{
      await cp('dist',join(cwd,'dist'),{recursive:true})
      await exercise(origin,false,selected,tasks,report)
    })
    else {
      const { preview } = await import('vite')
      const pwa=await preview({configFile:false,envFile:false,base:'/anime-log/',mode:'mobile-pwa',build:{outDir:'logs/media-lab/pwa'},preview:{host:'127.0.0.1',port:0,open:false}})
      try {await exercise(`http://127.0.0.1:${pwa.httpServer.address().port}/anime-log/`,true,selected,tasks,report)}
      finally {await pwa.close()}
    }
  } finally {
    await writeFile(out,JSON.stringify(report,null,2),{flag:'wx'});console.log('单机结果：',out)
  }
  if(report.stopped||report.rows.length!==tasks.jobs.length||report.rows.some(row=>Object.values(row.states).some(s=>!valid(s)))) process.exitCode=1
}
