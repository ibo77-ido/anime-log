// 每次一类。留出集由独立标注者提供；这条命令只核对输入和评估首屏，不访问网络。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { captures } from './snapshot.mjs'
import { cases, kinds, probes } from './cases.mjs'

const quota = { 热门: 25, 近期: 20, 长尾: 25, 别名: 15, 版本: 15 }
const normalized = value => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, '')
const knownQueries = [...cases, ...probes, { kind: '漫画', query: 'ONE PIECE' },
  {kind:'综艺',query:'我们的歌'}, {kind:'综艺',query:'歌手'}, {kind:'电视剧',query:'开端'}, {kind:'电视剧',query:'非自然死亡'},
  {kind:'小说',query:'斗破苍穹'},{kind:'小说',query:'凡人修仙传'}]
const developmentRefs = new Set([...cases.map(c => c.bgId), ...probes.map(p => p.target)]
  .filter(Boolean).map(id => `bgm:subject:${id}`))
for (const id of ['Q108659445','Q109788700','Q110652727','Q124004349','Q55694571','Q28667972','Q11559236','Q65045703','Q48896715','Q607112','Q110622646',
  'Q155653','Q1052359','Q835009','Q710681','Q606998','Q377165','Q641767','Q1079','Q4861172','Q11070218','Q1073560',
  'Q13417189','Q22099476','Q24839121','Q25338402','Q17869295','Q30945908','Q28914820','Q47295441','Q55252170',
  'Q55696887','Q65056669','Q67937076','Q97351797','Q487202','Q109342457','Q98642652','Q107016964','Q118441455',
  'Q130270854','Q120219969','Q120971152','Q130215305','Q132794681' ]) {
  developmentRefs.add('wikidata:item:'+id)
}
developmentRefs.add('weread:book:3003726628')
developmentRefs.add('jjwxc:book:4292425')
for (const id of [53277,65038,56716,49822,59985,90977]) developmentRefs.add('tvmaze:show:' + id)
for (const id of ['OL34294890W','OL19755009W']) developmentRefs.add('openlibrary:work:' + id)
for (const row of captures) {
  const expected = row.iq?.templates.find(card => card.rank === cases[row.id - 1].iqRank)
  if (expected) developmentRefs.add('iqiyi:card:' + expected.albumInfo.qipuId)
}
// 对齐 mediaRef 和 availableSources：两种维基入口共用 QID；镜像、手填晋江书号不是独立检索来源。
function validRef(value, kind) {
  if (typeof value !== 'string') return false
  if (/^(?:bgm:subject:[1-9]\d{0,25}|wikidata:item:Q[1-9]\d{0,18})$/.test(value)) return true
  if (kind === '小说' || kind === '漫画') return /^(?:openlibrary:work:OL[1-9]\d{0,14}W|weread:book:[1-9]\d{0,25})$/.test(value)
  return /^iqiyi:card:[1-9]\d{0,25}$/.test(value) || (kind !== '电影' && /^tvmaze:show:[1-9]\d{0,8}$/.test(value))
}
const text = value => typeof value === 'string' && value.trim().length > 0
export function isDevelopmentExample(kind, query, expected) {
  const key = normalized(query)
  return knownQueries.some(c => c.kind === kind && normalized(c.query) === key) || expected.some(ref => developmentRefs.has(ref))
}
export function validateSet(labels) {
  assert(Array.isArray(labels) && labels.length === 100, '一次仅验一类，必须恰有 100 项')
  const kind = labels[0].kind
  assert(kinds.includes(kind), '未知品类')
  const seen = new Set(), targets = new Set(), refs = new Set(), ids = new Set()
  const counts = Object.fromEntries(Object.keys(quota).map(key => [key, 0]))
  for (const row of labels) {
    const { id, query, group, target, expected, evidence } = row
    assert(row.kind === kind && Object.hasOwn(counts, group), '混入其他品类或分层错误')
    assert(typeof group === 'string', '分层须为文本')
    assert(text(id) && id.trim() === id && !ids.has(id), '编号为空或重复')
    assert(text(query) && text(target) && text(evidence), `${id} 缺少原词、目标身份或独立依据`)
    assert(query.length <= 100 && query.trim() === query && !/[:：]\/\/|[\x00-\x1f]/.test(query), '原词不能直接查询')
    const identity = normalized(target)
    assert(identity && !targets.has(identity), '目标身份为空或重复')
    targets.add(identity)
    const q = normalized(query)
    assert(q && !seen.has(q), `${id} 空词或重复词`)
    assert(!isDevelopmentExample(kind, query, []), `${id} 混入开发词`)
    assert(Array.isArray(expected) && expected.length, `${id} 缺少可核对的来源:对象:ID`)
    for (const ref of expected) {
      assert(validRef(ref, kind), `${id} 本类不可接受的来源:对象:ID`)
      assert(!developmentRefs.has(ref) && !refs.has(ref), `${id} 混入开发目标或重复来源 ID`)
      refs.add(ref)
    }
    seen.add(q); ids.add(id); counts[group]++
  }
  assert.deepEqual(counts, quota, '分层应为热门 25、近期 20、长尾 25、别名 15、版本 15')
  return { kind, digest: createHash('sha256').update(JSON.stringify(labels)).digest('hex') }
}

