import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'

// 只查预先从公开条目页核对的 ID，只允许按固定清单缩小范围，不从响应、环境变量或本机作品库取目标。
// targets 是要留证的返回项，不是下一轮请求清单。
const samples = [
  { id: 1424, targets: [3774, 4938, 12426] },
  { id: 3774, targets: [1424, 4938, 12426] },
  { id: 4938, targets: [1424, 3774, 48685] },
  { id: 72231, targets: [58446, 1773, 1674] },
]
const userAgent = 'ibo77-ido/anime-log/0.4.0-rc.2 (https://github.com/ibo77-ido/anime-log)'
const endpoint = id => `https://api.bgm.tv/v0/subjects/${id}/subjects`
const directory = new URL('../logs/r7/', import.meta.url)
const delayMs = 5000
// 仅核对公开 GET 对项目固定开发源的 CORS 响应，不取用户当前网址。
const origin = 'http://127.0.0.1:5280'

// 最小证据，不记录完整正文、简介、任意 URL、错误响应体或请求/响应头全集。
function sampleRow(row) {
  const item = { id: row.id, type: Number.isInteger(row.type) ? row.type : null }
  for (const key of ['relation', 'name', 'name_cn', 'date', 'year']) {
    const value = row[key]
    if (typeof value === 'string' && value.length <= 100 && !/[<>\x00-\x1f\x7f]|:\/\//.test(value) ||
        key === 'year' && Number.isInteger(value)) item[key] = value
  }
  for (const key of ['medium', 'common', 'large', 'small', 'grid']) {
    const url = row.images?.[key]
    if (typeof url === 'string' && /^https:\/\/(?:lain\.)?bgm\.tv\/(?:r\/\d+\/)?pic\/cover\/[\w/-]{1,100}\.(?:jpe?g|png|webp)$/.test(url)) {
      item.images = { [key]: url }
      break
    }
  }
  return item
}

async function probe({ id, targets }) {
  const start = performance.now()
  const result = { id, url: endpoint(id), at: new Date().toISOString() }
  const finish = state => ({ ...result, state, ms: Math.round(performance.now() - start) })
  try {
    const res = await fetch(result.url, {
      method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': userAgent, Accept: 'application/json', Origin: origin },
    })
    result.http = res.status
    result.date = res.headers.get('date')
    result.age = res.headers.get('age')
    result.cacheControl = res.headers.get('cache-control')
    result.allowOrigin = res.headers.get('access-control-allow-origin')
    if (res.status !== 200 || res.redirected || res.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      await res.body?.cancel()
      return finish([401, 403, 429].includes(res.status) ? 'blocked' : res.status !== 200 ? 'http' : 'invalid')
    }
    const rows = await res.json()
    if (!Array.isArray(rows)) return finish('invalid')
    result.count = rows.length
    result.fields = [...new Set(rows.flatMap(row => Object.keys(row ?? {})))].filter(key => /^[a-z_]{1,32}$/i.test(key)).sort()
    result.selected = rows.filter(row => targets.includes(row?.id)).map(sampleRow)
    return finish(!rows.length ? 'empty' : result.selected.length ? 'ok' : 'no-match')
  } catch (err) {
    if (/^[A-Z_0-9]{1,48}$/.test(err.cause?.code)) result.code = err.cause.code
    return finish(err.name === 'TimeoutError' ? 'timeout' : err.name === 'SyntaxError' ? 'invalid' : 'network')
  }
}

