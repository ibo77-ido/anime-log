// 离线核对独立关系样例和真人图表对照，只接受匿名记录。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

export const relationScenarios = ['正传分支', '原作多改编', '同名反例', '重制与总集', '版本与分篇', '冲突与过期']
export const comparisonTasks = ['original-edition', 'next-installment', 'side-and-adaptation', 'unrelated-title']
const present = value => typeof value === 'string' && value.trim().length > 0
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function freezeLabels(labels) {
  assert(Array.isArray(labels) && labels.length === 48, '需 48 组独立关系样例')
  const ids = new Set()
  const pairs = new Set()
  const scenarios = new Map(relationScenarios.map(scenario => [scenario, 0]))
  for (const row of labels) {
    const { id, scenario, from, to, relation, direction, evidence, independentReview, answerable, core, allowedActions } = row
    assert(present(id) && !ids.has(id) && scenarios.has(scenario), '样例编号重复或组别无效')
    assert(present(from) && present(to) && from !== to && present(relation) &&
      ['from-to', 'to-from', 'both', 'none', 'unknown'].includes(direction), '需冻结两端版本、关系与方向')
    const pair = JSON.stringify([scenario, from, to, relation, direction])
    assert(!pairs.has(pair), '重复的两端、关系与方向')
    assert(present(evidence) && present(independentReview), '需独立证据及复核编号')
    assert(typeof answerable === 'boolean' && typeof core === 'boolean' && (!core || answerable), '核心样例须可解答')
    assert(Array.isArray(allowedActions) && allowedActions.every(present), '允许动作须为数组')
    ids.add(id)
    pairs.add(pair)
    scenarios.set(scenario, scenarios.get(scenario) + 1)
  }
  assert([...scenarios.values()].every(count => count === 8), '六个关系组别须各八组')
  const answerable = labels.filter(row => row.answerable).length
  const core = labels.filter(row => row.core).length
  assert(answerable > 0 && core > 0, '须包含核心可解答样例')
  return { digest: hash(labels), count: labels.length, answerable, core }
}

function scoreRelations(labels, run, frozenDigest) {
  const frozen = freezeLabels(labels)
  assert(run?.digest === frozen.digest && frozenDigest === frozen.digest && Array.isArray(run.rows), '样例指纹不一致或未提供观察表')
  const pending = new Map(labels.map(row => [row.id, row]))
  const seen = new Set()
  let assertions = 0
  let correct = 0
  let answerableCorrect = 0
  const missed = [], wrong = [], refusals = [], dangerous = [], returnsLost = [], coreFailures = []
  for (const row of run.rows) {
    const { id, outcome, observed, reason, returnLost } = row
    const label = pending.get(id)
    assert(label && !seen.has(id), '观察编号未知或重复')
    seen.add(id)
    if ([outcome, observed, reason, returnLost, row.dangerous].every(value => value === null)) continue
    assert(['correct', 'wrong', 'refused', 'omitted'].includes(outcome), '观察结果无效')
    assert(typeof row.dangerous === 'boolean' && typeof returnLost === 'boolean' && present(observed), '缺少实际结果或风险记录')
    assert((outcome === 'correct' && !row.dangerous && !returnLost) || present(reason), '需记录失败、拒答或迷失原因')
    assert(outcome !== 'correct' || label.answerable, '无独立依据的样例不能标为正确断言')
    if (outcome === 'correct' || outcome === 'wrong') assertions++
    if (outcome === 'correct') {
      correct++
      if (label.answerable) answerableCorrect++
    }
    if (outcome === 'wrong') wrong.push(id)
    if (outcome === 'refused') refusals.push({ id, answerable: label.answerable, reason })
    if (label.answerable && (outcome === 'refused' || outcome === 'omitted')) missed.push(id)
    if (row.dangerous) dangerous.push(id)
    if (returnLost) returnsLost.push(id)
    if (label.core && outcome !== 'correct') coreFailures.push(id)
    pending.delete(id)
  }
  for (const row of pending.values()) if (row.core) coreFailures.push(row.id)
  return { ...frozen, assertions, correct, answerableCorrect, missed, wrong, refusals, dangerous, returnsLost, coreFailures,
    missing: [...pending.keys()], relationOnly: pending.size === 0 && !coreFailures.length && !dangerous.length }
}

const median = values => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
}