export function taskDigest(jobs) {
  return createHash('sha256').update(JSON.stringify(jobs.map(({id,kind,query})=>[id,kind,query]))).digest('hex')
}
// 候选池也需要 validateSet 做结构检查。身份审计清单只能用于排除已知草稿，不能作为冻结凭据。
const reviewFile = new URL('../../docs/media-evaluation/identity-review.json', import.meta.url)
let candidateDigests
function evaluationSet(labels, frozenDigest) {
  const set = validateSet(labels)
  if (!candidateDigests && existsSync(reviewFile)) {
    candidateDigests = new Set(JSON.parse(readFileSync(reviewFile, 'utf8')).pools.map(pool => pool.digest))
  }
  assert(!candidateDigests?.has(set.digest) && !labels.some(row => row.evidence.includes('待独立复核')),
    '候选池或草稿尚待独立复核，不能拆词或计分')
  if (frozenDigest !== undefined) {
    assert.equal(frozenDigest, set.digest, '事先锁定的标注集指纹不一致')
    assert(labels.every(row => text(row.independentReview)), '每项须有独立复核记录编号 independentReview')
  }
  return set
}
export function splitTasks(labels, frozenDigest) {
  const { digest } = evaluationSet(labels, frozenDigest)
  return { digest, jobs: labels.map(({id,kind,query}) => ({ id, kind, query })) }
}

const states = ['ok', 'empty', 'timeout', 'blocked', 'invalid', 'network', 'http']
const reportFields = ['digest', 'jobsDigest', 'rows', 'started', 'platform', 'client', 'selected', 'platforms', 'bgmMirror', 'stopped']
const rowFields = ['id', 'kind', 'state', 'states', 'ms', 'firstCandidateMs', 'results', 'resultSources', 'reviewOnly']
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

// 正式首查只认当前 probe-ui 的原始逐卡证据。不能移除无来源的卡让第六名递补。
function checkFirstRow(row, run, previousFailures, last) {
  assert(exactKeys(row, rowFields), '首查缺少探针证据')
  assert(exactKeys(row.states, run.selected) && Object.values(row.states).every(s => states.includes(s)), '逐源状态与选定来源不符')
  assert(exactKeys(row.resultSources, row.results), '逐卡来源与列表不一致')
  for (const ref of row.results) {
    const source = row.resultSources[ref]
    assert(run.selected.includes(source) && ref.startsWith((source === 'wikipedia' ? 'wikidata' : source) + ':') &&
      (row.states[source] === 'ok' || (source === 'tvmaze' && row.states[source] !== 'empty')), '未选、未返回或无来源证据的结果')
  }
  const failures = Object.keys(row.states).filter(s => !['ok', 'empty'].includes(row.states[s]))
  assert(row.results.length || (!Object.values(row.states).includes('ok') && row.state === (row.states[failures[0]] ?? 'empty')),
    '空结果与逐源状态不符')
  const stopped = failures.some(s => ['blocked', 'invalid'].includes(row.states[s]) || previousFailures.includes(s))
  assert(stopped === (last && run.stopped), '停止标记不符或停测后回填')
  return failures
}

