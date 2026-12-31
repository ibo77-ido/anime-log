// 从安装包提取实际成品，在临时资料目录重启。可指定 --upgrade-from 追加 RC.1 写入及升级核对。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

if (process.platform !== 'win32' || !process.argv[2]) throw Error('请在 Windows 上指定打包好的番账.exe 文件路径')
const { _electron } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const executablePath = await realpath(process.argv[2])
assert(process.argv.length === 3 || (process.argv.length === 5 && process.argv[3] === '--upgrade-from'))
const previous = process.argv[4] && await realpath(process.argv[4])
if (previous) assert.notEqual(previous, executablePath)
const click = (locator, name) => locator.getByRole('button', { name, exact: true }).click()
const field = (locator, name) => locator.getByLabel(name, { exact: true })
const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
const output = resolve('output/playwright', previous ? 'windows-r8-upgrade' : 'windows-r8')
const category = (page, name) => click(page.getByRole('group', { name: '作品分类' }), name)
await mkdir(output, { recursive: true })
const server = createServer()
await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
const { port } = server.address()
await new Promise(resolve => server.close(resolve))
assert(port > 9999 && port !== 5273)
const root = await realpath(tmpdir())
const profile = await mkdtemp(join(root, 'anime-media-win-'))
const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot, PATH: join(process.env.SystemRoot, 'System32'),
  USERPROFILE: profile, HOME: profile, APPDATA: profile, LOCALAPPDATA: profile, TEMP: profile, TMP: profile,
  ANIME_LOG_DESKTOP_PORT: String(port), ANIME_LOG_DESKTOP_TEST_PROFILE: profile,
  ANIME_LOG_PUBLIC_SYNC: '0', ANIME_LOG_PUBLIC_TRIAL: '0', ANIME_LOG_WEREAD: '0', WEREAD_API_KEY: '',
  ANIME_LOG_AI_CLOUD_URL: '', ANIME_LOG_AI_CLOUD_KEY: '', ANIME_LOG_AI_CLOUD_MODEL: '' }
