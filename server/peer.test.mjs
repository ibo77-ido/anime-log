import test from 'node:test'
import assert from 'node:assert/strict'
import { handlePeer } from './peer.mjs'

/** 造一个够 handlePeer 用的小请求/响应，不启 http 服务 */
function makeCtx(body, { ip = '127.0.0.1', host = '127.0.0.1:5273', method = 'POST', origin, ...network } = {}) {
  const req = { method, headers: { host, origin }, socket: { remoteAddress: ip } }
  const out = { status: 0, body: null }
  const res = {
    writeHead(status) { out.status = status },
    end(text) { out.body = JSON.parse(text) },
  }
  const send = (r, status, payload) => {
    r.writeHead(status)
    r.end(JSON.stringify(payload))
  }
  const readBody = async () => body
  return { req, res, out, io: { send, readBody, ...network } }
}

const call = async (path, body, opts) => {
  const { req, res, out, io } = makeCtx(body, opts)
  const url = new URL(path, 'http://127.0.0.1:5273')
  await handlePeer(req, res, url, io)
  return out
}

const create = async (name = '电脑', mode = 'library') => {
  const out = await call('/api/peer/room', { name, mode })
  assert.equal(out.status, 200)
  assert.match(out.body.code, /^\d{6}$/)
  return out.body
}

test('发起方拿到 6 位配对码和令牌', async () => {
  const room = await create()
  assert.equal(room.code.length, 6)
  assert.ok(room.token.length > 10)
  assert.ok(room.expiresAt > Date.now())
  assert.equal(room.joinUrl, '')
})

test('扫码保留 HTTPS 来源；本机仅在开放局域网时提供扫码地址', async () => {
  const https = await call('/api/peer/room', {}, { host: 'example.test', origin: 'https://example.test' })
  assert.equal(https.body.joinUrl, `https://example.test/#peer=${https.body.code}`)
  const local = await call('/api/peer/room', {}, { lanAddress: '192.168.1.2' })
  assert.equal(local.body.joinUrl, `http://192.168.1.2:5273/#peer=${local.body.code}`)
  const other = await call('/api/peer/room', {}, { host: 'example.test', origin: 'https://other.test' })
  assert.equal(other.body.joinUrl, '')
})

test('同一个配对码可走局域网或已验证公网入口，入口变化不必重建房间', async () => {
  const lan = { lanAddress: '192.168.1.2' }
  const publicUrl = 'https://sample.trycloudflare.com'
  const { body: room } = await call('/api/peer/room', {}, lan)
  assert.deepEqual(room.invites.map((i) => i.kind), ['lan'])
  const next = await call('/api/peer/invites', { token: room.token }, { ...lan, publicUrl })
  assert.deepEqual(next.body.invites.map(({ kind, url, temporary }) => [kind, url, temporary]), [
    ['public', `${publicUrl}/#peer=${room.code}`, true],
    ['lan', `http://192.168.1.2:5273/#peer=${room.code}`, false],
  ])
  assert.ok(next.body.invites.every((i) => i.image.startsWith('data:image/png;')))
  const { body: guest } = await call('/api/peer/join', { code: room.code }, { publicPeer: true, origin: publicUrl, host: new URL(publicUrl).host })
  assert.ok(guest.token)
  assert.equal((await call('/api/peer/invites', { token: guest.token }, lan)).status, 404)
  const after = await call('/api/peer/invites', { token: room.token }, lan)
  assert.deepEqual(after.body.invites.map((i) => i.kind), ['lan'])
})

const say = (token, type, data = null) => call('/api/peer/say', { token, type, data })
const recv = (token, after = 0) => call(`/api/peer/recv?token=${token}&after=${after}&wait=0`, null, { method: 'GET' })

test('发起方确认前，两台都不能提交番库，加入方不能替发起方确认', async () => {
  const host = await create()
  const { body: guest } = await call('/api/peer/join', { code: host.code })
  assert.equal((await say(guest.token, '__accept')).status, 403)
  assert.equal((await say(host.token, 'snap', { round: 1 })).status, 409)
  assert.equal((await say(guest.token, 'snap', { round: 1 })).status, 409)
  assert.ok(!(await recv(host.token)).body.messages.some((m) => m.type === 'snap'))
  assert.equal((await say(host.token, '__accept')).status, 200)
  assert.ok((await recv(guest.token)).body.messages.some((m) => m.type === 'peer-approved'))
})

test('先完成的一端不打断另一端核对；双方完成才关闭房间', async () => {
  const host = await create()
  const { body: guest } = await call('/api/peer/join', { code: host.code })
  await say(host.token, '__accept')
  await say(host.token, 'sig', { round: 1, sig: 'abc' })
  assert.equal((await say(host.token, '__done')).status, 200)
  const inbox = await recv(guest.token)
  assert.ok(inbox.body.messages.some((m) => m.type === 'sig'))
  assert.ok(!inbox.body.messages.some((m) => m.type === 'peer-left' || m.type === 'room-closed'))
  assert.equal((await say(guest.token, '__done')).status, 200)
  assert.equal((await recv(guest.token)).status, 404)
})