async function live(plan) {
  const started = new Date().toISOString()
  const report = { started, userAgent, origin, delayMs, planned: plan.map(s => s.id), requests: [] }
  for (const sample of plan) {
    if (report.requests.length) await wait(delayMs)
    const r = await probe(sample)
    report.requests.push(r)
    console.log(r.id, r.state, r.http ?? r.code ?? '-', r.count ?? '-', r.ms, 'ms')
    if (r.state !== 'ok') {
      process.exitCode = 1
      break // 包括超时、拒绝和限流；不重试、不切源。
    }
  }
  await mkdir(directory, { recursive: true })
  const name = `source-live-${started.replace(/[:.]/g, '-')}.json`
  await writeFile(new URL(name, directory), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log(`logs/r7/${name}`)
}

// 只回放本机已留证行；替换 fetch 和存储后才加载生产解析器。绝不把回放或模拟时钟计入实测。
async function replay(files) {
  const store = new Map()
  Object.defineProperty(globalThis, 'localStorage', { value: {
    getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v),
  } })
  let current, calls
  globalThis.fetch = async (url, options) => {
    assert.equal(url, endpoint(current.id))
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(++calls, 1)
    return Response.json(current.selected)
  }
  const { cachedNetwork, lookupNetwork } = await import('../src/lib/networkCatalog.ts')
  const rows = []
  const unavailable = []
  for (const name of files) {
    assert.match(name, /^source-live-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.json$/)
    const report = JSON.parse(await readFile(new URL(name, directory), 'utf8'))
    for (const r of report.requests) {
      const sample = samples.find(s => s.id === r.id)
      assert.ok(sample && r.url === endpoint(r.id))
      if (r.state !== 'ok') {
        unavailable.push({ id: r.id, state: r.state, at: r.at })
        continue
      }
      assert.ok(r.http === 200 && r.selected.length && r.selected.every(item => sample.targets.includes(item.id)))
      current = r
      calls = 0
      store.clear()
      const root = { id: `bgm:${r.id}`, bgmId: r.id, category: r.id === 4938 ? 'book' : r.id === 72231 ? 'screen' : 'anime' }
      const query = () => lookupNetwork(r.id, r.id, new AbortController().signal)
      await query()
      assert.match(await query(), /缓存/)
      assert.equal(calls, 1)
      const graph = cachedNetwork([root], Date.now())
      assert.equal(graph.edges.length, r.selected.length)
      for (const item of r.selected) {
        const node = graph.nodes.find(n => n.bgmId === item.id)
        const edge = graph.edges.find(e => e.id === `bgm:${r.id}:${item.id}:${item.relation}`)
        assert.equal(node.category, { 1: 'book', 2: 'anime', 6: 'screen' }[item.type])
        assert.equal(node.title, item.name_cn || item.name)
        assert.equal(node.cover, Object.values(item.images ?? {})[0])
        if (!item.date && !item.year) assert.equal(node.year, '')
        const expected = { 续集: 'sequel', 前传: 'prequel', 番外篇: 'side' }[item.relation]
        if (expected) {
          const pair = item.relation === '续集' ? [root.id, node.id] : [node.id, root.id]
          assert.deepEqual([edge.from, edge.to, edge.kind, edge.status], [...pair, expected, 'confirmed'])
        } else assert.equal(edge.status, 'candidate')
        assert.ok(edge.evidence.includes(`#${r.id} →「${item.relation}」#${item.id}`))
        assert.equal(edge.expiresAt - edge.updatedAt, 86_400_000)
        rows.push({ query: r.id, id: item.id, type: item.type, word: item.relation, kind: edge.kind, status: edge.status,
          ...(edge.status === 'confirmed' && { direction: [edge.from, edge.to] }), cover: !!node.cover, year: node.year })
      }
      const expiry = graph.edges[0].expiresAt
      assert.deepEqual(cachedNetwork([root], expiry - 1).edges, graph.edges)
      const expired = cachedNetwork([root], expiry).edges
      assert.ok(expired.length === graph.edges.length && expired.every(e => e.status === 'expired'))
      assert.equal(cachedNetwork([root], expiry + 30 * 86_400_000).edges.length, 0)
    }
  }
  assert.ok(rows.length, '没有可回放的成功样本')
  console.log(JSON.stringify({ mode: 'offline-selected-rows', files, unavailable, rows }, null, 2))
}

const [, , mode, only] = process.argv
if (mode === '--live' && process.argv.length <= 4) {
  const plan = samples.filter(s => only === undefined || String(s.id) === only)
  if (!plan.length) throw new Error('仅允许从固定公开样本中选取。')
  await live(plan)
} else if (mode === '--replay') await replay(process.argv.slice(3))
else console.log('默认不联网。--live [清单内单个 ID] 串行匿名核对；--replay source-live-*.json 离线核验指定日志（传完整文件名）。')
