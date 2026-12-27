import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { splitTasks, taskDigest } from './blind.mjs'
import { scoreFailover } from './failover.mjs'
import { captureSearch, probeOutcome } from './probe-ui.mjs'

// 仅检验计分器，不读候选池或站点数据，所有身份和报告均为合成。
const prefix = { bgm: 'bgm:subject:', iqiyi: 'iqiyi:card:', tvmaze: 'tvmaze:show:',
  wikidata: 'wikidata:item:Q', wikipedia: 'wikidata:item:Q' }
const ref = (source, i) => prefix[source] + (88000000 + i)
function fixture({ kind = '电影', client = 'desktop', primary = 'bgm', backups = ['wikidata'], bgmMirror = false, attributed = false } = {}) {
  const sources = [primary, ...backups]
  const labels = Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, kind, query: `合成词${i}`, target: `虚构目标${i}`,
    evidence: '离线合成', group: i < 25 ? '热门' : i < 45 ? '近期' : i < 60 ? '别名' : i < 75 ? '版本' : '长尾',
    expected: [...new Set(sources.map(s => ref(s, i)))] }))
  const { digest, jobs } = splitTasks(labels)
  const report = (started, selected, hits) => ({ started, platform: 'win32', client, selected, bgmMirror: bgmMirror && selected.includes('bgm'),
    platforms: false, digest, jobsDigest: taskDigest(jobs), stopped: false,
    rows: jobs.map(({ id, kind }, i) => ({ id, kind, state: i < hits ? 'ok' : 'empty',
      states: Object.fromEntries(selected.map((s, n) => [s, !n && i < hits ? 'ok' : 'empty'])),
      ms: 200, firstCandidateMs: i < hits ? 120 : null, results: i < hits ? [ref(selected[0], i)] : [], reviewOnly: [],
      ...(attributed && { resultSources: i < hits ? { [ref(selected[0], i)]: selected[0] } : {} }) })) })
  return { labels, primary, baseline: report('2026-01-01T10:00:00.000Z', sources, 100),
    failover: report('2026-01-01T10:10:00.000Z', backups, 80) }
}
const score = ({ labels, baseline, failover, primary }) => scoreFailover(labels, baseline, failover, primary)
const sample = fixture()
function reject(change, reason, input = sample) {
  const copy = structuredClone(input)
  change(copy)
  assert.throws(() => score(copy), reason)
}

test('同批 80/100 可过断源线；前五之外不算，79/100 不过；不改动原报告', () => {
  const input = structuredClone(sample)
  const row = input.failover.rows[79]
  row.results.unshift(...[101, 102, 103, 104].map(i => ref('wikidata', i)))
  const before = structuredClone(input)
  const result = score(input)
  assert.deepEqual(input, before)
  assert.equal(result.baseline.recallOnly, true)
  assert.equal(result.baseline.top5, 100)
  assert.equal(result.failover.top5, 80)
  assert.equal(result.failover.longTail, 5)
  assert.equal(result.failoverOnly, true)
  row.results.unshift(ref('wikidata', 105))
  const under = score(input)
  assert.equal(under.failover.top5, 79)
  assert.equal(under.failoverOnly, false)
  assert.deepEqual(under.failover.misses, input.labels.slice(79).map(r => r.id))
})

test('正常召回另列；断源不按首查命中子集作分母，也不套用 90 与长尾门槛', () => {
  const input = structuredClone(sample)
  for (const row of input.baseline.rows.slice(0, 15)) row.results = [ref('bgm', 999)]
  const result = score(input)
  assert.equal(result.baseline.recallOnly, false)
  assert.equal(result.failoverOnly, true)
  assert.equal(result.total, 100)
  assert.equal(result.failover.top5, 80)
})

test('两份报告都要绑定冻结标注与匿名任务；两份一起替换词表或行顺序也不行', () => {
  reject(p => { p.labels[9].evidence = '更改依据' }, /标注集指纹/)
  reject(p => { p.baseline.digest = 'development-only' }, /标注集指纹/)
  reject(p => { p.failover.jobsDigest = '0'.repeat(64) }, /执行词表指纹/)
  reject(p => { p.baseline.jobsDigest = p.failover.jobsDigest = taskDigest(p.labels.toReversed()) }, /执行词表指纹/)
  reject(p => { p.baseline.rows.reverse(); p.failover.rows.reverse() }, /顺序/)
  reject(p => { p.failover.rows[0].kind = '小说' }, /品类/)
})

