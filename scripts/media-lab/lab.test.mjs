import test from 'node:test'
import assert from 'node:assert/strict'
import { cases, probes } from './cases.mjs'
import { replay, summarize, rankCandidates, landing } from './replay.mjs'
import { check, runChecks } from './probe.mjs'
import { scoreSet, validateSet, splitTasks, taskDigest } from './blind.mjs'

const rows = replay()
const get = id => rows.find(r => r.id === id)
test('48 个开发回归词：首查、重试、人工阅读补充与别名分列', () => {
  assert.equal(rows.length, 48)
  assert.equal(rows.filter(r => r.bg === 'ok').length, 37)
  assert.equal(rows.filter(r => r.retry === 'ok').length, 10)
  assert.deepEqual(summarize(rows).slice(0, 6).map(m => [m.样本, m.首查人工, m.含复测人工, m.实验首查前五, m.实验含复测前五]), [
    [6, 6, 6, 6, 6], [6, 6, 6, 6, 6], [6, 3, 6, 3, 6], [6, 4, 5, 3, 3], [12, 11, 11, 9, 9], [12, 11, 11, 11, 11],
  ])
  assert.equal(get(31).firstRank, null)
  assert.equal(get(31).aliasCheck.rank, 1)
  assert(get(37).bookManual && !get(37).firstRank)
  assert(get(14).retryRank && !get(14).firstRank)
})
test('旧爱奇艺解析器逐条对照，17 条原始目标、9 条保留；评分不是集数', () => {
  assert.equal(rows.filter(r => r.iqRank).length, 17)
  assert.equal(rows.filter(r => r.kept).length, 9)
  for (const r of rows.slice(0, 24)) assert.equal(r.kept, cases[r.id - 1].kept, r.query)
  assert.deepEqual(get(1).firstResults.map(x => x.title), ['流浪地球2', '流浪地球2'])
  assert(get(6).firstResults.every(x => x.title === '年会不能停！' && !('totalEps' in x)))
  assert.equal(get(1).landing.state, 'missing')
  assert.equal(get(3).iqOnlyRank, null)
})
test('系列不等于同季，拒绝片花、衍生同名、资料类型冲突和同 ID 重复', () => {
  const bg = { items: [['1', '海风 第一季', '华语剧'], ['2', '海风 第二季', '华语剧'], ['2', '海风 第二季', '华语剧'], ['3', '海风 第二季', '漫画']] }
  const iq = { templates: [{ rank: 1, template: 108, albumInfo: { title: '海风 第二季', channel: '电视剧,2', qipuId: '5' } }] }
  assert.deepEqual(rankCandidates('电视剧', '海风第二季', bg, iq).map(x => x.ref), ['bgm:subject:2'])
  assert.equal(rankCandidates('电视剧', '海风', bg, iq).length, 2)
  assert.equal(rankCandidates('纪录片', '海风', bg, iq).length, 0)
  assert(get(15).firstResults.every(x => x.title !== '向往的生活'))
  assert.equal(get(39).firstResults[0].ref, 'bgm:subject:483797')
  assert.equal(get(25).firstResults[0].ref, 'bgm:subject:9585')
  assert.notEqual(get(7).firstResults[0].ref, get(25).firstResults[0].ref)
})
test('落点只对照既有证据：不把资料、未知、先导片或换页当正片', () => {
  const states = rows.filter(r => r.landing).map(r => r.landing.state)
  assert.deepEqual(['A', 'B', 'reject', 'unknown', 'missing'].map(s => states.filter(t => t === s).length), [3, 1, 1, 7, 5])
  assert.equal(get(17).landing.state, 'reject')
  assert.equal(get(8).landing.state, 'A')
  const c = { qipuId: '2871452922685814', siteId: 'qq', title: '三体', pageUrl: 'https://v.qq.com/x/cover/mzc002007knmh3g/i0045u918s5.html' }
  assert.equal(landing('动画', c).state, 'conflict')
  assert.equal(landing('电视剧', { ...c, siteId: 'other' }).state, 'conflict')
  for (const pageUrl of [c.pageUrl + '?next=a', c.pageUrl.replace('v.qq.com', 'v.qq.com.example.org'), 'file:///test']) {
    assert.equal(landing('电视剧', { ...c, pageUrl }).state, 'conflict')
  }
})
test('公开抽测不传目标答案、登录信息或用户记录；只认稳定 ID，空页与失败分开', async () => {
  let init
  const response = await check(probes[0], async (url, options) => {
    init = options
    assert.equal(url, 'https://api.bgm.tv/v0/search/subjects?limit=10')
    return Response.json({ data: [{ id: 1, type: 6, name: '流浪地球2' }, { id: 320871, type: 6, name: '流浪地球2' }] })
  })
  assert.equal(response.rank, 2)
  assert.deepEqual(JSON.parse(init.body), { keyword: '流浪地球2', filter: { type: [2, 6], nsfw: false } })
  assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'manual')
  for (const [body, state] of [['<html>安全验证</html>', 'blocked'], ['{}', 'invalid'], ['{"code":403,"data":[]}', 'invalid'], ['{"data":[{}]}', 'invalid'], ['{"data":[]}', 'empty']]) {
    assert.equal((await check(probes[1], async () => new Response(body))).state, state)
  }
  assert.equal((await check(probes[2], async () => new Response('', { status: 429 }))).state, 'blocked')
})
test('遇验证或连续两次超时即停止；未发出的请求不是空结果', async () => {
  for (const [state, expected] of [['blocked', 1], ['invalid', 1], ['timeout', 2]]) {
    let calls = 0
    const results = await runChecks(async p => { calls++; return { ...p, state } }, async () => {})
    assert.equal(calls, expected)
    assert.equal(results.filter(r => r.state === 'not-run').length, 7 - expected)
  }
})
// 只为校验计分边界构造虚拟值，不属于产品样本，也不计入盲测进度。
const labels = Array.from({ length: 100 }, (_, i) => ({ id: `a${i}`, kind: '电影', query: `测试${i}`, target: `独立目标${i}`,
  evidence: '离线合成', expected: [`bgm:subject:${99000000 + i}`], group: i < 25 ? '长尾' : i < 50 ? '热门' : i < 70 ? '近期' : i < 85 ? '版本' : '别名' }))