test('文件房间按会话模式限制消息，并支持双方传递合法文件', async () => {
  const host = await create('电脑', 'files')
  const joined = await call('/api/peer/join', { code: host.code, name: '手机' })
  const guest = joined.body
  assert.equal(joined.status, 200)
  assert.equal(guest.mode, 'files')
  await say(host.token, '__accept')

  const payload = (name, bytes) => ({ name, bytes: Buffer.byteLength(bytes), base64: Buffer.from(bytes).toString('base64') })
  const sentByHost = payload('电脑发送.txt', 'desktop to phone')
  const sentByGuest = payload('手机发送.txt', 'phone to desktop')
  assert.equal((await say(host.token, 'file', sentByHost)).status, 200)
  assert.equal((await say(guest.token, 'file', sentByGuest)).status, 200)
  assert.deepEqual((await recv(guest.token)).body.messages.filter((message) => message.type === 'file').map((message) => message.data), [sentByHost])
  assert.deepEqual((await recv(host.token)).body.messages.filter((message) => message.type === 'file').map((message) => message.data), [sentByGuest])
  assert.equal((await say(host.token, 'snap', { works: [] })).status, 409)
  assert.equal((await say(guest.token, 'file', payload('../private.txt', 'no'))).status, 400)
  assert.equal((await say(guest.token, 'file', { name: 'oversized.bin', bytes: 8 * 1024 * 1024 + 1, base64: '' })).status, 400)
})

test('配对码不对时明确报错，不猜一个房间塞进去', async () => {
  const out = await call('/api/peer/join', { code: '000000', name: '手机' })
  assert.equal(out.status, 404)
  assert.match(out.body.error, /没有这个配对码|过期/)
})

test('两台设备互发消息，各收到对方的、收不到自己的', async () => {
  const host = await create('电脑')
  const joined = await call('/api/peer/join', { code: host.code, name: '手机' })
  assert.equal(joined.status, 200)
  assert.equal(joined.body.role, 'guest')
  const guest = joined.body

  await say(host.token, '__accept')
  await call('/api/peer/say', { token: host.token, type: 'snap', data: { who: 'host' } })
  await call('/api/peer/say', { token: guest.token, type: 'snap', data: { who: 'guest' } })

  const hostIn = await call(`/api/peer/recv?token=${host.token}&after=0&wait=0`)
  const guestIn = await call(`/api/peer/recv?token=${guest.token}&after=0&wait=0`)

  assert.equal(hostIn.status, 200)
  const hostSaw = hostIn.body.messages.filter((m) => m.type === 'snap').map((m) => m.data.who)
  const guestSaw = guestIn.body.messages.filter((m) => m.type === 'snap').map((m) => m.data.who)
  assert.deepEqual(hostSaw, ['guest'])
  assert.deepEqual(guestSaw, ['host'])
  assert.ok(!JSON.stringify(hostIn.body).includes(guest.token))
  assert.ok(!JSON.stringify(guestIn.body).includes(host.token))
  // 加入事件广播给双方
  assert.ok(hostIn.body.messages.some((m) => m.type === 'peer-joined'))
})

test('第三台设备进不来，也不会挤掉已在的两台', async () => {
  const host = await create('电脑')
  const first = await call('/api/peer/join', { code: host.code, name: '手机' })
  assert.equal(first.status, 200)
  const second = await call('/api/peer/join', { code: host.code, name: '平板' })
  assert.equal(second.status, 409)
  assert.match(second.body.error, /已经有两台/)
})

test('游标之后的才算新消息，重连不会重复收', async () => {
  const host = await create('电脑')
  const joined = await call('/api/peer/join', { code: host.code, name: '手机' })
  const guest = joined.body
  await say(host.token, '__accept')
  const a = await call('/api/peer/say', { token: guest.token, type: 'sig', data: { n: 1 } })
  const b = await call('/api/peer/say', { token: guest.token, type: 'sig', data: { n: 2 } })

  const all = await call(`/api/peer/recv?token=${host.token}&after=0&wait=0`)
  const sigs = all.body.messages.filter((m) => m.type === 'sig').map((m) => m.data.n)
  assert.deepEqual(sigs, [1, 2])

  const tail = await call(`/api/peer/recv?token=${host.token}&after=${b.body.seq - 1}&wait=0`)
  assert.deepEqual(tail.body.messages.filter((m) => m.type === 'sig').map((m) => m.data.n), [2])
})

test('失效令牌报 404，而不是静默当成空房间', async () => {
  const out = await call('/api/peer/say', { token: 'nope', type: 'snap', data: null })
  assert.equal(out.status, 404)
})

test('发起方离开，房间就关掉', async () => {
  const host = await create('电脑')
  await call('/api/peer/join', { code: host.code, name: '手机' })
  await call('/api/peer/say', { token: host.token, type: '__leave', data: null })
  const after = await call(`/api/peer/recv?token=${host.token}&after=0&wait=0`)
  assert.equal(after.status, 404)
})

test('对同一 IP 反复猜错配对码会被限流', async () => {
  let last = null
  for (let i = 0; i < 35; i += 1) {
    last = await call('/api/peer/join', { code: String(100000 + i), name: 'x' }, { ip: '10.9.9.9' })
  }
  assert.equal(last.status, 429)
})
