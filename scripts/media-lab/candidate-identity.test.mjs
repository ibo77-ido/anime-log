import test from 'node:test'
import assert from 'node:assert/strict'
import { auditRow, runAudit } from './audit-candidate-identities.mjs'

// 全部使用内存样本。不要依赖 logs/ 是否存在，也不调用真实站点或写日志。
const row = { id: 'sample', query: '同名', target: '待核对', expected: ['wikidata:item:Q123'] }
const siteWarning = '缺中文维基百科站点链接'
const claim = (property, id, rank = 'normal') => ({ rank, mainsnak: {
  property, snaktype: 'value', datatype: 'wikibase-item', datavalue: { type: 'wikibase-entityid', value: { id } },
} })
function entity(description, p31 = [], p136 = []) {
  return { id: 'Q123', descriptions: { en: { value: description } }, sitelinks: { zhwiki: { title: '同名' } },
    claims: { P31: p31.map(id => claim('P31', id)), P136: p136.map(id => claim('P136', id)) } }
}
function check(kind, expected, ...args) {
  const result = auditRow(row, kind, entity(...args))
  assert.equal(result.pass, expected, `${kind} ${args.join(' ')}：${result.reasons}`)
  assert.equal(result.reasons.length === 0, expected)
}

test('非作品实体的 P31 优先，即使描述或体裁是正向证据', () => {
  for (const type of ['Q5', 'Q4167410', 'Q13406463', 'Q4167836', 'Q43229', 'Q95074']) {
    check('纪录片', false, 'documentary film', ['Q11424', type], ['Q93204'])
  }
  check('综艺', false, '电视台 / East German radio and TV broadcaster', ['Q15416', 'Q1616075'], ['Q336181'])
  check('小说', false, 'Japanese light novel magazine', ['Q41298'])
  check('电影', false, 'American film director')
  check('电影', true, '2015 wuxia film by Taiwanese filmmaker Hou Hsiao-Hsien', ['Q11424'])
  check('电影', true, '2025年中国大陆动画电影', ['Q202866'])
})

test('综艺：泛电视节目、电视剧、新闻、纪录片和节目模式不是综艺证明', () => {
  for (const desc of ['电视节目', '電視節目系列', 'TV show', 'television series', '2007年中国大陆电视剧']) {
    check('综艺', false, desc, ['Q15416'])
  }
  check('综艺', false, '电视节目', ['Q15416', 'Q1358344'])
  check('综艺', false, 'TBS series documentary program', ['Q15416'], ['Q7603925'])
  check('综艺', false, 'TV show format', ['Q15416', 'Q196600'], ['Q846662'])
  check('综艺', false, '综艺节目 / 电影', ['Q15416', 'Q11424'])
  check('综艺', true, '中国大陆电视节目', ['Q15416', 'Q336181'])
  check('综艺', true, 'television series', ['Q5398426'], ['Q182415'])
  check('综艺', true, '', ['Q15416'], ['Q336181'])
  for (const desc of ['台灣綜藝節目', 'Chinese television game show', 'American reality television series', 'talent show']) {
    check('综艺', true, desc, ['Q15416'])
  }
})

test('电视剧：泛系列与真人、纪实、新闻、动画和跨媒介证据冲突时不能放行', () => {
  for (const desc of ['American reality television series', '日本實境秀系列 / TV series', 'documentary TV series',
    'television newsmagazine / television series', 'TV series and film franchise', '动画电视剧', 'manga and TV series',
    'series of films / TV series', 'TV series and video game', 'television program']) {
    check('电视剧', false, desc, ['Q5398426'])
  }
  for (const id of ['Q182415', 'Q3421644', 'Q622812', 'Q846662', 'Q336181', 'Q93204', 'Q7603925', 'Q1962634']) {
    check('电视剧', false, 'television series', ['Q5398426'], [id])
  }
  for (const id of ['Q1358344', 'Q11424', 'Q506240', 'Q24856', 'Q21198342', 'Q8261', 'Q63952888']) {
    check('电视剧', false, '电视剧', ['Q5398426', id])
  }
  for (const desc of ['2022 Chinese drama', 'Japanese television drama', 'American sitcom', '中国大陆电视剧', '臺灣電視連續劇']) {
    check('电视剧', true, desc, ['Q5398426'])
  }
})