const { digest } = validateSet(labels)
test('留出词、别名、已用目标、重复样本、跨类或配额错误会被拒绝', () => {
  for (const patch of [{ query: '流浪地球２' }, { expected: ['bgm:subject:311'] }, { expected: ['iqiyi:card:264500200'] },
    { id: 'a1' }, { target: '独立目标1' }, { query:'https://example.org' }, { expected:['wikidata:item:Q55694571'] }, { expected:['wikidata:item:Q22099476'] }, { expected:['wikidata:item:Q13417189'] }, { query: '测 试1' }, { kind: '漫画' }, { group: '版本' }, { evidence: '' }]) {
    assert.throws(() => validateSet([{ ...labels[0], ...patch }, ...labels.slice(1)]))
  }
  assert.throws(() => validateSet(labels.map(r => ({ ...r, kind: '漫画', query: r.id === 'a0' ? 'ONE PIECE' : r.query }))), /开发词/)
})
test('匿名执行端只拿编号、原词和类别，不得携带目标、证据、分层或预期标识', () => {
  const tasks = splitTasks(labels)
  assert.equal(tasks.digest, digest)
  assert.deepEqual(tasks.jobs, labels.map(({ id, kind, query }) => ({id,kind,query})))
})
test('前五只算最终排序；缺测和重试不可刷分，长尾独立判定', () => {
  const results = labels.map(r => ({ id: r.id, state: 'ok', results: r.expected }))
  const score = rows => scoreSet(labels, { digest, rows })
  const miss = (i, count) => { for (const row of results.slice(i, i + count)) { row.state = 'timeout'; row.results = [] } }
  miss(0, 5); miss(25, 5)
  assert.equal(score(results).recallOnly, true)
  assert.equal(score(results.slice(1)).recallOnly, false)
  assert.throws(() => score([...results, results[0]]), /重复/)
  assert.throws(() => score([{ id: 'a0', state: 'ok', results: Array(2).fill(labels[0].expected[0]) }]), /状态与结果/)
  assert.throws(() => scoreSet(labels, { digest: 'changed', rows: results }), /指纹/)
  assert.throws(() => scoreSet(labels, { digest, client:'desktop', jobsDigest:'changed', rows: results }), /执行词表/)
  results[25] = { id: 'a25', state: 'ok', results: labels[25].expected }
  results[5].results = [...labels.slice(10, 15).map(r => r.expected[0]), ...labels[5].expected]
  assert.deepEqual([score(results).top5, score(results).longTail, score(results).recallOnly], [90, 19, false])
})