function success(trial, form) {
  assert(trial?.form === form && ['correct', 'wrong', 'notFound', 'unavailable', 'abandoned'].includes(trial.result),
    '试次样本、交叉顺序或结果有误')
  assert(Number.isSafeInteger(trial.ms) && trial.ms > 0 && typeof trial.helped === 'boolean' &&
    Number.isSafeInteger(trial.wrongSaves) && trial.wrongSaves >= 0 && typeof trial.returnLost === 'boolean',
  '缺少耗时、指导、误收藏或返回记录')
  return trial.result === 'correct' && !trial.helped && !trial.wrongSaves && !trial.returnLost
}

function scoreComparison(input) {
  const { build, plannedParticipants, tasks, rows } = input
  assert(present(build) && Number.isSafeInteger(plannedParticipants) && plannedParticipants >= 2 &&
    Number.isSafeInteger(plannedParticipants * 4), '需冻结构建和真人对照人数')
  assert(Array.isArray(tasks) && tasks.length === comparisonTasks.length && tasks.every((task, i) =>
    task.id === comparisonTasks[i] && present(task.versionA) && present(task.versionB) && task.versionA !== task.versionB),
  '需为四项任务冻结等难的两个不同样本')
  assert(Array.isArray(rows), '缺少对照观察表')
  const groups = comparisonTasks.map(task => ({
    task, listSuccess: 0, fullSuccess: 0, listTimes: [], fullTimes: [], differences: [],
    listWrongSaves: 0, fullWrongSaves: 0, listReturnsLost: 0, fullReturnsLost: 0,
  }))
  const seen = new Set()
  for (const { participant, task, first, list, full } of rows) {
    const taskIndex = comparisonTasks.indexOf(task)
    assert(Number.isSafeInteger(participant) && participant >= 1 && participant <= plannedParticipants && taskIndex >= 0,
      '匿名参与者编号或任务编号无效')
    const key = `${participant}:${task}`
    assert(!seen.has(key), '每人每项只记录一对首次结果')
    seen.add(key)
    const cycle = (participant - 1 + taskIndex) % 4
    assert(first === (cycle < 2 ? 'list' : 'full'), '起步视图与交叉顺序不符')
    const listSuccess = success(list, cycle % 2 === 0 ? 'A' : 'B')
    const fullSuccess = success(full, cycle % 2 === 0 ? 'B' : 'A')
    const group = groups[taskIndex]
    group.listSuccess += Number(listSuccess)
    group.fullSuccess += Number(fullSuccess)
    group.listWrongSaves += list.wrongSaves
    group.fullWrongSaves += full.wrongSaves
    group.listReturnsLost += Number(list.returnLost)
    group.fullReturnsLost += Number(full.returnLost)
    if (listSuccess && fullSuccess) {
      group.listTimes.push(list.ms)
      group.fullTimes.push(full.ms)
      group.differences.push(full.ms - list.ms)
    }
  }
  const results = groups.map(({ listTimes, fullTimes, differences, ...group }) => {
    const listMedianMs = median(listTimes)
    const fullMedianMs = median(fullTimes)
    return { ...group, pairs: differences.length, listMedianMs, fullMedianMs,
      pairedMedianDeltaMs: median(differences),
      medianReduction: listMedianMs === null ? null : (listMedianMs - fullMedianMs) / listMedianMs,
      reduced15Percent: listMedianMs !== null && fullMedianMs * 100 <= listMedianMs * 85 }
  })
  const total = field => results.reduce((sum, row) => sum + row[field], 0)
  const expected = plannedParticipants * comparisonTasks.length
  const missing = expected - seen.size
  const stronglyImproved = results.filter(row => row.reduced15Percent).length
  const listSuccess = total('listSuccess')
  const fullSuccess = total('fullSuccess')
  const wrongSaves = total('listWrongSaves') + total('fullWrongSaves')
  return { build, plannedParticipants, expected, missing, listSuccess, fullSuccess, wrongSaves, stronglyImproved, results,
    comparisonOnly: missing === 0 && fullSuccess >= listSuccess && wrongSaves === 0 && stronglyImproved >= 2 }
}

