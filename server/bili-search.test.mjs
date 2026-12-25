import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import test from 'node:test'
import { searchBiliCatalog, searchBiliVariants } from './bili-search.mjs'

for (const [original, alternate] of [['葬送的芙莉莲', '葬送的芙莉蓮'], ['間諜過家家', '间谍过家家']]) {
  test(`原词「${original}」无结果后再搜索另一字形`, async () => {
    const calls = []
    const item = { seasonId: 1, title: original }
    const found = await searchBiliVariants(original, async (query) => {
      calls.push(query)
      return query === alternate ? [item] : []
    })
    assert.deepEqual(found, { usedQuery: alternate, items: [item] })
    assert.deepEqual(calls, [original, alternate])
  })
}

test('已有结果、字形相同或上游报错时只调用一次', async (t) => {
  const hit = t.mock.fn(async () => [{ seasonId: 1 }])
  await searchBiliVariants('葬送的芙莉莲', hit)
  assert.equal(hit.mock.callCount(), 1)
  const empty = t.mock.fn(async () => [])
  await searchBiliVariants('SPY FAMILY', empty)
  assert.equal(empty.mock.callCount(), 1)
  const failed = t.mock.fn(async () => { throw new Error('搜索超时') })
  await assert.rejects(searchBiliVariants('葬送的芙莉莲', failed), /搜索超时/)
  assert.equal(failed.mock.callCount(), 1)
})

test('只返回正片时，从官方关联季度找回所搜电影，不混进其他番外', async () => {
  const root = { seasonId: 3365, title: '境界的彼方' }
  const film = { seasonId: 3366, title: '电影版 境界的彼方' }
  const independent = { seasonId: 3, title: '同系列 OVA' }
  const fetched = []
  const result = await searchBiliCatalog(film.title, async () => [root], async (id) => {
    fetched.push(id)
    return id === film.seasonId ? { item: film } : { item: root, related: [
      { season_id: film.seasonId, season_title: '剧场版' }, { season_id: independent.seasonId, season_title: 'OVA1' },
    ] }
  })
  assert.deepEqual(result.items, [{ ...root, seriesTitle: root.title }, { ...film, seriesTitle: root.title }])
  assert.deepEqual(fetched, [3365, 3366])
})

test('原词无结果时回退系列，关联条目必须核对原题和季度 ID', async () => {
  const title = '约会大作战 万由里裁决'
  const root = { seasonId: 4188, title: '约会大作战' }
  const search = async (q) => q === '約會大作戰' ? [root] : []
  const details = (verifiedId) => async (id) => id === root.seasonId
    ? { item: root, related: [{ season_id: 5630, season_title: '剧场版' }] }
    : { item: { seasonId: verifiedId, title } }
  assert.deepEqual((await searchBiliCatalog(title, search, details(5630))).items.map((item) => item.seasonId), [4188, 5630])
  assert.deepEqual((await searchBiliCatalog(title, search, details(1234))).items, [{ ...root, seriesTitle: root.title }])
})

test('单字母系列只接受同名锚点；全角形式漏检时试半角', async () => {
  const root = { seasonId: 685, title: 'K' }
  const film = { seasonId: 2793, title: 'K MISSING KINGS' }
  const found = await searchBiliCatalog(film.title, async (q) => q === 'K' ? [root] : [], async (id) => id === root.seasonId
    ? { item: root, related: [{ season_id: film.seasonId, season_title: '剧场版' }] } : { item: film })
  assert.deepEqual(found.items, [{ ...root, seriesTitle: root.title }, { ...film, seriesTitle: root.title }])
  const item = { seasonId: 39695, title: '靠你啦！战神系统' }
  const fixed = await searchBiliCatalog(item.title, async (q) => q === '靠你啦!战神系统' ? [item] : [], async () => null)
  assert.deepEqual(fixed.items, [item])
})

test('明确请求的 OVA、SP 或番外标题只通过同系列季度关系补回对应条目', async () => {
  const root = { seasonId: 1588, title: '罪恶王冠', seriesTitle: '罪恶王冠', sourceTypeLabel: 'TV', standalone: false }
  const ova = {
    seasonId: 3781, title: '罪恶王冠 失落的圣诞节 an episode of port town', seriesTitle: '罪恶王冠',
    sourceTypeLabel: 'OVA', standalone: true,
  }
  const sp = {
    seasonId: 1589, title: '罪恶王冠 SP', seriesTitle: '罪恶王冠',
    sourceTypeLabel: 'SP', standalone: true,
  }
  const related = [
    { season_id: root.seasonId, season_title: 'TV' },
    { season_id: ova.seasonId, season_title: 'OVA' },
    { season_id: sp.seasonId, season_title: 'SP' },
  ]
  const run = (keyword) => {
    const fetched = []
    return searchBiliCatalog(keyword, async () => [root], async (id) => {
      fetched.push(id)
      return id === root.seasonId ? { item: root, related } : { item: id === ova.seasonId ? ova : sp }
    }).then((result) => ({ result, fetched }))
  }

  const byOva = await run('罪恶王冠 OVA')
  assert.deepEqual(byOva.result.items.map(({ seasonId }) => seasonId), [1588, 3781])
  assert.deepEqual(byOva.fetched, [1588, 3781])
  assert.equal(byOva.result.items[1].seriesTitle, '罪恶王冠')
  assert.equal(byOva.result.items[1].sourceTypeLabel, 'OVA')
  assert.equal(byOva.result.items[1].standalone, true)

  const bySp = await run('罪恶王冠 SP')
  assert.deepEqual(bySp.result.items.map(({ seasonId }) => seasonId), [1588, 1589])
  assert.deepEqual(bySp.fetched, [1588, 1589])

  const byTitle = await run('罪恶王冠 失落的圣诞节')
  assert.deepEqual(byTitle.result.items.map(({ seasonId }) => seasonId), [1588, 3781])
  assert.deepEqual(byTitle.fetched, [1588, 3781, 1589])

  const directExtra = { seasonId: 3781, title: ova.title }
  const directFetched = []
  const direct = await searchBiliCatalog('罪恶王冠 失落的圣诞节', async () => [directExtra], async (id) => {
    directFetched.push(id)
    return id === 3781 ? { item: ova, related } : { item: sp }
  })
  assert.deepEqual(direct.items, [{ ...ova }])
  assert.deepEqual(directFetched, [3781, 1589])
})