test('盲测：候选可验结构，不能拆词或计分；结构指纹本身不是独立复核', () => {
  const pending = [{ ...labels[0], evidence: '离线合成；待独立复核' }, ...labels.slice(1)]
  const checked = validateSet(pending)
  assert.throws(() => splitTasks(pending), /候选/)
  assert.throws(() => scoreSet(pending, { digest: checked.digest, rows: [] }), /候选/)
  assert.throws(() => splitTasks(labels, digest), /独立复核/)
  assert.throws(() => scoreSet(labels, { digest, rows: [] }, digest), /独立复核/)
})

test('盲测：仅接受本类规范来源 ID；可匹配第二个预标 ID，不能跨源借用同号或复用其他目标', () => {
  const withRefs = (...refs) => [{ ...labels[0], expected: [...labels[0].expected, ...refs] }, ...labels.slice(1)]
  for (const ref of ['test:work:1', 'bgm:card:1', 'BGM:subject:311', 'bgm:subject:0311', 'wikidata:item:q123',
    'wikidata:item:Q0', 'wikipedia:item:Q123', 'tvmaze:show:1', 'openlibrary:work:OL123W', 'weread:book:1']) {
    assert.throws(() => validateSet(withRefs(ref)), /来源:对象:ID/)
  }
  for (const ref of ['bgm:subject:311', labels[0].expected[0], labels[1].expected[0]]) {
    assert.throws(() => validateSet(withRefs(ref)), /开发目标或重复来源/)
  }
  const multiple = withRefs('wikidata:item:Q99000000')
  const score = ref => scoreSet(multiple, { digest: validateSet(multiple).digest, rows: [{ id: 'a0', state: 'ok', results: [ref] }] })
  assert.equal(score('wikidata:item:Q99000000').top5, 1)
  assert.equal(score('iqiyi:card:99000000').top5, 0)
  assert.throws(() => score('test:work:1'), /引用不合法/)
})

test('盲测：手工记录仅作诊断，缺测仍算未命中，拒绝换词、错类、乱序和重试回填', () => {
  const rows = labels.slice(1, 3).map(({ id, kind, query, expected }) => ({ id, kind, query, state: 'ok', results: expected }))
  const score = patch => scoreSet(labels, { digest, rows, ...patch })
  assert.equal(score().diagnosticOnly, true)
  assert.equal(score().missing, 98)
  assert.throws(() => score({ rows: rows.toReversed() }), /顺序/)
  assert.throws(() => score({ jobsDigest: '' }), /执行词表/)
  assert.throws(() => score({ retries: rows }), /重试/)
  for (const patch of [{ attempt: 2 }, { retry: true }, { query: '换词' }, { kind: '漫画' }]) {
    assert.throws(() => score({ rows: [{ ...rows[0], ...patch }] }), /重试|原词|品类/)
  }
})

