import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { chooseMode, desktopOptions } from './launch-menu.mjs'
import { readStatus } from './tunnel-run.mjs'

function menu(sequence) {
  const keys = [...sequence]
  let guides = 0
  const mode = chooseMode(allowed => {
    const key = keys.shift()
    assert.ok(key && allowed.includes(key))
    return key
  }, () => guides++)
  assert.equal(keys.length, 0)
  return { mode, guides }
}

test('查看说明后可以选试用；网页本机、局域网与退出各自独立', () => {
  assert.deepEqual(menu('51'), { mode: '--trial', guides: 1 })
  assert.equal(menu('2').mode, '--local')
  assert.equal(menu('3').mode, '--lan')
  assert.equal(menu('0').mode, null)
  assert.equal(menu('6').mode, '--legacy')
})

test('公网须二次确认，取消只回菜单，不偷偷启用其他模式', () => {
  assert.equal(menu('4N0').mode, null)
  assert.equal(menu('4N2').mode, '--local')
  assert.equal(menu('4Y').mode, '--tunnel')
})

test('只从本机读取已就绪的隧道根地址；不展示断线、旧地址或含参数的地址', async () => {
  const url = 'https://preview.example.org'
  const status = { ok: true, ready: true, wanted: true, url }
  const check = data => readStatus(async (target, options) => {
    assert.equal(target, 'http://127.0.0.1:5273/api/peer/tunnel')
    assert.equal(options.redirect, 'error')
    return Response.json({ ...status, ...data })
  })
  assert.equal(await check({}), url)
  for (const override of [{ ready: false }, { wanted: false }, { url: 'http://preview.example.org' }, { url: url + '/?x=1' }]) {
    assert.equal(await check(override), '')
  }
  assert.equal(await readStatus(async () => { throw Error('offline') }), null)
})

test('R7 使用专用资料与本机端口，不继承旧版、云模型或公网配置', () => {
  assert.throws(() => desktopOptions({}), /资料目录/)
  assert.throws(() => desktopOptions({ LOCALAPPDATA: '.' }), /资料目录/)
  const base = path.resolve('模拟 Windows 资料')
  const { args, env, executablePath } = desktopOptions({ LOCALAPPDATA: base,
    ANIME_LOG_AI_CLOUD_KEY: 'dummy', WEREAD_API_KEY: 'dummy', ANIME_LOG_PUBLIC_SYNC: '1',
    ANIME_LOG_DESKTOP_TEST_PROFILE: 'old', ANIME_LOG_DESKTOP_PORT: '15378', ELECTRON_RUN_AS_NODE: '1' })
  assert.equal(env.ANIME_LOG_DESKTOP_TEST_PROFILE, path.join(base, 'Fanzhang-R7'))
  assert.equal(env.ANIME_LOG_DESKTOP_PORT, '15380')
  assert.equal(env.ANIME_LOG_PUBLIC_SYNC, '0')
  assert.equal(env.ANIME_LOG_WEREAD, '0')
  assert.equal(env.ANIME_LOG_AI_CLOUD_KEY, undefined)
  assert.equal(env.WEREAD_API_KEY, undefined)
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined)
  assert(args.includes('--user-data-dir=' + env.ANIME_LOG_DESKTOP_TEST_PROFILE))
  assert(args.includes('--r7-local'))
  assert.equal(path.basename(executablePath), 'electron.exe')
})

test('R8 独立窗口与旧试用版不同源，固定回环端口且不带入模型和公网配置', () => {
  const env = { LOCALAPPDATA: path.resolve('模拟 R8 资料'), ANIME_LOG_ENABLE_DUMP: '1', ANIME_LOG_AI_URL: 'local',
    ANIME_LOG_PUBLIC_SYNC: '1', ANIME_LOG_DESKTOP_PORT: '5273', NODE_OPTIONS: '--inspect', WEREAD_API_KEY: 'demo' }
  const launch = desktopOptions(env, 'R8')
  const profile = path.join(env.LOCALAPPDATA, 'Fanzhang-R8-Dev')
  assert.equal(launch.env.ANIME_LOG_DESKTOP_TEST_PROFILE, profile)
  assert.equal(launch.env.ANIME_LOG_DESKTOP_PORT, '15382')
  assert.equal(launch.env.ANIME_LOG_PUBLIC_SYNC, '0')
  assert.equal(launch.env.ANIME_LOG_AI_ENABLE_MODEL_WRITES, '0')
  for (const name of ['NODE_OPTIONS', 'ANIME_LOG_ENABLE_DUMP', 'ANIME_LOG_AI_URL', 'WEREAD_API_KEY']) assert.equal(launch.env[name], undefined)
  assert(launch.args.includes('--user-data-dir=' + profile))
  assert(launch.args.includes('--r8-local'))
  assert.notEqual(desktopOptions(env).env.ANIME_LOG_DESKTOP_TEST_PROFILE, profile)
  assert.throws(() => desktopOptions(env, 'unknown'), /版本/)
})