test('拒绝手工旧报告、缺字段、开发探针和重试回填；100 条中漏一条也不能过', () => {
  for (const side of ['baseline', 'failover']) {
    for (const key of ['started', 'client', 'platform', 'jobsDigest', 'bgmMirror', 'platforms', 'selected', 'stopped']) {
      reject(p => { delete p[side][key] }, /完整的 UI 原始报告/)
    }
    reject(p => { p[side].stopped = true }, /已停止/)
    reject(p => { p[side].platforms = true }, /开发探针/)
    reject(p => { p[side].rows.pop() }, /缺测/)
    reject(p => { p[side].rows.push(p[side].rows[0]) }, /重试/)
    reject(p => { p[side].rows[99] = p[side].rows[0] }, /重复首查/)
    reject(p => { p[side].rows[0].attempt = 2 }, /重试/)
    reject(p => { p[side].retries = [p[side].rows[0]] }, /重试/)
    reject(p => { delete p[side].rows[0].states }, /探针证据/)
    reject(p => { p[side].rows[0].expected = p.labels[0].expected }, /额外字段/)
  }
})

test('必须明确主源，断源只能去掉它，不得换源、加源、连带关源或重放首查', () => {
  reject(p => { delete p.primary }, /--primary/)
  reject(p => { p.primary = 'bgmMirror' }, /--primary/)
  reject(p => { p.primary = 'iqiyi' }, /主源/)
  reject(p => { p.primary = 'wikidata' }, /主源/)
  reject(p => { p.failover.selected = ['bgm', 'wikidata'] }, /主源/)
  reject(p => { p.failover.selected = ['iqiyi'] }, /主源/)
  reject(p => { p.failover.selected.push('iqiyi') }, /主源/)
  reject(p => { p.baseline.selected.push('iqiyi') }, /主源/)
  reject(p => { p.failover.selected = [] }, /来源为空/)
  reject(p => { p.baseline.selected.push('bgm') }, /重复/)
  reject(p => { p.failover.selected.push('wikidata') }, /重复/)
  reject(p => { p.failover.started = p.baseline.started }, /另一次运行/)
  reject(p => { p.failover.started = '2025-01-01T10:00:00.000Z' }, /另一次运行/)
  reject(p => { p.baseline.started = 'not-a-date' }, /启动时间/)
})

test('客户端、平台和留用来源的镜像必须一致；只认当前探针支持的端与品类组合', () => {
  reject(p => { p.failover.client = 'pwa' }, /客户端/)
  reject(p => { p.baseline.client = p.failover.client = 'android-pwa' }, /客户端/)
  reject(p => { p.failover.platform = 'linux' }, /平台/)
  reject(p => { p.failover.bgmMirror = true }, /镜像/)
  reject(p => { p.baseline.selected.push('tvmaze') }, /不支持/)
  reject(p => { p.baseline.selected.push('openlibrary') }, /不支持/, fixture({ kind: '漫画' }))
  reject(p => { p.baseline.selected.push('iqiyi') }, /不支持/, fixture({ kind: '小说' }))
  reject(p => { p.baseline.selected.push('iqiyi') }, /不支持/, fixture({ client: 'pwa' }))
  const mirror = fixture({ bgmMirror: true, attributed: true })
  const result = score(mirror)
  assert.equal(result.baseline.bgmMirror, true)
  assert.equal(result.failover.bgmMirror, false)
  assert.equal(result.failoverOnly, true)
  reject(p => { p.failover.selected.push('bgm') }, /主源/, mirror)
  reject(p => { p.failover.bgmMirror = true }, /镜像/, mirror)
  const pair = fixture({ primary: 'iqiyi', backups: ['bgm'], bgmMirror: true })
  assert.equal(score(pair).failoverOnly, true)
  reject(p => { p.failover.bgmMirror = false }, /镜像/, pair)
  reject(p => { p.baseline.bgmMirror = false }, /镜像/, pair)
  for (const kind of ['电视剧', '综艺', '纪录片']) {
    assert.equal(score(fixture({ kind, client: 'pwa', backups: ['tvmaze'] })).failoverOnly, true)
  }
})

