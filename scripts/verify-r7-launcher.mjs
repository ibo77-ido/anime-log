/** Windows：读取根 dist，用临时资料测试 R7 真实窗口、单实例和端口冲突。不运行旧包或公网模式。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { desktopOptions } from './launch-menu.mjs'

assert.equal(process.platform, 'win32')
const { _electron } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const root = resolve(import.meta.dirname, '..')
const out = join(root, 'logs/r7')
await mkdir(out, { recursive: true })
const temp = await mkdtemp(join(out, 'launcher-'))
console.log(temp)
const env = { ...process.env, LOCALAPPDATA: temp, APPDATA: temp, USERPROFILE: temp, TEMP: temp, TMP: temp }
const r8 = process.argv.includes('--r8')
const port = r8 ? 15382 : 15380
const options = desktopOptions(env, r8 ? 'R8' : 'R7')
options.args.unshift('--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
const address = 'http://127.0.0.1:' + port + '/'
const profile = join(temp, r8 ? 'Fanzhang-R8-Dev' : 'Fanzhang-R7')
const entry = await readFile(join(root, 'dist/index.html'), 'utf8')
let connections = 0
async function reserve() {
  const probe = createServer(socket => { connections++; socket.destroy() })
  await new Promise((ok, fail) => probe.on('error', fail).listen(port, '127.0.0.1', ok))
  return () => new Promise(ok => probe.close(ok))
}
async function launch(test) {
  const app = await _electron.launch({ ...options, timeout: 20000 })
  try {
    const p = await app.firstWindow({ timeout: 12000 })
    p.setDefaultTimeout(12000)
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    await test(app, p)
  } finally { await app.close() }
}
const release = await reserve()
try {
  await launch(async (_, p) => {
    await p.getByText(/已被其他程序占用/).waitFor()
    await p.screenshot({ path: join(temp, 'busy.png') })
    assert.equal(connections, 0, '错误页面不应连接端口占用者')
    console.log('通过：冲突时显示错误，不请求占用者、不结束已有服务')
  })
} finally { await release() }
let previous
for (const round of [1, 2]) {
  await launch(async (app, p) => {
    await p.waitForURL(address, { timeout: 25000 })
    await p.locator('.r7-nav').first().waitFor()
    const info = await app.evaluate(({ BrowserWindow }) => {
      const [w] = BrowserWindow.getAllWindows()
      return [w.getTitle(), w.isVisible()]
    })
    assert.deepEqual(info, [r8 ? '番账 R8' : '番账 R7', true])
    assert.equal(await (await fetch(address)).text(), entry)
    const instance = async () => (await (await fetch(address + 'api/health')).json()).desktopInstance
    const current = await instance()
    assert(current && current !== previous)
    previous = current
    await p.getByRole('navigation', { name: '入口' }).getByRole('button', { name: '设置', exact: true }).click()
    const settings = p.getByRole('dialog', { name: '设置', exact: true })
    await settings.getByRole('tab', { name: '数据', exact: true }).click()
    const toggle = settings.getByLabel('试用影视书架', { exact: true })
    assert.equal(await toggle.isChecked(), round === 2)
    if (round === 1) await toggle.check()
    await p.keyboard.press('Escape')
    await settings.waitFor({ state: 'hidden' })
    if (round === 1) {
      await app.evaluate(({ app, BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].hide()
        app.once('second-instance', () => { globalThis.activatedAgain = true })
      })
      const result = spawnSync(env.ComSpec, ['/d', '/c', r8 ? 'start-r8.cmd' : 'anime-log-tunnel.cmd'], {
        cwd: import.meta.dirname, env, input: '1', encoding: 'utf8', windowsHide: true, timeout: 12000,
      })
      assert.equal(result.status, 0, result.stdout + result.stderr)
      for (let i = 0; i < 40 && !await app.evaluate(() => globalThis.activatedAgain); i++) await wait(200)
      assert(await app.evaluate(() => globalThis.activatedAgain))
      assert(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()))
      assert.equal(await instance(), current)
      assert.equal(app.windows().length, 1)
      console.log('通过：' + (r8 ? 'start-r8.cmd' : '菜单按 1') + ' 再次唤醒同一实例，服务与窗口均未重复创建')
    }
    await p.screenshot({ path: join(temp, `window-${round}.png`) })
    console.log(`通过：启动 ${round} · 根 dist 一致 · 试用开关${round === 1 ? '初始关闭后手动打开' : '保留'}`)
  })
  const free = await reserve()
  await free()
}
console.log('通过：两次退出后本机端口均已释放')
