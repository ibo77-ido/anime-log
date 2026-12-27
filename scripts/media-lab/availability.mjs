// 离线计分，不采集、不读番库。运行 node scripts/media-lab/availability.mjs --help 查看匿名格式。
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { mediaKinds } from '../../shared/media-discovery.mjs'

const clients = ['windows', 'android-pwa']
const states = ['ok', 'empty', 'blocked', 'shell', 'invalid', 'timeout', 'network', 'http', 'error', 'not-run']
const baseFields = ['kind', 'client', 'network', 'date', 'slot', 'state']
const help = `用法：node scripts/media-lab/availability.mjs --run 匿名首查.json  （--run - 从标准输入读）
事先固定首日（北京时间）、已确认相互独立的网络代号 A–Z（至少两个）、每网每天每端每类次数 perDay。
示例仅一行，不足以通过：
{"start":"2024-01-01","networks":["A","B"],"perDay":10,"rows":[
  {"kind":"movie","client":"windows","network":"A","date":"2024-01-01","slot":1,"state":"ok","firstCandidateMs":1300,"targetHit":true}
]}
kind: ${mediaKinds.join('/')}；client: ${clients.join('/')}（后者为独立 Android PWA）。
每个 slot（1..perDay）只记一次最终混排首查，不拆来源，不用重试回填。state: ${states.join('/')}。
ok 必须有经核对的首屏有效候选，填从发起到候选可见的毫秒（含自动别名）和是否命中目标。
empty 只用于结构有效但无候选的响应。其余状态及 empty 均不能带耗时或命中字段。不存标题、地址或身份。
每端每类连续 7 天各网齐测，(ok+empty)/计划数 ≥98%，首屏候选 P95 ≤5000ms（未出现候选视为未达）。
退出 0=全部可用性门槛通过，1=未过或缺测，2=输入无效。不能代替召回、断主源或真机验收。`

// 只在错误中输出行号和固定提示；不能把输入内容、私链或系统路径写入日志。
class InvalidInput extends Error {}
function check(condition, reason) {
  if (!condition) throw new InvalidInput(reason)
}
function exactFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key))
}
function windowDates(start) {
  const first = typeof start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(start) ? Date.parse(start) : NaN
  check(Number.isFinite(first) && new Date(first).toISOString().slice(0, 10) === start, '首日须为有效 YYYY-MM-DD')
  return Array.from({ length: 7 }, (_, i) => new Date(first + i * 86400000).toISOString().slice(0, 10))
}

function summarize({ kind, client, counts, times, hits, slots }, dates, networks, perDay) {
  const expected = dates.length * networks.length * perDay
  const responses = counts.ok + counts.empty
  const gaps = []
  for (const network of networks) for (const date of dates) {
    const observed = slots.get(`${network}:${date}`)?.observed ?? 0
    if (observed < perDay) gaps.push({ network, date, missing: perDay - observed })
  }
  // 最近秩，以计划首查为分母。未出候选的耗时排在有限值之后，绝不当作 0ms 或删掉慢请求。
  times.sort((a, b) => a - b)
  const p95Ms = times[Math.ceil(expected * 95 / 100) - 1] ?? null
  const missing = gaps.reduce((sum, gap) => sum + gap.missing, 0) // 含显式 not-run
  const complete = missing === 0
  const responsePass = responses * 100 >= expected * 98
  const speedPass = p95Ms !== null && p95Ms <= 5000
  return { kind, client, expected, missing, counts, gaps, complete, responses, responseRate: responses / expected,
    candidates: times.length, targetHits: hits, targetMisses: expected - hits, p95Ms,
    responsePass, speedPass, pass: complete && responsePass && speedPass }
}

export function scoreAvailability(input) {
  check(exactFields(input, ['start', 'networks', 'perDay', 'rows']), '仅接受 start、networks、perDay 和 rows')
  const { start, networks, perDay, rows } = input
  const dates = windowDates(start)
  check(Array.isArray(networks) && networks.length >= 2 && new Set(networks).size === networks.length &&
    networks.every(n => typeof n === 'string' && /^[A-Z]$/.test(n)), '至少两条独立网络，使用不重复的单字母代号 A–Z')
  check(Number.isSafeInteger(perDay) && perDay > 0 && Number.isSafeInteger(perDay * 7 * networks.length * 100), '每日计划次数无效')
  check(Array.isArray(rows), 'rows 须为数组')
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const groups = mediaKinds.flatMap(kind => clients.map(client => ({ kind, client,
    counts: Object.fromEntries(states.map(state => [state, 0])), slots: new Map(), times: [], hits: 0 })))
  for (const [i, row] of rows.entries()) {
    const prefix = `第 ${i + 1} 行：`
    const ok = row?.state === 'ok'
    check(exactFields(row, ok ? [...baseFields, 'firstCandidateMs', 'targetHit'] : baseFields), prefix + '匿名字段缺失或多余')
    const { kind, client, network, date, slot, state } = row
    const group = groups.find(g => g.kind === kind && g.client === client)
    check(group && networks.includes(network) && states.includes(state), prefix + '品类、终端、网络或状态无效')
    check(dates.includes(date) && date <= today, prefix + '日期不在固定七日窗口或尚未到来')
    check(Number.isSafeInteger(slot) && slot > 0 && slot <= perDay, prefix + '首查序号越界')
    const key = `${network}:${date}`
    const day = group.slots.get(key) ?? { seen: new Set(), observed: 0 }
    check(!day.seen.has(slot), prefix + '重复首查，不能以重试覆盖原记录')
    day.seen.add(slot)
    if (state !== 'not-run') day.observed++
    group.slots.set(key, day)
    group.counts[state]++
    if (ok) {
      check(Number.isFinite(row.firstCandidateMs) && row.firstCandidateMs > 0 && typeof row.targetHit === 'boolean',
        prefix + '有效候选须提供正数毫秒与布尔命中标记')
      group.times.push(row.firstCandidateMs)
      if (row.targetHit) group.hits++
    }
  }
  const results = groups.map(group => summarize(group, dates, networks, perDay))
  return { dates, networks, perDay, results, availabilityOnly: results.every(group => group.pass) }
}

if (import.meta.main) {
  try {
    const { values: { run, help: showHelp } } = parseArgs({ options: { run: { type: 'string' }, help: { type: 'boolean' } } })
    if (showHelp) console.log(help)
    else {
      check(run && !/^(?:[a-z][\w+.-]*:\/\/|[\\/]{2})/i.test(run), '请用 --run 指定本地 JSON 或 -；格式见 --help')
      const input = JSON.parse(readFileSync(run === '-' ? 0 : run, 'utf8').replace(/^\uFEFF/, ''))
      const report = scoreAvailability(input)
      console.log(JSON.stringify(report, null, 2))
      if (!report.availabilityOnly) process.exitCode = 1
    }
  } catch (error) {
    console.error(error instanceof InvalidInput ? error.message : '参数、本地文件或 JSON 无效；格式见 --help')
    process.exitCode = 2
  }
}
