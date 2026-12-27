import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { scoreAvailability } from './availability.mjs'

const kinds = ['movie', 'series', 'variety', 'documentary', 'novel', 'manga']
const dates = ['2024-02-27', '2024-02-28', '2024-02-29', '2024-03-01', '2024-03-02', '2024-03-03', '2024-03-04']
const plan = { start: dates[0], networks: ['A', 'B'], perDay: 1 }
function sample(perDay = 1, kindsToRun = ['movie'], clients = ['windows'], networks = plan.networks) {
  const rows = []
  for (const kind of kindsToRun) for (const client of clients) for (const network of networks) {
    for (const date of dates) for (let slot = 1; slot <= perDay; slot++) {
      rows.push({ kind, client, network, date, slot, state: 'ok', firstCandidateMs: 125, targetHit: true })
    }
  }
  return { ...plan, networks, perDay, rows }
}
const movie = input => scoreAvailability(input).results.find(r => r.kind === 'movie' && r.client === 'windows')
function mark(row, state) {
  row.state = state
  delete row.firstCandidateMs
  delete row.targetHit
}

test('完整六类两端跨闰日、跨月；网络顺序和输入顺序不影响计分，单组失败不能被其他组抵消', () => {
  const input = sample(1, kinds, ['windows', 'android-pwa'], ['C', 'A', 'B'])
  input.rows.reverse()
  const pass = scoreAvailability(input)
  assert.deepEqual(pass.dates, dates)
  assert.equal(pass.results.length, 12)
  assert(pass.availabilityOnly && pass.results.every(r => r.expected === 21 && r.responses === 21 && r.missing === 0 && r.pass))
  mark(input.rows[0], 'blocked')
  const report = scoreAvailability(input)
  assert.equal(report.availabilityOnly, false)
  assert.deepEqual(report.results.filter(r => !r.pass).map(r => [r.kind, r.client]), [['manga', 'android-pwa']])
})

test('缺端、整网、单日、单个计划首查及显式未执行均不能消失或补零', () => {
  const input = sample(10)
  input.rows.pop()
  mark(input.rows[0], 'not-run')
  const result = movie(input)
  assert.deepEqual(result.gaps, [{ network: 'A', date: dates[0], missing: 1 }, { network: 'B', date: dates[6], missing: 1 }])
  assert.equal(result.missing, 2)
  assert.equal(result.responseRate, 138 / 140)
  assert(result.responsePass && result.speedPass && !result.complete && !result.pass)
  const absent = scoreAvailability(input).results.find(r => r.kind === 'movie' && r.client === 'android-pwa')
  assert.equal(absent.missing, 140)
  assert.equal(absent.p95Ms, null)
  assert.equal(absent.candidates, 0)
  assert.equal(absent.pass, false)
  input.rows = input.rows.filter(r => r.network === 'A' && r.date !== dates[3])
  assert.equal(movie(input).missing, 81)
  assert.equal(movie(input).pass, false)
  assert.equal(scoreAvailability({ ...plan, rows: [] }).availabilityOnly, false)
})

test('700 次有 14 次错误恰好达到 98%，多一次就失败，失败按原因保留', () => {
  const input = sample(50)
  const types = ['timeout', 'blocked', 'shell', 'invalid', 'network', 'http', 'error']
  input.rows.slice(0, 14).forEach((row, i) => mark(row, types[i % types.length]))
  const result = movie(input)
  assert(result.pass)
  assert.equal(result.responseRate, 0.98)
  assert.equal(result.candidates, 686)
  assert.equal(result.targetMisses, 14)
  for (const state of types) assert.equal(result.counts[state], 2)
  mark(input.rows[14], 'timeout')
  assert.equal(movie(input).responsePass, false)
  assert.equal(movie(input).pass, false)
})