test('纪录片：缺中文站只记警告；电影和纪实系列可入，真人秀或孤立体裁不能直接通过', () => {
  const item = entity('2022 film directed by Shaunak Sen', ['Q11424'], ['Q93204'])
  delete item.sitelinks
  const actual = auditRow(row, '纪录片', item)
  assert.equal(actual.pass, true)
  assert.deepEqual(actual.reasons, [])
  assert.deepEqual(actual.warnings, [siteWarning])
  check('纪录片', true, 'short film', ['Q24862'], ['Q93204'])
  check('纪录片', true, 'television series', ['Q5398426'], ['Q7603925'])
  check('纪录片', false, 'reality television series', ['Q5398426'], ['Q93204'])
  check('纪录片', false, 'unknown', [], ['Q93204'])
  check('电影', false, 'documentary film', ['Q11424'], ['Q93204'])
})

test('graphic novel 属漫画，普通小说与视觉小说不混入；双媒介仍需复核', () => {
  for (const desc of ['2023 graphic novel', 'Graphic Novels', 'graphic-novel series', '圖像小說', '图像小说']) {
    check('小说', false, desc)
    check('漫画', true, desc)
  }
  check('漫画', true, '2022 graphic memoir by Kate Beaton', ['Q7725634', 'Q725377'])
  check('小说', false, 'First story of the series', ['Q725377'])
  check('小说', true, 'Japanese light novel series', ['Q104213567'])
  check('漫画', true, '日本系列漫畫', ['Q21198342'])
  for (const kind of ['小说', '漫画']) {
    check(kind, false, 'visual novel')
    check(kind, false, 'novel and graphic novel')
    check(kind, false, 'Japanese light novel and manga series', ['Q21198342', 'Q104213567'])
    check(kind, false, '日本系列漫畫 / television series', ['Q21198342'])
  }
})

test('仅采纳有效的同属性实体声明，去重且不以失效声明作正证或反证', () => {
  const bad = claim('P136', 'Q336181')
  const item = entity('电视节目', ['Q15416'])
  item.claims.P136 = [null, {}, claim('P136', 'Q336181', 'deprecated'), claim('P31', 'Q336181'),
    claim('P136', 'Q0'), claim('P136', 'q336181'), claim('P136', 'Q336181x'),
    ...['P582', 'P518', 'P1545'].map(key => ({ ...bad, qualifiers: { [key]: [{}] } })),
    ...[{ snaktype: 'novalue' }, { snaktype: 'somevalue' }, { datatype: 'string' }, { datavalue: null },
      { datavalue: { value: { id: 'Q336181', 'entity-type': 'property' } } }]
      .map(patch => ({ ...bad, mainsnak: { ...bad.mainsnak, ...patch } }))]
  item.claims.P31.push(claim('P31', 'Q5', 'deprecated'))
  const before = auditRow(row, '综艺', item)
  assert.deepEqual(before.p31, ['Q15416'])
  assert.deepEqual(before.p136, [])
  assert.equal(before.pass, false)
  item.claims.P136.push(claim('P136', 'Q336181', 'preferred'), bad)
  const after = auditRow(row, '综艺', item)
  assert.deepEqual(after.p136, ['Q336181'])
  assert.equal(after.pass, true)
})

test('旧日志可独立或对照候选离线重判，不复制历史结论或改写原始对象', () => {
  const old = { id: 'doc003', query: '生生相息', target: 'All That Breathes', qid: 'Q111662938',
    description: '2022 film directed by Shaunak Sen', p31: ['Q11424'], p136: ['Q93204'], pass: false, reasons: [siteWarning] }
  const copy = structuredClone(old)
  const result = auditRow(old, '纪录片')
  assert.equal(result.pass, true)
  assert.deepEqual(result.warnings, [siteWarning])
  assert.deepEqual(result.reasons, [])
  assert.equal(result.qid, old.qid)
  assert.deepEqual(auditRow(result, '纪录片'), result)
  assert.deepEqual(auditRow({ ...old, expected: [`wikidata:item:${old.qid}`] }, '纪录片', old), result)
  assert.deepEqual(old, copy)
  const person = { ...old, id: 'doc046', qid: 'Q882', description: 'English actor and filmmaker', p31: ['Q5'], pass: true, reasons: [] }
  assert.equal(auditRow(person, '纪录片').pass, false)
  assert.equal(auditRow({ ...old, reasons: ['条目未返回'] }, '纪录片').pass, false)
  assert.equal(auditRow(row, '纪录片', old).pass, false)
})

