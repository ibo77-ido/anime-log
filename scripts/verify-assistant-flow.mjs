/** 隔离环境：选三季→今晚推荐→追问第二部→返回。另测千季冷加载与交互，不请求个人资料。 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { preview } from 'vite'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const output = 'output/playwright/assistant-r6'
const widths = [320,390,650,651,939,940,1280,1439,1440,1920]
const names = ['远山邮局','冬日和弦','夜行电台']
const button = (loc,name) => loc.getByRole('button',{name,exact:true})
const errors = [], requests = []
await mkdir(output,{recursive:true})
const server = await preview({build:{outDir:process.env.ASSISTANT_TEST_DIST || 'dist'},preview:{host:'127.0.0.1',port:0,strictPort:false}})
const url = server.resolvedUrls.local[0]
let browser
async function setup(theme, count) {
  const touch = theme === 'dark'
  const ctx = await browser.newContext({viewport:{width:touch?390:1280,height:800},locale:'zh-CN',colorScheme:theme,
    hasTouch:touch,isMobile:touch,serviceWorkers:'block',reducedMotion:touch?'reduce':'no-preference'})
  await ctx.route('**/*',route=>{
    const u = new URL(route.request().url())
    if (u.origin === new URL(url).origin && !u.pathname.startsWith('/api/')) return route.continue()
    requests.push(u.pathname)
    return route.fulfill({json:{ok:true,items:[],days:[]}})
  })
  const page = await ctx.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.locator('.onb-go').last().waitFor()
  await page.evaluate(async ({count,names})=>{
    localStorage.setItem('anime-log-assistant-model-v1',JSON.stringify({mode:'off',connection:{base:'http://127.0.0.1:8020/v1',model:'',profile:'standard',streaming:true}}))
    const db = await new Promise((resolve,reject)=>{
      const req = indexedDB.open('anime-log')
      req.onsuccess = ()=>resolve(req.result); req.onerror = ()=>reject(req.error)
    })
    const tx = db.transaction(['works','seasons'],'readwrite')
    for(let i=0;i<count;i++) {
      const workId = 'w'+i, title = names[i] ?? `星空散步${i}`, time = 1798100000000 - i*1000
      tx.objectStore('works').put({id:workId,title,origin:'cn',type:'tv',coverSeed:title,coverUrl:null,titleOriginal:null,aliases:[],pinned:false,deletedAt:null,createdAt:time,updatedAt:time,yearSeason:null})
      tx.objectStore('seasons').put({id:'s'+i,workId,label:'第 1 季',order:1,status:'watching',watchedEps:i===count-1?99:i===4?9:3,startedAt:time,lastWatchedAt:time,updatedAt:time,totalEps:i===count-1?100:12,airedEps:i===count-1?100:12})
    }
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)})
    db.close()
  },{count,names})
  return page
}
async function load(page) {
  await page.reload()
  await page.locator('.row').first().waitFor()
  return page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(Math.round(performance.now())))))
}
async function measure() {
  const page = await setup('light',1000)
  const samples = []
  for (let i=0;i<10;i++) {
    const ready = await load(page)
    const start = performance.now()
    await button(page,'AI 助手').click()
    const input = page.getByRole('textbox',{name:'发给番账 AI 助手'})
    await input.fill('全库按已看集数降序取前3名')
    const open = performance.now()
    // 另计页内耗时，区分 Playwright 自动等待的轮询间隔和页面实际显示时间。
    await input.evaluate(el=>{
      window.queryPaint = new Promise(resolve=>el.addEventListener('keydown',()=>{
        const at = performance.now()
        const frame = ()=>{
          const first = document.querySelector('.ins-copy strong')
          if (first?.getBoundingClientRect().height) resolve(Math.round(performance.now()-at))
          else if (performance.now()-at>6000) resolve(null)
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      },{once:true}))
    })
    await input.press('Enter')
    const first = page.locator('.ins-copy strong').first()
    await first.waitFor()
    assert.match(await first.innerText(),/星空散步999/)
    const automation = Math.round(performance.now()-open)
    const pageMs = await page.evaluate(()=>window.queryPaint)
    assert.notEqual(pageMs,null)
    samples.push([ready,Math.round(open-start),automation,pageMs])
    console.log('千季 / ms',samples.at(-1))
  }
  for (const p of [0.5,0.95]) console.log('P'+p*100,'重载到首行 / 打开到填好 / 自动化等待首条 / 页内按键到首条可布局帧', [0,1,2,3].map(i=>samples.map(s=>s[i]).sort((a,b)=>a-b)[Math.ceil(samples.length*p)-1]))
  await page.context().close()
}
// 用渲染后落在滚筒中心的实际字符校验进退位，不以 aria-label 代替视觉结果。
async function checkCounter(page,reduced) {
  const row = page.locator('[data-pick-row="s4"]')
  const check = async expected=>{
    await row.locator(`.odo-group[aria-label="${expected}"]`).waitFor()
    await page.waitForFunction(expected=>{
      const cells = document.querySelectorAll('[data-pick-row="s4"] .odo')
      const visible = [...cells].map(el=>{
        const {top,height} = el.getBoundingClientRect()
        const range = document.createRange(), walker = document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
        while(walker.nextNode()) {
          const node = walker.currentNode
          for(let i=0;i<node.length;i++) {
            if(!/\d/.test(node.data[i])) continue
            range.setStart(node,i); range.setEnd(node,i+1)
            const box = range.getBoundingClientRect()
            if (Math.abs(box.top+box.height/2-top-height/2)<height*0.15) return node.data[i]
          }
        }
        return '?'
      })
      return visible.join('')===expected
    },String(expected))
  }
  await check(9)
  const ms = await row.locator('.odo-strip').evaluate(n=>parseFloat(getComputedStyle(n).transitionDuration)*1000)
  assert.equal(ms<1,reduced)
  await row.locator('.bump').click(); await check(10)
  await button(row,'退一集').click(); await check(9)
}
async function run(theme) {
  const page = await setup(theme,12)
  const touch = theme === 'dark'
  const helper = page.getByRole('dialog',{name:'番账 AI 助手'})
  const input = helper.getByRole('textbox',{name:'发给番账 AI 助手'})
  const titles = helper.locator('.ins-copy strong')
  const pick = page.locator('.pickbar')
  const ask = button(pick,'问 AI')
  try {
    await load(page)
    await checkCounter(page,touch)
    await button(page,'选择').click()
    for(let i=0;i<3;i++) {
      const row = page.locator(`[data-pick-row="s${i}"]`)
      if (touch) await row.tap(); else await row.press('Enter')
      assert.equal(await row.getAttribute('aria-checked'),'true')
    }
    if (touch) await ask.tap(); else await ask.press('Enter')
    await input.waitFor()
    const submit = async text=>{
      await input.fill(text)
      if(touch) await button(helper,'发送').tap(); else await input.press('Enter')
      await helper.locator('.assistant-question').filter({hasText:text}).waitFor()
    }
    await submit('哪部适合今晚？')
    await titles.nth(1).waitFor()
    const ranked = await titles.allTextContents()
    assert.equal(ranked.length,2)
    assert.ok(ranked.every(title=>names.some(n=>title.includes(n))))
    assert.match(await helper.locator('.insights summary').last().innerText(),/已选/)
    // 截取未输入长草稿的正常状态；下面另用连续长词施压。
    await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))))
    await page.screenshot({path:`${output}/${theme}-picks.png`,animations:'disabled'})
    const draft = '只看第二部，先不要改动记录。'+ 'LongDraft'.repeat(36)
    await input.fill(draft)
    await input.evaluate(el=>el.setSelectionRange(1,4))
    await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',repeat:true})
    await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true})
    async function checkLayout(width,height,expected) {
      await page.setViewportSize({width,height})
      await page.waitForFunction(layout=>document.querySelector('.assistant-dialog[open]')?.dataset.layout===layout,expected)
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      assert.equal(await input.inputValue(),draft)
      assert.deepEqual(await input.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),[true,1,4],`输入选区 ${theme} ${width}`)
      assert.match(await helper.locator('.ai-scope > button').innerText(),/已选\s*·\s*3 季/)
      assert.deepEqual(await titles.allTextContents(),ranked)
      const issues = await helper.evaluate(el=>{
        const bad = []
        for (const n of [document.documentElement,el,...el.querySelectorAll('.assistant-content,.assistant-form,.assistant-composer,.ai-tabs,.insights,.ins-row')]) {
          if (n.scrollWidth>n.clientWidth+1) bad.push(`${n.className} 横向溢出 ${n.scrollWidth} > ${n.clientWidth}`)
        }
        for (const n of el.querySelectorAll('.assistant-send,#assistant-input,[aria-label="关闭 AI 助手"],.ai-scope > button')) {
          const b = n.getBoundingClientRect()
          if (b.top<0 || b.bottom>innerHeight+1 || !n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))) bad.push(n.outerHTML.slice(0,100))
        }
        return bad
      })
      assert.deepEqual(issues,[],`${theme} ${width}×${height} ${issues}`)
      if ([320,390,651,940,1440].includes(width)) await page.screenshot({path:`${output}/${theme}-${width}x${height}.png`,animations:'disabled'})
    }
    for (const width of widths) await checkLayout(width,width===320?568:800,width<=650?'phone':width<940?'drawer':'dock')
    // 外窗不变，模拟两侧栏占位。断点应按应用内宽而不是视口，助手也不能盖到栏上。
    await page.setViewportSize({width:1600,height:800})
    for (const [width,layout] of [[940,'dock'],[939,'drawer'],[650,'phone'],[651,'drawer'],[1280,'dock']]) {
      await page.evaluate(width=>{
        document.getElementById('root').style.cssText=`margin-left:40px;width:${width+24}px;padding:0 12px`
      },width)
      await page.waitForFunction(expected=>document.querySelector('.assistant-dialog[open]')?.dataset.layout===expected,layout)
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      const box=await helper.boundingBox()
      assert.equal(Math.round(box.x+box.width),52+width,`助手右边界应跟随可用区域 ${theme} ${width}`)
      assert.equal(Math.round(box.width),layout==='phone'?width:layout==='drawer'?560:Math.round(Math.max(380,width*.315)))
      assert.equal(await input.inputValue(),draft)
      assert.deepEqual(await input.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),[true,1,4])
      assert.deepEqual(await titles.allTextContents(),ranked)
    }
    await page.evaluate(()=>document.getElementById('root').style.cssText='')
    console.log(theme,'固定窗口下跟随实际可用区域，左右占位、断点、选区、草稿和结果通过')
    await checkLayout(390,360,'phone') // 仅模拟键盘占用高度；不替代移动设备输入法。
    await checkLayout(640,400,'phone') // 1280×800 在 200% 时的可用 CSS 尺寸。
    await checkLayout(touch?390:1280,800,touch?'phone':'dock')
    const scope = helper.locator('.ai-scope > button')
    await scope.press('Enter')
    await helper.getByRole('group',{name:'本次提问的范围'}).waitFor()
    await scope.press('Escape')
    assert.equal(await scope.getAttribute('aria-expanded'),'false')
    assert(await scope.evaluate(el=>document.activeElement===el))
    assert.equal(await input.inputValue(),draft)
    await submit('只看第二部')
    await page.waitForFunction(()=>document.querySelectorAll('.ins-copy strong').length===1)
    assert.deepEqual(await titles.allTextContents(),[ranked[1]])
    console.log(theme,'已选 3 季 →',ranked,'→',ranked[1])
    if(touch) await button(helper,'关闭 AI 助手').tap(); else await input.press('Escape')
    await ask.waitFor()
    assert.deepEqual((await page.locator('.row[aria-checked=true]').evaluateAll(nodes=>nodes.map(n=>n.dataset.pickRow))).sort(),['s0','s1','s2'])
    if(!touch) assert(await ask.evaluate(el=>document.activeElement===el),'未恢复提问按钮焦点')
    await button(pick,'退出').click()
    await page.setViewportSize({width:1440,height:860})
    await page.locator('[data-pick-row="s0"] .title').click()
    await page.locator('.split-detail .hero-info').waitFor()
    await button(page.getByRole('navigation',{name:'入口'}),'AI 助手').click()
    await input.fill(draft)
    for (const width of [1440,1439,1920]) {
      await page.setViewportSize({width,height:860})
      await page.waitForFunction(layout=>document.querySelector('.assistant-dialog[open]')?.dataset.layout===layout,width>=1440?'triple':'dock')
      assert.equal(await input.inputValue(),draft)
      assert.equal(await page.locator('.split-detail').isVisible(),width>=1440)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      if(width===1440) await page.screenshot({path:`${output}/${theme}-triple.png`,animations:'disabled'})
    }
    console.log(theme,'十档宽度、短视口、已选范围、长草稿、返回与三栏通过')
  } catch(e) {
    console.error('现场',await helper.innerText({timeout:800}).catch(()=>''))
    throw e
  } finally { await page.context().close() }
}
async function checkPicking(theme) {
  const page = await setup(theme,80)
  const helper = page.locator('.assistant-dialog[open]')
  const draft = helper.getByRole('textbox',{name:'发给番账 AI 助手'})
  const scope = helper.locator('.ai-scope > button')
  const picker = page.locator('.scope-pick')
  const local = page.getByLabel('仅搜索本机番库',{exact:true})
  const scroll = top => page.evaluate(value=>{
    const el = document.querySelector('.split-layout .library-scroll') ?? document.scrollingElement
    if (value != null) el.scrollTop = value
    return el.scrollTop
  },top)
  const settle = () => page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  const start = async () => {
    await scope.click()
    await button(helper,'回页面选取').click()
    await picker.waitFor()
    assert.equal(await picker.getByText('删除').count(),0)
    assert.equal(await page.locator('.pickbar-pills').count(),0)
    assert(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().bottom<=innerHeight && [...el.querySelectorAll('button')].every(b=>b.offsetHeight>=44)))
  }
  try {
    if(theme==='dark') await page.setViewportSize({width:320,height:568})
    await load(page)
    const motion = await page.evaluate(()=>[...document.querySelectorAll('.row')].map(row=>getComputedStyle(row).animationName).filter(n=>n==='rowIn').length)
    assert.equal(motion,theme==='dark'?0:8)
    await button(page,'选择').click()
    for(const n of [0,1,2,3]) await page.locator(`[data-pick-row="s${n}"]`).press('Enter')
    const ask = button(page.locator('.pickbar'),'问 AI')
    await scroll(540)
    await ask.click()
    await draft.fill('只看选中的季度')
    await draft.evaluate(e=>e.setSelectionRange(1,4))
    const before = await scroll()
    assert(before>0)
    await start()
    await local.fill('星空散步72')
    await page.locator('.scope-pick-count').filter({hasText:'已选 0 / 1 季'}).waitFor()
    assert(await button(picker,'完成选择').isDisabled())
    await button(picker,'全选').click()
    if (theme==='light') {
      const items = page.locator('.scope-review li')
      assert.equal(await items.count(),1)
      assert.match(await items.innerText(),/星空散步72/)
    }
    await page.screenshot({path:`${output}/${theme}-choose.png`,animations:'disabled'})
    await local.press('Escape')
    await draft.waitFor();await settle()
    assert.equal(await draft.inputValue(),'只看选中的季度')
    assert.deepEqual(await draft.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),[true,1,4])
    assert.match(await scope.innerText(),/已选\s*·\s*4 季/)
    assert.equal(await scroll(),before)
    await start()
    if(theme==='light') {
      await button(picker,'全选').click()
      assert.equal(await page.locator('.scope-review li').count(),12)
      await button(page,'继续查看 · 还有 68 季').click()
      assert.equal(await page.locator('.scope-review li').count(),24)
    }
    await button(page,'筛选和排序').click()
    await page.locator('.tabbar button').filter({hasText:'想看'}).click()
    await button(page,'关闭筛选').click()
    await page.locator('.scope-pick-count').filter({hasText:'已选 0 / 0 季'}).waitFor()
    await button(page,'取消选取').click()
    await draft.waitFor();await settle()
    assert.equal(await scroll(),before)
    assert.match(await scope.innerText(),/已选\s*·\s*4 季/)
    await start()
    await local.fill('星空散步72')
    await button(picker,'全选').click()
    await button(picker,'完成选择').click()
    await draft.waitFor();await settle()
    assert.equal(await draft.inputValue(),'只看选中的季度')
    assert.match(await scope.innerText(),/已选\s*·\s*1 季/)
    await draft.fill('按已看集数降序取前3名'); await draft.press('Enter')
    await helper.locator('.ins-copy strong').first().waitFor()
    assert.deepEqual(await helper.locator('.ins-copy strong').allTextContents().then(a=>a.map(x=>x.includes('星空散步72'))),[true])
    await draft.press('Escape');await ask.waitFor();await settle()
    assert(await ask.evaluate(el=>document.activeElement===el))
    assert.deepEqual((await page.locator('.row[aria-checked=true]').evaluateAll(nodes=>nodes.map(n=>n.dataset.pickRow))).sort(),['s0','s1','s2','s3'])
    assert.equal(await scroll(),before)
    await button(page.locator('.pickbar'),'退出').click()
    await button(page,'切换到封面墙').click()
    await page.locator('.tile').first().waitFor()
    await scroll(340); await button(page,'AI 助手').click()
    const wall = await scroll()
    assert(wall>0)
    await start()
    assert.equal(await page.evaluate(()=>localStorage.getItem('anime-log-view')),'wall')
    await button(picker,'取消').click();await helper.waitFor();await settle()
    assert.equal(await scroll(),wall)
    await button(helper,'关闭 AI 助手').click()
    await page.locator('.tile').first().waitFor()
    assert(await button(page,'AI 助手').evaluate(el=>el===document.activeElement))
    console.log(theme,'4 季→临时选取 / Esc、跨分类取消、提交单季、原勾选、焦点、列表和墙滚动恢复；入场行数',motion)
  } catch (e) {
    console.error(theme, await page.evaluate(()=>[document.activeElement.outerHTML.slice(0,180),document.querySelector('.scope-pick')?.innerText,document.querySelector('.assistant-dialog[open]')?.innerText.slice(-220)]))
    await page.screenshot({path:`${output}/${theme}-picker-failure.png`})
    throw e
  } finally { await page.context().close() }
}
try {
  browser = await chromium.launch({headless:true})
  if (process.argv.includes('--measure')) await measure()
  else for(const theme of ['light','dark']) {
    await checkPicking(theme)
    if (!process.argv.includes('--picking')) await run(theme)
  }
  assert.deepEqual(errors,[])
  assert.deepEqual(requests.filter(path=>path!=='/api/bgm/search'),[])
  console.log('已隔离的启动补封面检索',requests.length,'次；模型请求 0 次')
} finally { await browser?.close(); await server.close() }
