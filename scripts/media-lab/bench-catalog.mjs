// 隔离的桌面生产包实测。仅使用程序生成的合成数据，不打开、上传任何本机目录。
import { createRequire } from 'node:module'
import { preview } from 'vite'
import assert from 'node:assert/strict'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const count = Number(process.argv[2] ?? 50000)
assert(Number.isInteger(count) && count >= 1000 && count <= 500000, '指定 1000–500000 条')
const server = await preview({preview:{host:'127.0.0.1',port:0,open:false}})
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
let browser
try {
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined})
  const page = await browser.newPage({serviceWorkers:'block'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*', route => {
    const u = new URL(route.request().url())
    if (u.origin!==origin || u.pathname==='/api/media/search') { errors.push('不应向外发起请求'); return route.abort() }
    if (u.pathname.startsWith('/api/')) return route.fulfill({json:{ok:true,items:[]}})
    return route.continue()
  })
  await page.goto(origin)
  const click = name=>page.getByRole('button',{name,exact:true}).click()
  await click('设置'); await page.getByRole('tab',{name:'数据',exact:true}).click()
  await page.getByLabel('试用影视书架',{exact:true}).check()
  await page.getByText(/本机离线目录 ·/).click()
  const input = page.getByLabel('导入本机离线目录')
  const add = async (n,ok) => input.evaluate(async (element, {n,ok})=>{
    const lines=['番账离线目录 v1\n']
    for(let i=1;i<=n;i++) lines.push(JSON.stringify({kind:'novel',sourceId:String(i),title:'合成书目'+i,originalTitle:'Generated title '+i,year:'2025',author:'作者',region:'',aliases:['别名检索'+i]})+'\n')
    lines.push('总计 '+(ok?n:n+1)+'\n')
    const transfer = new DataTransfer()
    const file = new File(lines,'synthetic.ndjson'); transfer.items.add(file); element.files=transfer.files
    const start=performance.now()
    element.dispatchEvent(new Event('change',{bubbles:true}))
    while(performance.now()-start < 180000){
      await new Promise(requestAnimationFrame)
      const status = element.closest('details').querySelector('[role="status"]').textContent
      if(!element.disabled && status && !status.includes('索引')) return {n,bytes:file.size,ms:Math.ceil(performance.now()-start),status}
    }
    throw Error('导入超时')
  },{n,ok})
  const load=await add(count,true);assert.match(load.status,/目录已更新/)
  const invalid=await add(1200,false);assert.match(invalid.status,/目录格式不符/)
  await page.getByText(`本机离线目录 · ${count} 条`,{exact:true}).waitFor()
  await click('关闭设置')
  await page.getByRole('navigation', {name:'主导航'}).getByRole('button', {name:'发现',exact:true}).click()
  await page.getByRole('group', {name:'作品分类'}).getByRole('button', {name:'小说',exact:true}).click()
  await click('小说分类查找')
  const times=[]
  for (let i=0;i<10;i++) {
    const index=count-i*29
    const start=performance.now()
    await page.getByLabel('作品标题',{exact:true}).fill('别名检索'+index)
    await page.locator(`[data-media-ref="bgm:subject:${index}"][data-offline="true"]`).waitFor()
    times.push(Math.ceil(performance.now()-start))
  }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({synthetic:true,load,invalid,visibleAliasMsWithDebounce:times,errors},null,2))
} finally { await browser?.close(); await server.close() }