test('缺失、无效或与候选 ID 不符的实体不能通过', () => {
  const film = entity('feature film', ['Q11424'])
  for (const item of [null, undefined, { ...film, missing: '' }, { ...film, invalid: '' }, { ...film, id: 'Q456' }]) {
    assert.equal(auditRow(row, '电影', item).pass, false)
  }
  assert.equal(auditRow(row, '不存在', film).pass, false)
})

function memoryIO(size) {
  const events = []
  const labels = Array.from({ length: size }, (_, i) => ({ ...row, id: `r${i}`, expected: [`wikidata:item:Q${i + 1}`] }))
  return { events, io: {
    async readFile(path) { events.push(['read', path.pathname]); return JSON.stringify(labels) },
    async mkdir(path, options) { events.push(['mkdir', path.pathname, options]) },
    async writeFile(path, text) { events.push(['write', path.pathname, JSON.parse(text)]) },
  } }
}

test('原 CLI 中英文筛选和无参数调用：分批、递归建目录，沿用日志名与统计字段', async () => {
  const request = async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal)
    const ids = new URL(url).searchParams.get('ids').split('|')
    assert.ok(ids.length <= 50)
    return Response.json({ success: 1, entities: Object.fromEntries(ids.map(id => [id, { ...entity('综艺节目'), id }])) })
  }
  for (const only of ['综艺', 'variety', undefined]) {
    const { io, events } = memoryIO(51)
    const waits = []
    await runAudit(only, { io, request, wait: ms => waits.push(ms) })
    const count = only ? 1 : 6
    assert.equal(events.length, count * 3)
    assert.deepEqual(waits, Array(count * 2 - 1).fill(2200))
    const i = only ? 0 : 6
    assert.match(events[i][1], /\/docs\/media-evaluation\/variety\.candidate\.json$/)
    assert.equal(events[i + 1][0], 'mkdir')
    assert.match(events[i + 1][1], /\/logs\/media-lab\/$/)
    assert.deepEqual(events[i + 1][2], { recursive: true })
    assert.match(events[i + 2][1], /\/logs\/media-lab\/variety\.candidate-identity-audit\.json$/)
    const { rows, ...report } = events[i + 2][2]
    assert.deepEqual(report, { kind: '综艺', file: 'variety.candidate.json', checked: 51, pass: 51, review: 0 })
    assert.equal(rows.length, 51)
    if (!only) assert.match(events[2][1], /\/film\.draft-identity-audit\.json$/)
  }
})

test('超时、限流和不完整返回立即停止：不重试、不进入下一类别、不覆盖该类旧日志', async () => {
  for (const [reply, message] of [
    [() => new Response(null, { status: 429, headers: { 'Retry-After': '120' } }), /429/],
    [() => new Response(null, { status: 503 }), /503/],
    [() => Response.json({ error: { code: 'ratelimited' } }), /ratelimited/],
    [() => Response.json({ errors: [{ code: 'maxlag' }] }), /maxlag/],
    [() => { throw new DOMException('timeout', 'TimeoutError') }, /超时/],
    [() => Response.json({ success: 1, entities: {} }), /不完整/],
  ]) {
    const { io, events } = memoryIO(101)
    let calls = 0
    const request = async (url, { signal }) => {
      assert.ok(signal instanceof AbortSignal)
      calls++
      if (calls > 1) return reply()
      const ids = new URL(url).searchParams.get('ids').split('|')
      return Response.json({ success: 1, entities: Object.fromEntries(ids.map(id => [id, { id }])) })
    }
    await assert.rejects(runAudit(undefined, { io, request, wait: () => {} }), message)
    assert.equal(calls, 2)
    assert.deepEqual(events.map(([op]) => op), ['read'])
  }
})