test('逐行来源与状态必须真实对应，整列查泄漏，不只查计分的前五', () => {
  reject(p => { delete p.baseline.rows[99].states.bgm }, /执行来源/)
  reject(p => { p.failover.rows[99].states.bgm = 'empty' }, /执行来源/)
  reject(p => { p.failover.rows[0].states.wikidata = 'empty' }, /逐源状态/)
  reject(p => { p.baseline.rows[0].states.wikidata = 'unknown' }, /异常来源/)
  reject(p => { p.failover.rows[99].states.wikidata = 'pending' }, /异常来源/)
  reject(p => { p.baseline.rows[0].results.push(ref('wikidata', 0)) }, /未返回/)
  reject(p => { p.failover.rows[0].results = [...[1, 2, 3, 4, 5].map(i => ref('wikidata', i)), ref('bgm', 0)] }, /主源/)
  for (const extra of [ref('iqiyi', 1), 'wikidata:item:123', 'wikidata:card:Q1', 'bgmMirror:subject:8', 'unknown:item:8']) {
    reject(p => { p.failover.rows[0].results.push(extra) }, /未选|引用不合法/)
  }
  reject(p => { p.baseline.rows[0].results.push(ref('iqiyi', 1)) }, /未选/)
  reject(p => { p.failover.rows[0].reviewOnly.push(ref('bgm', 0)) }, /待核对/)
  reject(p => { p.failover.rows[0].firstCandidateMs = 250 }, /耗时/)
  reject(p => { p.failover.rows[99].firstCandidateMs = 1 }, /耗时/)
  reject(p => { p.failover.rows[1].state = 'empty' }, /状态与结果/)
  reject(p => { p.baseline.rows[2].results.push(ref('bgm', 2)) }, /状态与结果/)
})

test('中文维基百科使用规范 QID；两维基入口不能用无法区分的 QID 互证断源', () => {
  const pair = fixture({ client: 'pwa', kind: '漫画', backups: ['wikipedia', 'wikidata'] })
  assert.equal(score(pair).failoverOnly, true)
  assert.equal(score(fixture({ kind: '小说', backups: ['wikipedia'] })).failoverOnly, true)
  reject(p => { p.failover.rows[0].results = ['wikipedia:item:Q1'] }, /引用不合法/, pair)
  for (const [primary, other] of [['wikidata', 'wikipedia'], ['wikipedia', 'wikidata']]) {
    assert.throws(() => score(fixture({ primary, backups: [other] })), /无法区分/)
    assert.equal(score(fixture({ primary, backups: ['bgm'] })).failoverOnly, true)
  }
})

test('命令行不能省略或重复 --primary；不接受远程路径', () => {
  const script = fileURLToPath(new URL('./failover.mjs', import.meta.url))
  for (const args of [[], ['--primary', 'bgm', '--primary', 'iqiyi'], ['--primary', 'bgm', '--labels', 'https://invalid.example/a.json']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 2)
    assert.match(result.stderr, /--primary|本地 JSON/)
  }
})

test('首查主源超时及断源后单源失败不抹掉其他来源的命中，告警与计分分开', () => {
  for (const attributed of [false, true]) {
    const input = fixture({ backups: ['wikidata', 'iqiyi'], attributed })
    const first = input.baseline.rows[3]
    first.states.bgm = 'timeout'
    first.states.iqiyi = 'ok'
    first.results = [ref('iqiyi', 3)]
    if (attributed) first.resultSources = { [first.results[0]]: 'iqiyi' }
    input.failover.rows[0].states.iqiyi = 'network'
    input.failover.rows[2].states.iqiyi = 'http' // 第 2 行正常响应，连续故障清零
    const before = structuredClone(input)
    const result = score(input)
    assert.deepEqual(input, before)
    assert.equal(result.baseline.top5, 100)
    assert.equal(result.baseline.recallOnly, true)
    assert.equal(result.failover.top5, 80)
    assert.equal(result.failoverOnly, true)
    assert.deepEqual(result.baseline.sourceFailures, [{ id: 't3', source: 'bgm', state: 'timeout' }])
    assert.deepEqual(result.failover.sourceFailures, [
      { id: 't0', source: 'iqiyi', state: 'network' }, { id: 't2', source: 'iqiyi', state: 'http' },
    ])
    reject(p => { p.failover.rows.splice(0, 1) }, /缺测/, input)
    reject(p => { p.baseline.rows.push(p.baseline.rows[3]) }, /重试/, input)
    reject(p => { p.failover.rows[0].state = 'network' }, /状态与结果/, input)
  }
})

