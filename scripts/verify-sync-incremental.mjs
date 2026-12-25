/**
 * 同步增量协议的验收脚本（真 HTTP，不是 mock）。
 *
 * 验证四件事：
 * 1. 第一次推（since 0）落整份；
 * 2. 客户端已有同一版本时，拉取返回 unchanged、不传数据；
 * 3. 增量推（since 水位）由服务端按 id 合并，旧记录不会被覆盖掉；
 * 4. 增量拉只回变化的部分。
 *
 * 另外顺带验一次同步口令的失败限流。
 *
 * 用法：node scripts/verify-sync-incremental.mjs
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const PORT = 5288
const BASE = `http://127.0.0.1:${PORT}`
const SERVER = path.resolve('server/index.mjs')
// 独立工作目录：同步文件写在这里，不碰你真实的 data/sync
const CWD = await fs.mkdtemp(path.join(os.tmpdir(), 'anime-sync-verify-'))
const KEY = 'verify-incremental-key'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const post = async (p, body) => {
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await r.json()
  return { status: r.status, json }
}

const work = (id, at) => ({
  id,
  title: id,
  titleOriginal: null,
  aliases: [],
  type: 'tv',
  coverUrl: null,
  coverSeed: id,
  biliSeasonId: null,
  bgmId: null,
  pinned: false,
  deletedAt: null,
  yearSeason: null,
  createdAt: at,
  updatedAt: at,
})
const log = (id, at) => ({ id, seasonId: 's1', fromEp: 0, toEp: 1, at, source: 'tap' })
const snap = (works, logs) => ({
  app: 'anime-log',
  version: 1,
  exportedAt: Date.now(),
  works,
  seasons: [],
  logs,
  graves: [],
})

const server = spawn(process.execPath, [SERVER], {
  cwd: CWD,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`))

async function waitReady() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const r = await fetch(`${BASE}/api/health`)
      if (r.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

try {
  const up = await waitReady()
  check('服务起来了', up)

  // ① 第一次推：整份
  const p1 = await post('/api/sync/push', {
    key: KEY,
    data: snap([work('w_old', 1000)], [log('l_old', 1000)]),
    baseRev: 0,
    since: 0,
  })
  check('第一次推整份成功', p1.status === 200 && p1.json.rev === 1, `rev=${p1.json.rev}`)

  // ② 同版本拉取：不传数据
  const r1 = await post('/api/sync/pull', { key: KEY, rev: 1, since: 0 })
  check(
    '同版本拉取返回 unchanged 且不带数据',
    r1.json.unchanged === true && r1.json.data === null
  )

  // ③ 增量推：只带新记录
  const p2 = await post('/api/sync/push', {
    key: KEY,
    data: snap([work('w_new', 5000)], [log('l_new', 5000)]),
    baseRev: 1,
    since: 1000,
  })
  check('增量推成功', p2.status === 200 && p2.json.rev === 2, `rev=${p2.json.rev}`)

  // ④ 整份拉：旧记录必须还在（服务端是按 id 合并，不是覆盖）
  //    这里故意不带 rev——带了会被「同版本」短路成 unchanged，拿不到内容
  const r2 = await post('/api/sync/pull', { key: KEY, since: 0 })
  const works = (r2.json.data?.works ?? []).map((w) => w.id).sort()
  const logs = (r2.json.data?.logs ?? []).map((l) => l.id).sort()
  check(
    '增量推之后旧记录没被覆盖',
    works.join(',') === 'w_new,w_old',
    `works=${works.join(',') || '空'}`
  )
  check('日志同样是合并的', logs.join(',') === 'l_new,l_old', `logs=${logs.join(',') || '空'}`)

  // ⑤ 增量拉：只回 since 之后的
  const r3 = await post('/api/sync/pull', { key: KEY, since: 1000 })
  const incWorks = (r3.json.data?.works ?? []).map((w) => w.id)
  const incLogs = (r3.json.data?.logs ?? []).map((l) => l.id)
  check(
    '增量拉只回变化的部分',
    r3.json.partial === true && incWorks.join(',') === 'w_new' && incLogs.join(',') === 'l_new',
    `works=${incWorks.join(',') || '空'}`
  )

  // ⑥ 口令失败限流：连错 8 次后应被挡住
  let last = null
  for (let i = 0; i < 10; i += 1) {
    last = await post('/api/sync/pull', { key: 'ab' })
    if (last.status === 429) break
  }
  check('连续输错口令会被限流（429）', last.status === 429, `最后状态=${last.status}`)
} finally {
  server.kill()
  await fs.rm(CWD, { recursive: true, force: true }).catch(() => {})
  const bad = results.filter((r) => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} 通过`)
  process.exit(bad.length ? 1 : 0)
}
