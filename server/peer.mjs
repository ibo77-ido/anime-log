/**
 * 设备同步的「会合服务」。
 *
 * 它只做一件事：让同一份番账在两台设备上找到彼此，然后互相转发消息。
 * **不落盘**——房间、成员、消息全在内存里，完成、取消或到期后丢掉；
 * 进程退出更是连痕迹都没有。落盘的只有老的「口令同步」那条路。
 *
 * 为什么还要它：手机浏览器不能监听端口，也没法主动找到你的电脑；
 * 而这个服务本来就跑在你自己的电脑上（手机打开番账页面时就在用它），
 * 番库通过这台服务临时转发，不是端到端加密。
 *
 * 协议极简：房间 = 6 位数字码 + 两个令牌；消息是一串带序号的 JSON，
 * 双方各自从自己的游标往后读。谁先谁后无所谓，也不用管断线重连。
 */

import { randomBytes, randomInt } from 'node:crypto'
import QRCode from 'qrcode'

/** 房间寿命：足够两台设备慢慢扫码、输入，又不至于让旧房间一直占着 */
const ROOM_TTL = 15 * 60_000
/** 一个房间最多两台设备。第三台进来会明确被拒，而不是挤掉谁 */
const MAX_MEMBERS = 2
const MAX_ROOMS = 128
/** 两轮，每端每轮发一份番库和一个指纹 */
const MAX_EXCHANGE_MESSAGES = 8
/** 单条消息上限（快照可能十几 MB） */
const MAX_MESSAGE_BYTES = 20 * 1024 * 1024
/** 长轮询一次最多挂多久 */
const MAX_WAIT = 25_000

const rooms = new Map() // code -> room
const tokens = new Map() // token -> { code, memberId }

/* ---------- 配对码暴力尝试的限流 ---------- */

const attempts = new Map() // ip -> { count, resetAt }

function tooManyAttempts(ip, limit) {
  const now = Date.now()
  const rec = attempts.get(ip)
  if (!rec || rec.resetAt <= now) return false
  if (rec.count < limit) return false
  return true
}

function noteMiss(ip) {
  const now = Date.now()
  const rec = attempts.get(ip)
  if (!rec || rec.resetAt <= now) attempts.set(ip, { count: 1, resetAt: now + 60_000 })
  else rec.count += 1
}

/* ---------- 房间 ---------- */

function closeRoom(room) {
  rooms.delete(room.code)
  for (const id of room.members.keys()) tokens.delete(id)
  room.closed = true
}

function sweep() {
  const now = Date.now()
  for (const room of rooms.values()) {
    if (room.expiresAt <= now) closeRoom(room)
  }
  for (const [ip, rec] of attempts) {
    if (rec.resetAt <= Date.now()) attempts.delete(ip)
  }
}

setInterval(sweep, 60_000).unref?.()

function newCode() {
  for (let i = 0; i < 50; i += 1) {
    const code = String(randomInt(100000, 1000000))
    if (!rooms.has(code)) return code
  }
  throw new Error('配对码排满了，稍后再试')
}

function newToken() {
  return randomBytes(24).toString('base64url')
}

function makeRoom(hostName, mode) {
  const code = newCode()
  const hostId = newToken()
  const room = {
    code,
    mode,
    hostId,
    expiresAt: Date.now() + ROOM_TTL,
    members: new Map([[hostId, { id: hostId, name: String(hostName || '这台设备').slice(0, 40) }]]),
    messages: [],
    seq: 0,
    approved: false,
    closed: false,
    done: new Set(),
    exchanged: 0,
    invite: null,
  }
  rooms.set(code, room)
  tokens.set(hostId, { code, memberId: hostId })
  return { room, hostId }
}