test('失败无结果照计未命中，不能抹成 empty；无结果使用 states 顺序中的首个故障', () => {
  const input = fixture({ backups: ['wikidata', 'iqiyi'], attributed: true })
  const row = input.failover.rows[79]
  Object.assign(row, { states: { iqiyi: 'http', wikidata: 'timeout' }, state: 'http', results: [], resultSources: {}, firstCandidateMs: null })
  const result = score(input)
  assert.equal(result.total, 100)
  assert.equal(result.failover.missing, 0)
  assert.equal(result.failover.top5, 79)
  assert.equal(result.failover.misses[0], row.id)
  assert.equal(result.failoverOnly, false)
  assert.deepEqual(result.failover.sourceFailures, [
    { id: 't79', source: 'iqiyi', state: 'http' }, { id: 't79', source: 'wikidata', state: 'timeout' },
  ])
  for (const state of ['empty', 'timeout']) reject(p => { p.failover.rows[79].state = state }, /首个故障/, input)
  reject(p => { p.failover.rows[79].states.iqiyi = 'empty' }, /首个故障/, input)
  reject(p => { p.failover.rows[79].attempt = 2 }, /重试/, input)
  const empty = input.failover.rows[99]
  empty.state = empty.states.iqiyi = 'network'
  assert.equal(score(input).failover.sourceFailures.length, 3)
})

test('照探针停测规则拒收停后续填、伪造结束和不完整批次，最后一行触发告警不丢成绩', () => {
  const input = fixture({ backups: ['wikidata', 'iqiyi'], attributed: true })
  for (const side of ['baseline', 'failover']) {
    for (const state of ['invalid', 'blocked']) {
      reject(p => { p[side].rows[3].states.iqiyi = state }, /已停止/, input)
      reject(p => { p[side].stopped = true; p[side].rows[3].states.iqiyi = state }, /已停止/, input)
    }
    reject(p => {
      p[side].rows[0].states.iqiyi = 'timeout'
      p[side].rows[1].states.iqiyi = 'http'
    }, /已停止/, input)
    reject(p => { p[side].stopped = true; p[side].rows.pop() }, /缺测/, input)
  }
  input.baseline.rows[99].states.iqiyi = 'blocked'
  input.baseline.stopped = true
  for (const i of [98, 99]) {
    const row = input.failover.rows[i]
    row.state = row.states.iqiyi = 'timeout'
  }
  input.failover.stopped = true
  const result = score(input)
  assert.equal(result.baseline.top5, 100)
  assert.equal(result.baseline.stopped, true)
  assert.equal(result.failover.sourceFailures.length, 2)
  assert.equal(result.failoverOnly, true)
  reject(p => { p.failover.stopped = false }, /停止标记/, input)
})

