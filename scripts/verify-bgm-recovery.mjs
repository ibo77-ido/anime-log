import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const mock = () => {
  const image = 'https://bgmimg.anibt.net/pic/cover/s/10.jpg'
  globalThis.fetch = async (input, options) => {
    const url = new URL(input)
    const primary = url.hostname === 'bgmapi.anibt.net'
    const { pathname } = url
    if (pathname === '/v0/search/subjects' && primary) {
      const { keyword } = JSON.parse(options?.body ?? '{}')
      if (keyword === '新版接口') return Response.json({ data: [
        { id: 40, type: 2, name_cn: '新版接口', tags: [], eps: 12, date: '2025-01-01', images: { common: image } },
        { id: 41, type: 1, name_cn: '不应返回的漫画', tags: [] },
      ] })
      if (keyword === '校园正片') return Response.json({ data: [
        { id: 61, type: 2, name_cn: '校园正片 OVA', tags: [], eps: 1, images: { common: image } },
      ] })
      if (keyword === '慢源正片') return new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
    }
    if (pathname.startsWith('/search/subject/')) {
      assertOrigin(url)
      const keyword = decodeURIComponent(pathname.split('/').at(-1))
      if (!primary && ['校园正片', '慢源正片'].includes(keyword)) return Response.json({ list: [
        { id: 61, type: 2, name_cn: `${keyword} OVA`, tags: [], eps: 1, images: { common: image } },
        { id: 62, type: 2, name_cn: keyword, tags: [], eps: 12, images: { common: image } },
      ] })
      if (primary) return new Response(null, { status: 503 })
      return Response.json({ list: [{ id: 10, name_cn: '测试正片' }, { id: 20, name_cn: '测试 OVA' }, { id: 30, name_cn: '只有分集的条目' }] })
    }
    if (pathname === '/v0/subjects/10') {
      return Response.json({ id: 10, name_cn: '测试正片', tags: [], ...(primary ? {} : { eps: 2, total_episodes: 3, images: { common: image } }) })
    }
    if (pathname === '/v0/subjects/20') {
      return Response.json({ id: primary ? 10 : 20, name_cn: '测试 OVA', tags: [] })
    }
    if (pathname === '/v0/subjects/50') return Response.json({ id: 50, name_cn: '长篇', tags: [], eps: 102 })
    if (pathname === '/subject/10') {
      if (!primary) return Response.json({ id: 20, name_cn: '测试 OVA', eps_count: 40 })
      return Response.json({ id: 10, name_cn: '测试正片', eps: [{ sort: 31, name: '第一集', airdate: '2025-01-01' }] })
    }
    if (pathname === '/subject/20') return new Response(null, { status: 502 })
    if (pathname === '/subject/30') return Response.json({ id: 30, name_cn: '只有分集的条目' })
    if (pathname === '/subject/50') return Response.json({ id: 50, name_cn: '长篇', eps_count: 102 })
    if (pathname === '/v0/episodes' && url.searchParams.get('subject_id') === '10') {
      return Response.json({ data: [{ sort: 31, subject_id: 10 }, { sort: 32, name: '第二集', subject_id: 10 }, { sort: 33, subject_id: 20 }] })
    }
    if (pathname === '/v0/episodes' && url.searchParams.get('subject_id') === '30') {
      return Response.json({ data: [{ sort: 1, subject_id: 30, name: '已录入的一集' }] })
    }
    if (pathname === '/v0/episodes' && url.searchParams.get('subject_id') === '50') {
      const offset = Number(url.searchParams.get('offset'))
      if (offset && primary) return new Response(null, { status: 503 })
      const data = Array.from({ length: offset ? 2 : 100 }, (_, i) => ({
        sort: offset + i + 1, subject_id: 50, name: `第 ${offset + i + 1} 集`, airdate: '2025-01-01',
      }))
      return Response.json({ total: 102, data })
    }
    return new Response(null, { status: 404 })
  }

  function assertOrigin(url) {
    if (!['bgmapi.anibt.net', 'api.bgmapi.com'].includes(url.hostname)) throw new Error('检索不应请求需要 VPN 的官方源')
  }
}
const preload = 'data:text/javascript,' + encodeURIComponent(`(${mock.toString()})()`)
const server = spawn(process.execPath, ['--import', preload, 'server/index.mjs'], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ANIME_LOG_BGM_CATALOG: '', ANIME_LOG_BGM_API: '' },
  stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
})
try {
  let base
  for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
    base = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (base) break
  }
  assert.ok(base)
  const get = async (endpoint) => {
    const r = await fetch(`${base}/api/bgm/${endpoint}`, { signal: AbortSignal.timeout(3000) })
    assert.equal(r.status, 200, endpoint)
    return r.json()
  }
  const { items } = await get('search?kw=' + encodeURIComponent('测试正片'))
  assert.equal(items[0].seasonId, 10)
  assert.equal(items[0].directSearch, true)
  assert.equal(items[0].totalEps, 2)
  assert.match(items[0].cover, /\/10\.jpg$/)
  assert.equal(items[1].totalEps, null)
  const subject = await get('subject?id=10')
  assert.equal(subject.totalEps, 2)
  assert.equal(subject.airedEps, 1) // 未补齐第 2 集日期，不应抹掉已确认的第 1 集
  assert.deepEqual(subject.episodes, [{ no: 1, title: '第一集', airDate: '2025-01-01' }, { no: 2, title: '第二集' }])
  const metadataOnly = await get('subject?id=20')
  assert.equal(metadataOnly.title, '测试 OVA')
  assert.equal(metadataOnly.totalEps, null)
  assert.deepEqual(metadataOnly.episodes, [])
  const incomplete = await get('subject?id=30')
  assert.equal(incomplete.totalEps, null)
  assert.equal(incomplete.episodes.length, 1)
  const modern = await get('search?kw=' + encodeURIComponent('新版接口'))
  assert.deepEqual(modern.items.map((it) => [it.seasonId, it.totalEps, it.yearSeason]), [[40, 12, '2025']])
  assert.equal(modern.items[0].tagsUnknown, undefined)
  for (const keyword of ['校园正片', '慢源正片']) {
    const { items } = await get('search?kw=' + encodeURIComponent(keyword))
    assert.deepEqual(items.map((it) => it.seasonId), [62, 61], keyword)
    assert.equal(items[0].totalEps, 12, keyword)
  }
  const long = await get('subject?id=50')
  assert.equal(long.episodes.length, 102)
  assert.equal(long.episodes.at(-1).title, '第 102 集')
  console.log('Bangumi 回归通过：新版优先、旧版回退、同 ID 校验、分集分页、无法确认时保持未知')
} finally {
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit')
    server.kill()
    await exited
  }
}
