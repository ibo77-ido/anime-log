/**
 * 同步版本号的端到端验收（打真服务端，不碰浏览器）。
 *
 * 要验的是「拉完到推之间，另一台先推了」这个窗口：
 *   1. 第一次推（baseRev 0，云端没有）→ 收，版本变 1；
 *   2. 再拿 baseRev 0 推一次 → 必须 409，不能覆盖；
 *   3. 拿最新 baseRev 1 推 → 收，版本变 2；
 *   4. 拉一次 → 版本号和内容都是刚才那份。
 */
const BASE = process.argv[2] ?? 'http://127.0.0.1:5273'
const KEY = 'verify-conflict-' + Date.now()

const post = async (path, body) => {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: await res.json() }
}

const snap = (title) => ({
  app: 'anime-log',
  version: 1,
  exportedAt: Date.now(),
  works: [
    {
      id: 'w_' + title,
      title,
      titleOriginal: null,
      aliases: [],
      type: 'tv',
      coverUrl: null,
      coverSeed: title,
      biliSeasonId: null,
      bgmId: null,
      pinned: false,
      deletedAt: null,
      yearSeason: null,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  seasons: [],
  logs: [],
  graves: [],
})

const results = []
const check = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n        ${detail}` : ''}`)
}

const first = await post('/api/sync/push', { key: KEY, data: snap('第一份'), baseRev: 0 })
check('第一次推被接受，版本 1', first.status === 200 && first.json.rev === 1, JSON.stringify(first))

const stale = await post('/api/sync/push', { key: KEY, data: snap('旧快照'), baseRev: 0 })
check(
  '旧 baseRev 再推被 409 挡住，没有覆盖',
  stale.status === 409 && stale.json.code === 'conflict' && stale.json.rev === 1,
  JSON.stringify(stale)
)

const after = await post('/api/sync/pull', { key: KEY })
check(
  '被挡下之后云端还是第一份',
  after.status === 200 && after.json.data.works[0].title === '第一份' && after.json.rev === 1,
  JSON.stringify({ rev: after.json.rev, title: after.json.data?.works?.[0]?.title })
)

const fresh = await post('/api/sync/push', { key: KEY, data: snap('第二份'), baseRev: after.json.rev })
check('拿最新版本号重推成功，版本 2', fresh.status === 200 && fresh.json.rev === 2, JSON.stringify(fresh))

const last = await post('/api/sync/pull', { key: KEY })
check(
  '拉回来是第二份、版本 2',
  last.json.data.works[0].title === '第二份' && last.json.rev === 2,
  JSON.stringify({ rev: last.json.rev, title: last.json.data?.works?.[0]?.title })
)

/*
 * 同时推：两台设备都拿着 baseRev 0 一起发。
 * 服务端如果不在「读版本号 → 写入」这段排队，两个都会读到 0、都写成功，
 * 后写的那份赢，先写的那台却收到成功回执——它的改动无声消失。
 * 正确结果只能是：一个 200、一个 409，云端版本停在 1。
 */
const KEY2 = 'verify-race-' + Date.now()
const [a, b] = await Promise.all([
  post('/api/sync/push', { key: KEY2, data: snap('并发甲'), baseRev: 0 }),
  post('/api/sync/push', { key: KEY2, data: snap('并发乙'), baseRev: 0 }),
])
const codes = [a.status, b.status].sort()
check(
  '同时推：一个成功一个 409，不会两个都写进去',
  codes[0] === 200 && codes[1] === 409,
  JSON.stringify(codes)
)
const raceHead = await post('/api/sync/pull', { key: KEY2 })
check(
  '并发之后云端版本只前进了一格',
  raceHead.json.rev === 1,
  JSON.stringify({ rev: raceHead.json.rev, title: raceHead.json.data?.works?.[0]?.title })
)

console.log(`\n${results.filter(Boolean).length}/${results.length} 通过`)
process.exitCode = results.every(Boolean) ? 0 : 1