test('两个维基入口共用 QID 但按实际卡片归属核验；未选、断开及失败的来源均不得借用对方状态', () => {
  for (const [primary, other] of [['wikidata', 'wikipedia'], ['wikipedia', 'wikidata']]) {
    const input = fixture({ primary, backups: [other], attributed: true })
    const qid = ref(primary, 0)
    assert.equal(input.failover.rows[0].results[0], qid)
    assert.equal(score(input).failoverOnly, true)
    reject(p => { p.failover.rows[0].resultSources[qid] = primary }, /主源/, input)
    reject(p => { p.failover.rows[0].resultSources[qid] = 'iqiyi' }, /未选/, input)
    reject(p => { p.failover.rows[0].resultSources[qid] = null }, /未选/, input)
    reject(p => { p.baseline.rows[0].states[primary] = 'timeout'; p.baseline.rows[0].states[other] = 'ok' }, /未返回/, input)
    reject(p => { delete p.failover.rows[0].resultSources[qid] }, /逐卡来源/, input)
    reject(p => { p.failover.rows[99].resultSources[qid] = other }, /逐卡来源/, input)
    reject(p => { delete p.failover.rows[1].resultSources }, /探针证据/, input)
    reject(p => {
      const row = p.failover.rows[0]
      for (let i = 1; i <= 5; i++) {
        row.results.push(ref(other, i))
        row.resultSources[ref(other, i)] = i === 5 ? primary : other
      }
    }, /主源/, input)
    reject(p => {
      const row = p.failover.rows[0]
      row.results.push(ref('bgm', 2))
      row.resultSources[ref('bgm', 2)] = other
    }, /引用不合法/, input)
  }
})

// 不启动浏览器或服务，直接运行传给 shelf.evaluate 的回调，模拟一帧 pending 后更新为最终排序。
async function capture(cards, authorStatus) {
  let frame = 0, clicks = 0
  const view = { performance: { now: () => frame * 16 }, requestAnimationFrame: cb => { frame++; cb() } }
  const finder = {
    querySelector(selector) { assert.equal(selector, 'button[type=submit]'); return { click() { clicks++ } } },
    querySelectorAll(selector) {
      if (selector === '[data-source]' && authorStatus) return [{ dataset: { source: 'wikidata', state: cards.length ? 'ok' : 'empty' }, textContent: authorStatus }]
      if (selector === '[data-source]') return [{ dataset: { source: 'wikipedia', state: 'ok' } },
        { dataset: { source: 'iqiyi', state: frame === 1 ? 'pending' : 'network' } }]
      if (selector === '[data-media-ref]') return cards.map(dataset => ({ dataset }))
      assert.equal(selector, '[data-review-ref]')
      return []
    },
  }
  const panel = { ownerDocument: { defaultView: view }, querySelector(selector) { assert.equal(selector, '.ms-find'); return finder } }
  const result = await captureSearch(panel)
  assert.equal(clicks, 1)
  assert.equal(result.firstCandidateMs, 16)
  assert.equal(result.ms, 32)
  return result
}

test('维基数据标题检索成功但作者未核对，探针不得把失败记成空匹配或正常响应', async () => {
  await assert.rejects(capture([], '维基数据 · 暂无法核对作者'), /署名核对不完整/)
  const card = { mediaRef: ref('wikidata', 0), mediaSource: 'wikidata', offline: 'false' }
  await assert.rejects(capture([card], '维基数据 · 已返回（部分署名未核对）'), /署名核对不完整/)
})

test('探针只认卡片 data-media-source 和明确的 data-offline="false"，未知或本地卡片不删除、不递补', async () => {
  const input = fixture({ primary: 'wikidata', backups: ['wikipedia', 'iqiyi'], attributed: true })
  const card = { mediaRef: ref('wikipedia', 0), mediaSource: 'wikipedia', offline: 'false' }
  const captured = await capture([card])
  const outcome = probeOutcome(captured, new Map())
  assert.deepEqual(outcome, { state: 'ok', failures: [{ source: 'iqiyi', state: 'network' }], stopped: false })
  assert.deepEqual(captured.resultSources, { [card.mediaRef]: 'wikipedia' })
  Object.assign(input.failover.rows[0], captured, { state: outcome.state })
  assert.equal(score(input).failover.top5, 80)
  for (const patch of [{ offline: 'true' }, { offline: undefined }, { offline: false }, { mediaSource: undefined }, { mediaSource: '' }]) {
    const unknown = await capture([{ ...card, ...patch }, { ...card, mediaRef: ref('wikipedia', 1) }])
    assert.deepEqual(unknown.results, [card.mediaRef, ref('wikipedia', 1)])
    assert.equal(unknown.resultSources[card.mediaRef], null)
    reject(p => { Object.assign(p.failover.rows[0], unknown) }, /未选|来源/, input)
  }
})