test('盲测：锁定指纹绑定每条复核和可接受 ID，首查须逐行对齐匿名任务并保留逐卡来源', () => {
  // 全部为内存中的合成夹具，不读取候选答案、不生成标注或任务文件。
  const input = labels.map(r => ({ ...r, independentReview: `仅单元测试-${r.id}` }))
  const lock = validateSet(input).digest
  const { jobs } = splitTasks(input, lock)
  assert.deepEqual(jobs, labels.map(({ id, kind, query }) => ({ id, kind, query })))
  const run = { digest: lock, jobsDigest: taskDigest(jobs), client: 'desktop', platform: 'win32', platforms: false,
    bgmMirror: false, selected: ['bgm'], started: '2026-01-01T00:00:00.000Z', stopped: false,
    rows: jobs.map(({ id, kind }, i) => ({ id, kind, state: 'ok', states: { bgm: 'ok' }, results: input[i].expected,
      resultSources: { [input[i].expected[0]]: 'bgm' }, ms: 10, firstCandidateMs: 5, reviewOnly: [] })) }
  const score = report => scoreSet(input, report, lock)
  assert.equal(score(run).recallOnly, true)
  assert.equal(score({ ...run, rows: run.rows.slice(0, 99) }).recallOnly, false)
  for (const patch of [{ independentReview: '改过的编号' }, { expected: ['iqiyi:card:99000000'] }]) {
    const changed = [{ ...input[0], ...patch }, ...input.slice(1)]
    assert.throws(() => splitTasks(changed, lock), /锁定/)
    assert.throws(() => scoreSet(changed, { ...run, digest: validateSet(changed).digest }, lock), /锁定/)
  }
  assert.throws(() => score({ digest: lock, rows: [] }), /原始首查/)
  assert.throws(() => score({ ...run, jobsDigest: taskDigest(jobs.toReversed()) }), /执行词表/)
  assert.throws(() => score({ ...run, rows: run.rows.slice(1) }), /顺序/)
  assert.throws(() => score({ ...run, retries: [] }), /重试/)
  assert.throws(() => score({ ...run, selected: ['bgm', 'openlibrary'] }), /不支持/)
  const first = patch => score({ ...run, rows: [{ ...run.rows[0], ...patch }, ...run.rows.slice(1)] })
  assert.throws(() => first({ kind: '小说' }), /品类/)
  assert.throws(() => first({ attempt: 2 }), /重试/)
  assert.throws(() => first({ reviewOnly: ['openlibrary:work:OL123W'] }), /待核对/)
  assert.throws(() => first({ resultSources: { [input[0].expected[0]]: null } }), /来源/)
  assert.throws(() => first({ states: { bgm: 'timeout' } }), /未返回/)
  assert.throws(() => first({ state: 'blocked', states: { bgm: 'blocked' }, results: [], resultSources: {}, firstCandidateMs: null }), /回填/)
})

import { extractMedia } from '../import-media-catalog.mjs'
test('用户本地归档独立提取六类标题、别名、作者；不混入动画 TV、成人条目和简介',()=>{
  const raw = {id:21,name:'藍天',infobox:'|别名 = {\n[蔚蓝天空]\n}\n|作者 = 测试作者',summary:'不读取简介'}
  for (const [type,platform,kind,tags] of [[1,1001,'manga'],[1,1002,'novel'],[2,3,'movie'],[6,6002,'movie'],[6,6001,'series'],[6,6004,'variety'],[6,3,'documentary',['纪录片']]]) {
    const row=extractMedia({...raw,type,platform,tags})
    assert.equal(row.kind,kind);assert.ok(row.aliases.includes('蔚蓝天空'));assert.ok(row.aliases.includes('蓝天'))
    assert.equal(row.summary,undefined)
    if(type===1) assert.equal(row.author,'测试作者')
  }
  assert.equal(extractMedia({...raw,type:2,platform:1}),undefined)
  assert.equal(extractMedia({...raw,type:1,platform:1001,nsfw:true}),undefined)
})