test('纯主体查询不读取系列详情，避免无条件增加网络请求', async (t) => {
  const root = { seasonId: 1588, title: '示例系列', standalone: false }
  const search = t.mock.fn(async () => [root])
  const details = t.mock.fn(async () => assert.fail('纯主体查询不应读取详情'))
  const result = await searchBiliCatalog('示例系列', search, details)
  assert.deepEqual(result.items, [root])
  assert.equal(search.mock.callCount(), 1)
  assert.equal(details.mock.callCount(), 0)
})

test('同会话冷搜索共享签名前置请求，关键词和其他会话独立', async (t) => {
  const cases = new Map([
    ['银河邮局', [101, '']], ['星空档案', [102, '']], ['未来信箱', [103, '']],
    ['星河特快', [104, 'test-session-a']], ['月球来客', [105, 'test-session-a']],
    ['木星快车', [106, 'test-session-b']],
  ])
  const flaky = new Map([['落雪车站', [107, 'test-session-c']], ['薄荷电话', [108, 'test-session-c']]])
  const env = ['ANIME_LOG_BGM_CATALOG', 'ANIME_LOG_PUBLIC_TRIAL', 'ANIME_LOG_BGM_API',
    'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']
  const previous = new Map(env.map((key) => [key, process.env[key]]))
  for (const key of env) delete process.env[key]
  t.after(() => {
    for (const [key, value] of previous) if (value !== undefined) process.env[key] = value
  })
  const listen = http.Server.prototype.listen
  let app
  t.mock.method(http.Server.prototype, 'listen', function (_port, _host, callback) {
    app = this
    return listen.call(this, 0, '127.0.0.1', callback)
  })
  const realFetch = globalThis.fetch
  const navSessions = [], searchTerms = []
  let gate, remaining, failNextNav = false
  let home = 0
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.hostname === 'www.bilibili.com') {
      home++
      return new Response(null)
    }
    assert.equal(url.hostname, 'api.bilibili.com')
    const session = options.headers.Cookie.match(/SESSDATA=([^;]+)/)?.[1] ?? ''
    if (url.pathname === '/x/web-interface/nav') {
      navSessions.push(session)
      const failed = failNextNav
      failNextNav = false
      await gate.promise
      if (failed) throw new Error('nav 暂时不可用')
      return Response.json({ data: { wbi_img: {
        img_url: 'https://fixture.invalid/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png',
        sub_url: 'https://fixture.invalid/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png',
      } } })
    }
    assert.equal(url.pathname, '/x/web-interface/wbi/search/type')
    const keyword = url.searchParams.get('keyword')
    const [id, expectedSession] = cases.get(keyword) ?? flaky.get(keyword)
    assert.equal(session, expectedSession)
    searchTerms.push(keyword)
    return Response.json({ code: 0, data: { result: [{ season_id: id, title: keyword }] } })
  })
  await import('./index.mjs')
  t.after(() => new Promise((resolve) => app.close(resolve)))
  if (!app.listening) await once(app, 'listening')
  app.prependListener('request', () => {
    if (--remaining === 0) setImmediate(gate.resolve)
  })
  const batch = (queries) => {
    gate = Promise.withResolvers()
    remaining = queries.size
    return Promise.all([...queries].map(([keyword, [, session]]) =>
      realFetch(`http://127.0.0.1:${app.address().port}/api/bili/search?kw=${encodeURIComponent(keyword)}`, {
        headers: { 'x-bili-session': session }, signal: AbortSignal.timeout(5000),
      })))
  }
  const results = await Promise.all((await batch(cases)).map(async (result) => {
    assert.equal(result.status, 200)
    const { items } = await result.json()
    return items.map(({ seasonId, title }) => [seasonId, title])
  }))
  assert.deepEqual(results, [...cases].map(([keyword, [id]]) => [[id, keyword]]))
  assert.deepEqual(searchTerms.sort(), [...cases.keys()].sort())
  assert.equal(home, 3)
  assert.deepEqual(navSessions.sort(), ['', 'test-session-a', 'test-session-b'])

  failNextNav = true
  const retry = await batch(flaky)
  assert.deepEqual(retry.map((result) => result.status).sort(), [200, 502])
  for (const [[keyword, [id]], result] of [...flaky].map((entry, index) => [entry, retry[index]])) {
    const body = await result.json()
    if (result.ok) assert.deepEqual(body.items.map((item) => [item.seasonId, item.title]), [[id, keyword]])
    else assert.match(body.error, /nav 暂时不可用/)
  }
  assert.equal(home, 5)
  assert.deepEqual(navSessions.slice(3), ['test-session-c', 'test-session-c'])
  assert.equal(searchTerms.length, 7)
})