test('仅 TVmaze 有逐卡证据时保留别名核对失败前的已核实节目，仍告警且遵守停测', () => {
  for (const state of ['network', 'timeout', 'http', 'blocked', 'invalid']) {
    const input = fixture({ kind: '电视剧', primary: 'tvmaze', backups: ['bgm'], attributed: true })
    const stop = state === 'blocked' || state === 'invalid'
    const row = input.baseline.rows[stop ? 99 : 3]
    row.states.tvmaze = state
    input.baseline.stopped = stop
    const result = score(input)
    assert.equal(result.baseline.top5, 100)
    assert.deepEqual(result.baseline.sourceFailures, [{ id: row.id, source: 'tvmaze', state }])
    assert.equal(result.baseline.stopped, stop)
    reject(p => { for (const r of p.baseline.rows) delete r.resultSources }, /逐卡来源/, input)
    if (stop) reject(p => { p.baseline.stopped = false }, /停止标记/, input)
  }
  const input = fixture({ kind: '综艺', backups: ['tvmaze', 'wikidata'], attributed: true })
  const row = input.failover.rows[79]
  row.states.tvmaze = 'http'
  assert.equal(score(input).failover.top5, 80)
  assert.equal(score(input).failoverOnly, true)
  row.states.wikidata = 'ok'
  row.results.push(ref('wikidata', 3))
  row.resultSources[ref('wikidata', 3)] = 'wikidata'
  assert.equal(score(input).failover.top5, 80)
  reject(p => { p.failover.rows[79].states.tvmaze = 'empty' }, /未返回/, input)
  reject(p => { p.failover.rows[79].resultSources[ref('tvmaze', 79)] = 'wikidata' }, /引用不合法/, input)
  reject(p => { p.failover.rows[79].resultSources[ref('wikidata', 3)] = 'tvmaze' }, /引用不合法/, input)
  reject(p => { p.failover.rows[79].states.wikidata = 'network' }, /未返回/, input)
  reject(p => { p.failover.rows[78].states.tvmaze = 'timeout' }, /已停止/, input)
  reject(p => { for (const r of p.failover.rows) delete r.resultSources }, /未返回/, input)
})

test('TVmaze 例外不得用于其他故障源、未选源、已禁主源或未返回节目的 empty', () => {
  for (const source of ['iqiyi', 'bgm', 'wikidata', 'wikipedia', 'tvmaze']) {
    const primary = source === 'bgm' ? 'iqiyi' : 'bgm'
    const input = fixture({ kind: '纪录片', primary, backups: [source], attributed: true })
    for (const state of source === 'tvmaze' ? ['empty'] : ['network', 'timeout', 'http', 'empty']) {
      reject(p => { p.failover.rows[0].states[source] = state }, /未返回/, input)
    }
    if (source !== 'tvmaze') reject(p => {
      const row = p.failover.rows[0]
      row.results.push(ref('tvmaze', 1))
      row.resultSources[ref('tvmaze', 1)] = 'tvmaze'
    }, /未选/, input)
  }
  reject(p => {
    const row = p.failover.rows[0]
    row.results.push(ref('tvmaze', 2))
    row.resultSources[ref('tvmaze', 2)] = 'tvmaze'
  }, /主源/, fixture({ kind: '电视剧', primary: 'tvmaze', attributed: true }))
})

test('正式断源计分也要求事前锁定的指纹、独立复核和两份逐卡来源证据', () => {
  const { labels, baseline, failover, primary } = fixture({attributed:true})
  const frozen = digest => scoreFailover(labels, baseline, failover, primary, digest)
  assert.throws(() => frozen(baseline.digest), /独立复核/)
  labels.forEach(row => { row.independentReview = '合成复核-' + row.id })
  const { digest } = splitTasks(labels)
  baseline.digest = failover.digest = digest
  assert.throws(() => frozen('0'.repeat(64)), /标注集指纹/)
  assert.equal(frozen(digest).failoverOnly,true)
  delete failover.rows[0].resultSources
  assert.throws(() => frozen(digest), /探针证据|逐卡来源/)
})