async function invitesOf(room, req, { lanAddress, publicPeer, publicUrl, temporary, pwaUrl }) {
  const origin = originOf(req, lanAddress)
  const lan = publicPeer ? '' : origin
  const wan = publicPeer ? origin : publicUrl || ''
  const key = `${lan}|${wan}`
  if (room.invite?.key === key) return room.invite.result
  const result = Promise.all([
    ...(!wan ? [] : [{ kind: 'public', origin: wan, temporary: temporary || wan.endsWith('.trycloudflare.com') }]),
    ...(!lan || lan === wan ? [] : [{ kind: 'lan', origin: lan, temporary: false }]),
  ].map(async ({ kind, origin, temporary }) => {
    const pwa = kind === 'public' && pwaUrl && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(origin)
    const url = pwa ? `${pwaUrl}#peer=${room.code}&via=${encodeURIComponent(origin)}` : `${origin}/#peer=${room.code}`
    const image = await QRCode.toDataURL(url, { margin: 2, width: 320, errorCorrectionLevel: 'M' }).catch(() => '')
    return { kind, url, image, temporary, origin }
  }))
  room.invite = { key, result }
  return result
}

function push(room, from, type, data) {
  room.seq += 1
  room.messages.push({ seq: room.seq, from, type, data })
  return room.seq
}

function originOf(req, lanAddress) {
  const host = String(req.headers.host || '').trim().toLowerCase()
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?$/.exec(host)
  if (local) return lanAddress ? `http://${lanAddress}:${local[1] || '80'}` : ''
  try {
    const page = new URL(String(req.headers.origin || ''))
    return page.host === host && ['http:', 'https:'].includes(page.protocol) ? page.origin : ''
  } catch {
    return ''
  }
}