test('P95 按首查最近秩数值排序；正好 5000 毫秒过，超出或无候选占用尾部则不过', () => {
  const input = sample(10) // 140 次，第 133 个
  for (const row of input.rows.slice(0, 7)) row.firstCandidateMs = 12000
  input.rows[7].firstCandidateMs = 5000
  assert.equal(movie(input).p95Ms, 5000)
  assert.equal(movie(input).pass, true)
  input.rows[7].firstCandidateMs = 5000.01
  assert.equal(movie(input).pass, false)
  input.rows[7].firstCandidateMs = 5000
  mark(input.rows[8], 'timeout')
  assert.equal(movie(input).p95Ms, 12000)
  assert.equal(movie(input).speedPass, false)
})

test('有效空响应不是候选，候选不是目标；大量空响应不能靠唯一快样本通过', () => {
  const input = sample()
  for (const row of input.rows.slice(1)) mark(row, 'empty')
  input.rows[0].targetHit = false
  const result = movie(input)
  assert.equal(result.responses, 14)
  assert.equal(result.candidates, 1)
  assert.equal(result.targetHits, 0)
  assert.equal(result.targetMisses, 14)
  assert.equal(result.p95Ms, null)
  assert.equal(result.pass, false)
  mark(input.rows[0], 'empty')
  assert.equal(movie(input).pass, false)
})

test('拒绝未声明或伪造网络、错端、缺字段、重复、未来、越窗和不合法首查', () => {
  const input = sample()
  const row = input.rows[0]
  for (const patch of [{ networks: ['A'] }, { networks: ['A', 'A'] }, { networks: ['A', '家里'] },
    { start: '2023-02-29' }, { start: '2099-01-01', rows: [{ ...row, date: '2099-01-01' }] },
    { perDay: 0 }, { perDay: 1.5 }, { rows: [row, row] }, { rows: [null] }, { rows: null }]) {
    assert.throws(() => scoreAvailability({ ...input, ...patch }))
  }
  for (const patch of [{ network: 'C' }, { kind: 'anime' }, { client: 'android' }, { date: '2024-03-05' },
    { date: '2024-02-30' }, { slot: 0 }, { slot: 2 }, { slot: '1' }, { firstCandidateMs: NaN },
    { firstCandidateMs: Infinity }, { firstCandidateMs: null }, { firstCandidateMs: 0 }, { firstCandidateMs: -10 },
    { targetHit: 1 }, { state: 'network' }, { state: 'empty' }, { state: 'not-run' }]) {
    assert.throws(() => scoreAvailability({ ...plan, rows: [{ ...row, ...patch }] }))
  }
  mark(row, 'timeout')
  assert.throws(() => scoreAvailability({ ...plan, rows: [row, { ...row, state: 'ok', targetHit: true, firstCandidateMs: 20 }] }), /重复/)
  row.state = 'ok'
  assert.throws(() => scoreAvailability(input))
})

const cli = fileURLToPath(new URL('./availability.mjs', import.meta.url))
const run = input => spawnSync(process.execPath, [cli, '--run', '-'], { input, encoding: 'utf8' })
test('匿名白名单拒收自由文本、地址、原词和设备信息；错误输出不回显输入', () => {
  const input = sample()
  const secret = 'PRIVATE_MARKER'
  for (const field of ['url', 'query', 'title', 'account', 'ip', 'deviceId', 'errorText', 'cookie']) {
    assert.throws(() => scoreAvailability({ ...plan, rows: [{ ...input.rows[0], [field]: secret }] }), /匿名/)
  }
  for (const data of [JSON.stringify({ ...input, [secret]: 1 }), JSON.stringify({ ...plan, rows: [{ ...input.rows[0], url: secret }] }), `{${secret}`]) {
    const result = run(data)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert(!result.stderr.includes(secret))
  }
})

test('CLI 支持带 BOM 的标准输入；可用性全过返回 0，单类虽过但其他缺测返回 1', () => {
  const complete = run('\uFEFF' + JSON.stringify(sample(1, kinds, ['windows', 'android-pwa'])))
  assert.equal(complete.status, 0, complete.stderr)
  assert.equal(JSON.parse(complete.stdout).availabilityOnly, true)
  const partial = run(JSON.stringify(sample()))
  assert.equal(partial.status, 1, partial.stderr)
  assert.equal(JSON.parse(partial.stdout).availabilityOnly, false)
})
