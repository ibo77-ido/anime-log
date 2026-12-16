import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCloudSettingsStore, createWindowsProtector } from './assistant-cloud-settings.mjs'
import { createAssistant, isLocalAssistantRequest, parseCloudAssistantConfig } from './assistant.mjs'

const base = 'https://one.example/v1'
const model = 'model-a'
const input = { base, model, apiKey: `test-${randomUUID()}` }
const environment = parseCloudAssistantConfig({ base: 'https://env.example/v1', model: 'environment-model', apiKey: 'environment-fixture' })
const windows = process.platform === 'win32'

async function fixture(t, options) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'anime-log-cloud-test-'))
  const file = path.join(dir, 'settings.dpapi')
  t.after(async () => { await unlink(file).catch(() => {}); await rmdir(dir) })
  return { store: createCloudSettingsStore({ file, environment, ...options }), file, dir }
}

test('Windows DPAPI 加密保存、重新打开、同地址换模型、删除及环境后备', { skip: !windows }, async t => {
  const { store, file, dir } = await fixture(t)
  assert.deepEqual(await store.read(), { source: 'environment', base: environment.base, model: environment.model, canSave: true })
  const result = await store.save(input)
  assert.deepEqual(result, { source: 'saved', base, model, canSave: true })
  const sealed = await readFile(file, 'utf8')
  assert.match(sealed, /^anime-log-cloud-dpapi-v1:[A-Za-z0-9+/]+=*$/)
  const payload = Buffer.from(sealed.split(':')[1], 'base64').toString('utf8')
  for (const secret of [input.apiKey, model, base]) assert.ok(!sealed.includes(secret) && !payload.includes(secret))
  assert.deepEqual(await readdir(dir), ['settings.dpapi'])
  const fresh = createCloudSettingsStore({ file, environment: null })
  assert.deepEqual(await fresh.read(), result)
  assert.equal(fresh.getConfig().apiKey, input.apiKey)
  await assert.rejects(fresh.save({ base: 'https://two.example/v1', model }), { status: 400 })
  assert.equal(await readFile(file, 'utf8'), sealed)
  assert.equal((await fresh.save({ base: `${base}/`, model: 'model-b' })).model, 'model-b')
  assert.equal(fresh.getConfig().apiKey, input.apiKey)
  assert.equal((await store.read()).model, 'model-b')
  assert.equal((await store.remove()).source, 'environment')
  assert.equal((await fresh.read()).source, 'none')
  assert.equal(fresh.getConfig(), null)
})

test('不可读配置不回退到其他端点；没有系统加密能力时拒绝保存', async t => {
  const { store, file } = await fixture(t, { protector: null })
  assert.equal((await store.read()).canSave, false)
  await assert.rejects(store.save(input), { status: 501 })
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  await writeFile(file, 'corrupted')
  assert.equal((await store.read()).source, 'unavailable')
  assert.equal(store.getConfig(), null)
  assert.equal((await store.remove()).source, 'environment')
})

test('系统加密失败时不落明文，且保留已有文件', async t => {
  const { store, file, dir } = await fixture(t, { protector: async () => { throw new Error(input.apiKey) } })
  await writeFile(file, 'previous-unreadable')
  await assert.rejects(store.save(input), e => e.status === 500 && !e.message.includes(input.apiKey))
  assert.equal(await readFile(file, 'utf8'), 'previous-unreadable')
  assert.deepEqual(await readdir(dir), ['settings.dpapi'])
})

test('拒绝非法地址和鉴权字段，只允许本机或确认是本机的开发代理', () => {
  for (const base of ['http://one.example', 'https:one.example', 'https://u:p@one.example/v1', 'https://one.example/v1#',
    'https://one.example/v1?key=secret', 'https://one.example/v1/chat/completions/']) assert.equal(parseCloudAssistantConfig({ ...input, base }), null)
  assert.equal(parseCloudAssistantConfig({ ...input, apiKey: 'bad\r\nvalue' }), null)
  const req = (host, address, forwarded) => ({ headers: { host, 'x-forwarded-for': forwarded }, socket: { remoteAddress: address } })
  assert.ok(isLocalAssistantRequest(req('127.0.0.1:5273', '127.0.0.1')))
  assert.ok(isLocalAssistantRequest(req('localhost:5280', '127.0.0.1', '::1')))
  assert.ok(!isLocalAssistantRequest(req('127.0.0.1:5280', '127.0.0.1', '127.0.0.1, 192.168.1.9')))
  assert.ok(!isLocalAssistantRequest(req('127.0.0.1:5273', '192.168.1.9')))
  assert.ok(!isLocalAssistantRequest(req('192.168.1.8:5273', '127.0.0.1')))
})

test('当前云端提供方随配置更改，新配置不需重启也不隐式替换本机模型', async () => {
  const make = model => ({ model, generate: async () => '{"kind":"answer","args":{"message":"连接成功","sources":null}}' })
  let cloud = null
  const assistant = createAssistant(make('local'), { getCloudProvider: () => cloud })
  const request = { text: '你好', final: true, history: [], observations: [] }
  const signal = new AbortController().signal
  await assert.rejects(assistant.step({ ...request, engine: 'cloud' }, signal), { status: 503 })
  cloud = make('first')
  assert.equal((await assistant.step({ ...request, engine: 'cloud' }, signal)).model, 'first')
  cloud = make('second')
  assert.equal(assistant.status().cloudModel, 'second')
  assert.equal((await assistant.step({ ...request, engine: 'cloud' }, signal)).model, 'second')
  assert.equal((await assistant.step(request, signal)).model, 'local')
})
