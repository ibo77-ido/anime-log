import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'

const catalog = path.resolve(process.argv[2] ?? 'data/bangumi-catalog.json')
const offline = 'data:text/javascript,globalThis.fetch=async()=>{throw new Error("offline test")}'
const server = spawn(process.execPath, ['--import', offline, 'server/index.mjs'], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ANIME_LOG_BGM_CATALOG: catalog },
  stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
})

try {
  let base
  for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
    base = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (base) break
  }
  assert.ok(base, '离线检索服务未启动')
  const get = async (endpoint) => {
    const r = await fetch(`${base}/api/bgm/${endpoint}`, { signal: AbortSignal.timeout(3000) })
    assert.equal(r.status, 200)
    return r.json()
  }

  for (const [q, id] of [
    ['银英传', 2907], ['Ｔｈｅ Tatami Galaxy', 4019], ['攻壳机动队 STAND ALONE COMPLEX', 324], ['葬送的芙莉莲 第二季', 515759], ['沧元图', 403607],
  ]) {
    const start = performance.now()
    const result = await get(`search?kw=${encodeURIComponent(q)}`)
    assert.equal(result.items[0]?.seasonId, id, q)
    assert.equal(result.items[0]?.source, 'bgm')
    console.log(`离线命中：${q} #${id}（${Math.round(performance.now() - start)} ms）`)
  }

  const detail = await get('subject?id=458935')
  assert.equal(detail.totalEps, 29)
  assert.equal(detail.episodes[0].no, 1)
  assert.equal(detail.episodes[0].title, '是挺二的！')
  const { items, failed } = await get('meta?ids=458935,469416')
  assert.equal(items[458935]?.standalone, false)
  assert.equal(items[469416]?.standalone, true)
  assert.deepEqual(failed, [])
  const missing = await fetch(`${base}/api/bgm/search?kw=zzzz-no-such-work-zzyyz`, { signal: AbortSignal.timeout(3000) })
  assert.equal(missing.status, 502)
  assert.match((await missing.json()).error, /离线索引也没有匹配条目/)
  console.log('离线分集、番外核对和索引缺失反馈通过。')

  // 模拟在线接口不可用，确认归档不会在旧偏移量处截断或重复第一页。
  const browse = (tags, offset) => {
    const query = new URLSearchParams({ sort: 'heat', offset })
    for (const tag of tags) query.append('tag', tag)
    return get(`browse?${query}`)
  }
  for (const tags of [[], ['日本'], ['国产'], ['剧场版'], ['国产', '仙侠']]) {
    const first = await browse(tags, 0)
    assert.ok(first.items.length > 0)
    const end = Math.floor((first.total - 1) / first.limit) * first.limit
    const offsets = [...new Set([0, 20, 1000, 3020, end, end + 20].filter(offset => offset <= end + 20))]
    const seen = new Set()
    for (const offset of offsets) {
      const page = offset === 0 ? first : await browse(tags, offset)
      assert.deepEqual(page.tags, tags)
      assert.equal(page.offset, offset)
      assert.equal(page.total, first.total)
      assert.equal(page.items.length, Math.min(first.limit, Math.max(0, first.total - offset)))
      for (const item of page.items) {
        assert.ok(tags.every(tag => item.tags.includes(tag)))
        assert.ok(!seen.has(item.id), `重复条目 ${item.id}`)
        seen.add(item.id)
      }
    }
    console.log(`归档末页通过：${tags.join(' / ') || '动画全库'}，共 ${first.total} 条`)
  }
} finally {
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit')
    server.kill()
    await exited
  }
}