function selfCheck() {
  const labels = relationScenarios.flatMap((scenario, s) => Array.from({ length: 8 }, (_, i) => ({
    id: `模拟-${s}-${i}`, scenario, from: `虚构甲-${s}-${i}`, to: `虚构乙-${s}-${i}`,
    relation: '离线合成', direction: 'from-to', evidence: '模拟', independentReview: '模拟',
    answerable: i < 6, core: i < 3, allowedActions: [],
  })))
  const { digest } = freezeLabels(labels)
  const rows = labels.map(({ id, answerable }) => ({
    id, outcome: answerable ? 'correct' : 'refused', observed: '模拟', reason: '模拟', dangerous: false, returnLost: false,
  }))
  const checked = scoreRelations(labels, { digest, rows }, digest)
  assert(checked.relationOnly && checked.answerableCorrect === 36 && checked.refusals.length === 12)
  assert.throws(() => scoreRelations(labels, { digest, rows }, '模拟错误指纹'))
  assert(!scoreRelations(labels, { digest, rows: rows.slice(1) }, digest).relationOnly)
  const blank = { id: rows[0].id, outcome: null, observed: null, reason: null, returnLost: null, dangerous: null }
  assert.deepEqual(scoreRelations(labels, { digest, rows: [blank, ...rows.slice(1)] }, digest).missing, [blank.id])
  assert.throws(() => scoreRelations(labels, { digest, rows: [blank, ...rows] }, digest))
  const change = { ...rows[0], outcome: 'refused', returnLost: true }
  const refused = scoreRelations(labels, { digest, rows: [change, ...rows.slice(1)] }, digest)
  assert(!refused.relationOnly && refused.missed.length === 1 && refused.returnsLost.length === 1)
  assert(!scoreRelations(labels, { digest, rows: [{ ...rows[0], dangerous: true }, ...rows.slice(1)] }, digest).relationOnly)

  const tasks = comparisonTasks.map(id => ({ id, versionA: '虚构甲', versionB: '虚构乙' }))
  const trial = (form, ms) => ({ form, ms, result: 'correct', helped: false, wrongSaves: 0, returnLost: false })
  const input = { build: '模拟', plannedParticipants: 4, tasks, rows: Array.from({ length: 4 }, (_, i) =>
    comparisonTasks.map((task, j) => {
      const cycle = (i + j) % 4
      return { participant: i + 1, task, first: cycle < 2 ? 'list' : 'full',
        list: trial(cycle % 2 === 0 ? 'A' : 'B', 1000), full: trial(cycle % 2 === 0 ? 'B' : 'A', j < 2 ? 850 : 851) }
    })).flat() }
  const comparison = scoreComparison(input)
  assert(comparison.comparisonOnly && comparison.stronglyImproved === 2)
  assert(!scoreComparison({ ...input, rows: input.rows.slice(1) }).comparisonOnly)
  input.rows[0].full.returnLost = true
  assert(!scoreComparison(input).comparisonOnly)
  input.rows[0].full.returnLost = false
  input.rows[0].list.wrongSaves = 1
  assert(!scoreComparison(input).comparisonOnly)
  assert.throws(() => scoreComparison({ ...input, rows: [...input.rows, input.rows[0]] }))
  return { status: '模拟自检通过', externalEvidence: false,
    checked: ['48 组与冻结指纹', '漏答、拒答、危险误判、返回迷失', '交叉顺序与 15% 边界', '缺测、成功下降与误收藏'] }
}

if (import.meta.main) {
  const file = { type: 'string' }
  try {
    const { values } = parseArgs({ options: { labels: file, run: file, 'frozen-digest': file, comparison: file, 'self-check': { type: 'boolean' } } })
    const { labels, run, comparison, 'frozen-digest': frozen, 'self-check': check } = values
    assert([labels, comparison, check].filter(Boolean).length === 1 && (!run || labels && frozen) && (!frozen || run),
      '用法：--labels 标注.json [--run 观察.json --frozen-digest 指纹]，或 --comparison 对照.json，或 --self-check')
    const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
    const result = check ? selfCheck() : comparison ? scoreComparison(read(comparison)) :
      run ? scoreRelations(read(labels), read(run), frozen) : freezeLabels(read(labels))
    console.log(JSON.stringify(result, null, 2))
    if (result.relationOnly === false || result.comparisonOnly === false) process.exitCode = 1
  } catch (error) {
    console.error(error instanceof assert.AssertionError ? error.message : '参数、本地 JSON 或结构无效')
    process.exitCode = 2
  }
}