// 不带锁定指纹的旧接口仅供离线诊断及 failover 自行复核两份报告，不作独立冻结证明。
export function scoreSet(labels, run, frozenDigest) {
  const { kind, digest } = evaluationSet(labels, frozenDigest)
  assert(run?.digest === digest && Array.isArray(run.rows), '标注集指纹不一致或无首查记录')
  const diagnosticOnly = frozenDigest === undefined
  const ui = Object.hasOwn(run, 'client')
  if (ui || Object.hasOwn(run, 'jobsDigest')) assert.equal(run.jobsDigest, taskDigest(labels), '执行词表指纹不一致')
  assert(Object.keys(run).every(key => (ui ? reportFields : ['digest', 'jobsDigest', 'rows']).includes(key)), '首查含额外字段，不能补录或重试')
  if (!diagnosticOnly) {
    assert(exactKeys(run, reportFields) && ['desktop', 'pwa'].includes(run.client) && run.platforms === false &&
      typeof run.stopped === 'boolean', '正式计分须使用成品 UI 原始首查报告')
    const allowed = ['bgm', 'wikidata', 'wikipedia']
    if (['电视剧', '综艺', '纪录片'].includes(kind)) allowed.push('tvmaze')
    if (run.client === 'desktop' && !['小说', '漫画'].includes(kind)) allowed.push('iqiyi')
    assert(Array.isArray(run.selected) && run.selected.length && new Set(run.selected).size === run.selected.length &&
      run.selected.every(s => allowed.includes(s)), '来源为空、重复或不支持本端本类批测')
  }
  const answers = new Map()
  const positions = new Map(labels.map(({ id }, index) => [id, index]))
  let previous = -1, failures = []
  for (const [i, row] of run.rows.entries()) {
    const { id, results, state } = row
    const index = positions.get(id)
    assert(index !== undefined && !answers.has(id), `陌生编号或重复首查：${id}`)
    // 手工旧记录可缺行，但仍须同序；探针只可能提前停止，不能跳过中间一行。
    assert(ui ? index === i : index > previous, `${id} 首查顺序不一致`)
    previous = index
    if (ui || Object.hasOwn(row, 'kind')) assert.equal(row.kind, kind, `${id} 品类不一致`)
    if (Object.hasOwn(row, 'query')) assert.equal(row.query, labels[index].query, `${id} 原词不一致`)
    assert(Object.keys(row).every(key => (ui ? rowFields : ['id', 'kind', 'query', 'state', 'results']).includes(key)),
      `${id} 首查含额外字段，不能补录或重试`)
    if (ui) assert(Array.isArray(row.reviewOnly) && !row.reviewOnly.length, `${id} 当前批测不应含待核对书目`)
    assert(states.includes(state), `${id} 未知状态`)
    assert(Array.isArray(results) && new Set(results).size === results.length && (state === 'ok') === (results.length > 0), `${id} 状态与结果不符`)
    for (const ref of results) assert(validRef(ref, kind), `${id} 来源引用不合法`)
    if (!diagnosticOnly) failures = checkFirstRow(row, run, failures, i === run.rows.length - 1)
    answers.set(id, results.slice(0, 5))
  }
  // 仅计最终列表，不按来源各取五项。缺测始终留在分母中，并阻止通过。
  const misses = labels.filter(label => !answers.get(label.id)?.some(ref => label.expected.includes(ref)))
  const top5 = labels.length - misses.length
  const longTail = quota.长尾 - misses.filter(label => label.group === '长尾').length
  return { kind, digest, diagnosticOnly, missing: labels.length - answers.size, top5, longTail, misses: misses.map(r => r.id),
    recallOnly: answers.size === labels.length && top5 >= 90 && longTail >= 20 }
}
if (import.meta.main) {
  const file = { type: 'string' }
  const { values } = parseArgs({ options: { labels: file, run: file, tasks: file, 'frozen-digest': file } })
  assert(values.labels, '用法：node scripts/media-lab/blind.mjs --labels 标注.json [--frozen-digest 事先锁定的指纹 (--tasks 任务.json | --run UI首查.json)]')
  const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  const labels = read(values.labels)
  const frozenDigest = values['frozen-digest']
  assert(!values.tasks || !values.run, '拆出盲测任务与计分须分两步执行')
  if (values.tasks || values.run) assert(frozenDigest, '只校验结构不代表冻结；拆词和计分须提供 --frozen-digest 及逐项 independentReview')
  let result
  if (values.run) result = scoreSet(labels, read(values.run), frozenDigest)
  else if (values.tasks) {
    const tasks = splitTasks(labels, frozenDigest)
    writeFileSync(values.tasks, JSON.stringify(tasks, null, 2), { flag: 'wx' })
    result = { digest: tasks.digest, count: tasks.jobs.length }
  } else {
    result = { ...validateSet(labels), validationOnly: true }
  }
  console.log(JSON.stringify(result, null, 2))
  if (result.recallOnly === false) process.exitCode = 1
}