function roomOf(token) {
  const ref = tokens.get(token)
  if (!ref) return null
  const room = rooms.get(ref.code)
  if (!room) {
    tokens.delete(token)
    return null
  }
  if (room.expiresAt <= Date.now()) {
    closeRoom(room)
    return null
  }
  const member = room.members.get(ref.memberId)
  if (!member) return null
  return { room, member }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 收消息。没有新消息就挂着，直到有新消息、对方状态变化、或超时。
 * 用轮询等待而不是事件，是因为这里只需要「最多两个客户端」，简单胜过精巧。
 */
async function recv(room, member, after, waitMs) {
  const deadline = Date.now() + Math.min(Math.max(waitMs, 0), MAX_WAIT)
  for (;;) {
    const fresh = room.messages.filter((m) => m.seq > after && m.from !== member.id)
      .map(({ seq, type, data }) => ({ seq, type, data }))
    if (fresh.length) return { messages: fresh, members: room.members.size, seq: room.seq }
    if (room.closed || Date.now() >= deadline) return { messages: [], members: room.members.size, seq: room.seq }
    await sleep(120)
  }
}

/* ---------- 路由 ---------- */

export async function handlePeer(req, res, url, { send, readBody, ...network }) {
  const path = url.pathname
  const ip = network.publicPeer ? 'public' : req.socket?.remoteAddress || ''

  if (path === '/api/peer/room') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
    const body = await readBody(req, 4096)
    sweep()
    if (rooms.size >= MAX_ROOMS) return send(res, 429, { ok: false, error: '配对房间太多，请稍后再试' })
    const { room, hostId } = makeRoom(body?.name, body?.mode === 'files' ? 'files' : 'library')
    const invites = await invitesOf(room, req, network)
    // 顶层 joinUrl/image 明确取公网入口；没有公网时才退回局域网，供开发联调
    const preferred = invites.find((invite) => invite.kind === 'public') ?? invites[0]
    return send(res, 200, {
      ok: true,
      code: room.code,
      token: hostId,
      expiresAt: room.expiresAt,
      joinUrl: preferred?.url || '',
      image: preferred?.image || '',
      invites,
    })
  }

  if (path === '/api/peer/invites') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
    const body = await readBody(req, 4096)
    const found = roomOf(String(body?.token || ''))
    if (!found || found.member.id !== found.room.hostId) return send(res, 404, { ok: false, error: '配对已失效' })
    return send(res, 200, { ok: true, invites: await invitesOf(found.room, req, network) })
  }

  if (path === '/api/peer/join') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
    if (tooManyAttempts(ip, network.publicPeer ? 8 : 30)) return send(res, 429, { ok: false, error: '尝试次数太多，等一分钟再试' })
    const body = await readBody(req, 4096)
    const code = String(body?.code || '').replace(/\D/g, '').slice(0, 6)
    const room = rooms.get(code)
    if (!room || room.expiresAt <= Date.now()) {
      if (room) closeRoom(room)
      noteMiss(ip)
      return send(res, 404, { ok: false, error: '没有这个配对码，或者它已经过期了' })
    }
    if (room.members.size >= MAX_MEMBERS) {
      return send(res, 409, { ok: false, error: '这个配对码已经有两台设备了' })
    }
    const id = newToken()
    const host = room.members.get(room.hostId)
    room.members.set(id, { id, name: String(body?.name || '另一台设备').slice(0, 40) })
    tokens.set(id, { code, memberId: id })
    // 让发起方知道有人进来了（系统消息，双方都能看到）
    push(room, 'server', 'peer-joined', { name: room.members.get(id).name, members: room.members.size })
    return send(res, 200, {
      ok: true,
      code,
      token: id,
      role: 'guest',
      mode: room.mode,
      host: host?.name ?? '',
      expiresAt: room.expiresAt,
      members: room.members.size,
    })
  }

  if (path === '/api/peer/say') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
    const body = await readBody(req, MAX_MESSAGE_BYTES)
    const found = roomOf(String(body?.token || ''))
    if (!found) return send(res, 404, { ok: false, error: '连接已经失效，重新发起一次' })
    const { room, member } = found
    const type = body?.type
    if (type === '__leave') {
      if (!room.done.has(member.id)) {
        push(room, 'server', 'peer-left', null)
        closeRoom(room)
      }
      return send(res, 200, { ok: true, seq: room.seq })
    }
    if (type === '__accept') {
      if (member.id !== room.hostId) return send(res, 403, { ok: false, error: '只能由发起方确认' })
      if (room.members.size !== MAX_MEMBERS) return send(res, 409, { ok: false, error: '另一台设备还未加入' })
      if (!room.approved) {
        room.approved = true
        push(room, 'server', 'peer-approved', null)
      }
      return send(res, 200, { ok: true, seq: room.seq })
    }
    if (!room.approved) return send(res, 409, { ok: false, error: '等待发起方确认后再交换数据' })
    if (type === '__done') {
      room.done.add(member.id)
      if (room.done.size === MAX_MEMBERS) closeRoom(room)
      return send(res, 200, { ok: true, seq: room.seq })
    }
    const allowed = room.mode === 'files' ? type === 'file' : type === 'snap' || type === 'sig'
    if (!allowed || room.done.has(member.id) || room.exchanged >= MAX_EXCHANGE_MESSAGES) {
      return send(res, 409, { ok: false, error: '这次同步不再接收消息' })
    }
    if (type === 'file') {
      const { name, bytes, base64 } = body?.data ?? {}
      if (typeof name !== 'string' || name.length < 1 || name.length > 255 || /[\x00-\x1f/\\]/.test(name) ||
          !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 8 * 1024 * 1024 ||
          typeof base64 !== 'string' || base64.length !== Math.ceil(bytes / 3) * 4 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || Buffer.from(base64, 'base64').length !== bytes) {
        return send(res, 400, { ok: false, error: '文件格式不正确，或超过 8 MiB' })
      }
    }
    room.exchanged += 1
    const seq = push(room, member.id, type, body?.data ?? null)
    return send(res, 200, { ok: true, seq })
  }

  if (path === '/api/peer/recv') {
    const token = String(url.searchParams.get('token') || '')
    const found = roomOf(token)
    if (!found) return send(res, 404, { ok: false, error: '连接已经失效，重新发起一次' })
    const after = Number(url.searchParams.get('after')) || 0
    const wait = Number(url.searchParams.get('wait')) || 0
    const out = await recv(found.room, found.member, after, wait)
    return send(res, 200, { ok: true, ...out, expiresAt: found.room.expiresAt, self: found.member.role })
  }

  if (path === '/api/peer/state') {
    const token = String(url.searchParams.get('token') || '')
    const found = roomOf(token)
    if (!found) return send(res, 404, { ok: false, error: '连接已经失效，重新发起一次' })
    return send(res, 200, {
      ok: true,
      code: found.room.code,
      members: [...found.room.members.values()].map((m) => ({ role: m.role, name: m.name })),
      expiresAt: found.room.expiresAt,
      self: found.member.role,
    })
  }

  return send(res, 404, { ok: false, error: '没有这个接口' })
}