const origin = `http://127.0.0.1:${port}`
async function launch(check, exe = executablePath) {
  const app = await _electron.launch({ executablePath: exe, env, cwd: profile, timeout: 30000,
    args: [`--user-data-dir=${profile}`, '--disable-background-networking', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.waitForURL(`${origin}/`, { timeout: 65000 })
    page.setDefaultTimeout(8000)
    const info = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, dir: app.getPath('userData'), version: app.getVersion() }))
    assert(info.packaged && await realpath(info.dir) === profile)
    assert.equal(info.version, exe === previous ? '0.4.0-rc.1' : version)
    if (exe === executablePath && version.includes('-')) {
      const win = await app.browserWindow(page)
      assert.equal(await win.evaluate(w => w.getTitle()), '番账 RC · ' + version)
    }
    const tunnel = await (await fetch(origin + '/api/peer/tunnel')).json()
    assert.equal(tunnel.wanted, false)
    assert.equal(tunnel.ready, false)
    if (version.includes('-')) assert.equal(await app.evaluate(({ app }) => app.name), '番账 RC')
    assert((await (await fetch(`${origin}/api/health`)).json()).desktopInstance)
    console.log(`Windows 成品 ${info.version}：隔离目录、本机服务、Electron 窗口已确认`)
    await check(page, page.locator('.ms-dialog'), app)
    assert.deepEqual(errors, [])
  } finally { await app.close() }
}
// 只读原生 IndexedDB，避免用应用导出逻辑同时生成和验证预期值。
async function snapshot(page) {
  return page.evaluate(async () => {
    const result = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const req = indexedDB.open('anime-log')
    req.onupgradeneeded = () => req.transaction.abort()
    const db = await result(req)
    try {
      const tables = ['works', 'seasons', 'logs', 'mediaShelf', 'recordEvents', 'personalPlans', 'recordStates', 'relations', 'graves']
      const tx = db.transaction(tables)
      return Object.fromEntries(await Promise.all(tables.map(async key => [key, await result(tx.objectStore(key).getAll())])))
    } finally { db.close() }
  })
}
let original, saved
try {
  if (previous) await launch(async (page, shelf) => {
    await click(page, '设置')
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    await settings.getByRole('tab', { name: '数据', exact: true }).click()
    await field(settings, '试用影视书架').check()
    await settings.locator('summary').filter({ hasText: '本机离线目录 ·' }).click()
    const book = { kind: 'novel', sourceId: '7123', title: '走过蓝山湖的信使', author: '示例', originalTitle: '', year: '2020', region: '', aliases: [] }
    await field(settings, '导入本机离线目录').setInputFiles({ name: 'archive.ndjson', mimeType: 'application/x-ndjson',
      buffer: Buffer.from(['番账离线目录 v1', JSON.stringify(book), '总计 1', ''].join('\n')) })
    await settings.getByText(/目录已更新/).waitFor()
    await click(settings, '关闭设置')
    await category(page, '小说')
    await click(page.locator('.cl-toolbar'), '手动添加')
    await field(shelf, '作品标题').fill('旧港手记')
    await click(shelf, '手动添加')
    await field(shelf, '作者 / 笔名').fill('测试作者')
    await field(shelf, '版本 / 季度').fill('初版')
    await field(shelf, '当前章数').fill('5')
    await click(shelf, '确认收藏')
    await shelf.getByRole('button', { name: '保存进度' }).waitFor()
    original = await snapshot(page)
    assert.equal(original.mediaShelf.length, 1)
    assert.equal(original.mediaShelf[0].position.number, 5)
    assert.equal(original.recordEvents.length, 1)
    console.log('通过：RC.1 从隔离空库导入旧目录并手录第 5 章')
  }, previous)
  await launch(async (page, shelf) => {
    if (original) {
      await category(page, '小说')
      await page.locator('.cl-card').filter({ hasText: '旧港手记' }).filter({ hasText: '第5章' }).waitFor()
      assert.deepEqual(await snapshot(page), original)
      const nav = page.getByRole('navigation', { name: '主导航' })
      await click(nav, '发现')
      await category(page, '小说')
      await field(page, '查找作品').fill('蓝山湖')
      await click(page, '在标题中查找')
      await page.locator('.dc-card[data-media-ref="bgm:subject:7123"]').filter({ hasText: '走过蓝山湖的信使' }).waitFor()
      assert.deepEqual(await snapshot(page), original)
      await page.screenshot({ path: join(output, 'old-catalog.png') })
      await click(nav, '作品库')
      console.log('通过：RC.2 打开相同来源、保留试用设置和九表原始字段，旧目录可用中段查找')
    }
    await click(page, '设置')
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    await settings.getByRole('tab', { name: '数据', exact: true }).click()
    await field(settings, '试用影视书架').check()
    await click(settings, '关闭设置')
    await category(page, '小说')
    await click(page.locator('.cl-toolbar'), '手动添加')
    await field(shelf, '作品名').waitFor()
    assert.equal(await shelf.locator('.ms-title .ms-spine').getAttribute('data-kind'), 'novel')
    await click(shelf, '返回书架')
    for (const name of ['电影','电视剧','综艺','纪录片','漫画','小说']) await click(shelf, name)
    await field(shelf, '作品标题').fill('雾港来信')
    await click(shelf, '手动添加')
    assert.equal(await field(shelf, '作品名').inputValue(), '雾港来信')
    await field(shelf, '作者 / 笔名').fill('测试作者')
    await field(shelf, '版本 / 季度').fill('单行本')
    await field(shelf, '当前章数').fill('2')
    await click(shelf, '确认收藏')
    await shelf.getByRole('button', { name: '保存进度' }).waitFor()
    await field(shelf, '当前章数').fill('6')
    await click(shelf, '保存进度')
    await shelf.getByRole('button', { name: '撤销上次进度' }).waitFor()
    saved = await snapshot(page)
    assert.equal(saved.mediaShelf.length, original ? 2 : 1)
    assert.equal(saved.recordEvents.length, original ? 3 : 2)
    if (original) {
      const { mediaShelf, recordEvents, ...other } = original
      assert.deepEqual(saved.mediaShelf.find(row => row.id === mediaShelf[0].id), mediaShelf[0])
      assert.deepEqual(saved.recordEvents.find(row => row.id === recordEvents[0].id), recordEvents[0])
      for (const [key, value] of Object.entries(other)) assert.deepEqual(saved[key], value)
    }
    console.log('通过：六类切换、手动收藏和更新章节')
  })
  await launch(async (page, shelf, app) => {
    await category(page, '小说')
    assert.deepEqual(await snapshot(page), saved)
    console.log('通过：成品重启后九张表按主键逐字段一致')
    const resume = page.locator('.cl-resume [data-return=resume]')
    await resume.waitFor()
    assert.match(await resume.textContent(), /雾港来信.*测试作者.*第6章/)
    await resume.click()
    assert.equal(await field(shelf, '当前章数').inputValue(), '6')
    await page.screenshot({ path: join(output, 'media-windows-shelf.png') })
    await click(shelf, '去哪读')
    await page.locator('.ml-dialog').waitFor()
    await page.screenshot({ path: join(output, 'media-windows-launch.png') })
    await click(page.locator('.ml-dialog'), '关闭平台选择')
    assert.equal(await field(shelf, '当前章数').inputValue(), '6')
    assert.deepEqual(await snapshot(page), saved)
    console.log('通过：重启保留收藏、继续上次、回到第 6 章、打开与关闭去哪读不改进度')
    await click(shelf, '关闭影视书架')
    await category(page, '动画')
    await page.evaluate(() => localStorage.setItem('anime-log-assistant-model-v1', JSON.stringify({ mode: 'off' })))
    const entry = page.getByRole('navigation', { name: '入口' }).getByRole('button', { name: 'AI 助手', exact: true })
    await entry.press('Enter')
    const panel = page.getByRole('dialog', { name: '番账 AI 助手' })
    const input = field(panel, '发给番账 AI 助手')
    const draft = '这是一条保留选区的草稿。'.repeat(12)
    await input.fill(draft)
    await input.evaluate(el => el.setSelectionRange(2, 8))
    const startWidth = await page.evaluate(() => innerWidth)
    const win = await app.browserWindow(page)
    for (const factor of [2, 1]) {
      await win.evaluate((w, zoom) => w.webContents.setZoomFactor(zoom), factor)
      await page.waitForFunction(width => Math.abs(innerWidth - width) <= 1 &&
        document.querySelector('.assistant-dialog[open]')?.dataset.layout === (innerWidth <= 650 ? 'phone' : innerWidth < 940 ? 'drawer' : 'dock'), startWidth / factor)
      const width = await page.evaluate(() => innerWidth)
      assert.equal(await input.inputValue(), draft)
      assert.deepEqual(await input.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 2, 8])
      const ax = await panel.ariaSnapshot()
      assert.match(ax, /textbox "发给番账 AI 助手"/)
      assert.match(ax, /button "发送"/)
      assert(await panel.evaluate(el => [document.documentElement, el, ...el.querySelectorAll('.assistant-form,.assistant-content')]
        .every(n => n.scrollWidth <= n.clientWidth + 1)))
      for (const node of [input, panel.getByRole('button', { name: '发送', exact: true })]) {
        assert(await node.evaluate(el => {
          const b = el.getBoundingClientRect()
          return b.top >= 0 && b.bottom <= innerHeight + 1 && el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
        }))
      }
      if (factor === 2) {
        // Electron 在非 100% 时的 CSS 视口与原生像素不同，原生截帧避免只截取左上角。
        const png = await win.evaluate(async w => (await w.webContents.capturePage()).toPNG().toString('base64'))
        await writeFile(join(output, 'assistant-200.png'), Buffer.from(png, 'base64'))
      }
      console.log(`通过：成品缩放 ${factor * 100}% · ${width}px，输入焦点、选区、草稿、无障碍树和发送按钮`)
    }
    await input.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    assert(await entry.evaluate(el => el === document.activeElement))
  })
} finally {
  if (dirname(profile) === root && await realpath(profile) === profile) await rm(profile, { recursive: true, maxRetries: 5 })
}
