// 只比较两份 probe-ui.mjs 原始报告，不启动探针、补查或合并重试。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { scoreSet } from './blind.mjs'
import { probeOutcome } from './probe-ui.mjs'

const help = `用法：node scripts/media-lab/failover.mjs --labels 冻结标注.json --frozen-digest 事先锁定的指纹 --baseline 首查.json --failover 断源.json --primary bgm
同一批 100 条匿名任务，第二次仅取消指定主源。须交两份完整的 probe-ui.mjs 原始报告，不得续跑或回填。
单源故障另列 sourceFailures；不删失败行。断开一个维基入口后，另一入口的 QID 必须有逐卡来源证据。
退出 0=断源前五命中 ≥80/100，1=未达，2=输入或证据无效。首查召回另列，不代表已通过高可用或真机验收。`
const reportFields = ['started', 'platform', 'client', 'selected', 'platforms', 'bgmMirror', 'digest', 'jobsDigest', 'rows', 'stopped']
const rowFields = ['id', 'kind', 'state', 'states', 'ms', 'firstCandidateMs', 'results', 'reviewOnly']
const sourceStates = ['ok', 'empty', 'timeout', 'network', 'http', 'blocked', 'invalid']
const qid = /^wikidata:item:Q[1-9]\d{0,18}$/
const refs = {
  bgm: /^bgm:subject:[1-9]\d{0,25}$/, iqiyi: /^iqiyi:card:[1-9]\d{0,25}$/,
  tvmaze: /^tvmaze:show:[1-9]\d{0,8}$/, wikidata: qid, wikipedia: qid,
}
function exactFields(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function checkReport(run, kind, name) {
  assert(exactFields(run, reportFields), `${name}：需完整的 UI 原始报告，不接受旧格式、补录或重试`)
  const { started, platform, client, selected, bgmMirror, rows } = run
  assert(typeof started === 'string' && Number.isFinite(Date.parse(started)) && new Date(started).toISOString() === started,
    `${name}：缺少有效启动时间`)
  assert(['desktop', 'pwa'].includes(client) && typeof platform === 'string' && /^[a-z0-9]+$/.test(platform), `${name}：客户端或平台无效`)
  assert(run.platforms === false && typeof run.stopped === 'boolean', `${name}：作品页开发探针或停止标记无效`)
  assert(Array.isArray(rows) && rows.length === 100, `${name}：必须完整首查 100 条，不能缺测或追加重试`)
  // 对齐 probe-ui 的批测限制和 availableSources；界面会跳过不适用于当前品类的勾选项。
  const allowed = ['bgm', 'wikidata', 'wikipedia']
  if (['电视剧', '综艺', '纪录片'].includes(kind)) allowed.push('tvmaze')
  if (client === 'desktop' && !['小说', '漫画'].includes(kind)) allowed.push('iqiyi')
  assert(Array.isArray(selected) && selected.length && new Set(selected).size === selected.length &&
    selected.every(s => allowed.includes(s)), `${name}：来源为空、重复或不支持本端本类批测`)
  assert(typeof bgmMirror === 'boolean' && (!bgmMirror || selected.includes('bgm')), `${name}：镜像配置无效`)
}

function checkRows(labels, run, disabled) {
  const name = disabled ? '断源' : '首查'
  const sourceFailures = [], streaks = new Map()
  // 原版完整探针没有逐卡来源；同一次运行不能挑行补证或丢弃不利证据。
  const attributed = Object.hasOwn(run.rows[0], 'resultSources')
  const fields = attributed ? [...rowFields, 'resultSources'] : rowFields
  for (const [i, row] of run.rows.entries()) {
    const at = `${name}第 ${i + 1} 行：`
    assert(exactFields(row, fields), at + '缺少探针证据或含额外字段，不能补录或重试')
    const { id, kind, states, ms, firstCandidateMs, results, reviewOnly, resultSources } = row
    assert(id === labels[i].id && kind === labels[i].kind, at + '编号、品类或执行顺序不一致')
    assert(exactFields(states, run.selected), at + '实际执行来源与勾选来源不一致')
    assert(Object.values(states).every(s => sourceStates.includes(s)), at + '存在未完成或未知的异常来源状态')
    const { state, failures, stopped } = probeOutcome(row, streaks)
    assert(row.state === state, at + '整行状态与探针混排结果或首个故障不符')
    // 只有最后一条恰好触发停测时，才可能同时有完整 100 行和 stopped=true。
    assert(stopped === (run.stopped && i === run.rows.length - 1), at + '已停止后追加记录或停止标记与故障不符')
    for (const failure of failures) sourceFailures.push({ id, ...failure })
    assert(Array.isArray(reviewOnly) && !reviewOnly.length, at + '当前批测来源不应包含待核对书目')
    assert(Number.isSafeInteger(ms) && ms > 0 && (results.length
      ? Number.isSafeInteger(firstCandidateMs) && firstCandidateMs > 0 && firstCandidateMs <= ms
      : firstCandidateMs === null), at + '首候选耗时与结果不符')
    const returned = run.selected.filter(s => states[s] === 'ok')
    assert(!returned.length || results.length, at + '逐源状态与结果不符')
    if (attributed) assert(exactFields(resultSources, results), at + '逐卡来源与完整结果列表不一致')
    for (const ref of results) {
      if (attributed) {
        const source = resultSources[ref]
        assert(source !== disabled, at + '卡片仍来自主源')
        // 仅 TVmaze 的别名核对可能在失败时保留已验证节目。仍按故障告警、停测，不能以 empty 或无逐卡证据冒充。
        const partialShow = source === 'tvmaze' && failures.some(f => f.source === 'tvmaze')
        assert(run.selected.includes(source) && refs[source].test(ref) && (returned.includes(source) || partialShow),
          at + '卡片来源未选、未返回或引用不合法')
      } else {
        // 两个维基入口共用 QID。没有卡片来源时不能用主源的同形引用证明已断源。
        assert(returned.length, at + '逐源状态与结果不符，缺少逐卡来源')
        assert(!disabled || !refs[disabled].test(ref), at + '仍含主源或与主源无法区分的结果')
        assert(returned.some(s => refs[s].test(ref)), at + '命中来源未选、未返回或引用不合法')
      }
    }
  }
  return sourceFailures
}

export function scoreFailover(labels, baseline, failover, primary, frozenDigest) {
  assert(typeof primary === 'string' && Object.hasOwn(refs, primary), '须用 --primary 明确指定主源')
  const kind = labels?.[0]?.kind
  checkReport(baseline, kind, '首查')
  checkReport(failover, kind, '断源')
  assert(baseline.client === failover.client && baseline.platform === failover.platform, '两次客户端或平台不一致')
  // 镜像不是第二个库。仅在禁掉整个 bgm 时，探针要求同时解除 --mirror。
  assert(failover.bgmMirror === (primary !== 'bgm' && baseline.bgmMirror), '两次镜像配置不一致')
  assert(Date.parse(failover.started) > Date.parse(baseline.started), '断源须为首查之后的另一次运行')
  const remaining = baseline.selected.filter(s => s !== primary)
  assert(baseline.selected.includes(primary) && remaining.length === failover.selected.length &&
    remaining.every(s => failover.selected.includes(s)), '首查必须启用主源，断源只能取消该主源，其他来源不变')

  // 强制要求 client 后，scoreSet 会分别按冻结标注重算 digest、jobsDigest，并核对唯一编号、结果与最终前五。
  const first = scoreSet(labels, baseline, frozenDigest)
  const second = scoreSet(labels, failover, frozenDigest)
  const summary = (run, score, disabled) => ({ started: run.started, selected: run.selected, bgmMirror: run.bgmMirror,
    top5: score.top5, longTail: score.longTail, missing: score.missing, misses: score.misses,
    stopped: run.stopped, sourceFailures: checkRows(labels, run, disabled) })
  return { kind, digest: first.digest, jobsDigest: baseline.jobsDigest, client: baseline.client, platform: baseline.platform,
    bgmMirror: baseline.bgmMirror, primary, total: labels.length,
    baseline: { ...summary(baseline, first), recallOnly: first.recallOnly }, failover: summary(failover, second, primary),
    failoverOnly: second.top5 >= 80 }
}

if (import.meta.main) {
  try {
    const file = { type: 'string' }
    const { values } = parseArgs({ options: { labels: file, 'frozen-digest': file, baseline: file, failover: file,
      primary: { type: 'string', multiple: true }, help: { type: 'boolean' } } })
    if (values.help) console.log(help)
    else {
      assert(values.primary?.length === 1, '须且只能指定一个 --primary 主源')
      const read = path => {
        assert(path && !/^(?:[a-z][\w+.-]*:\/\/|[\\/]{2})/i.test(path), '请指定三个本地 JSON 文件，格式见 --help')
        return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
      }
      const labels = read(values.labels)
      const digest = values['frozen-digest']
      assert(typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest), '正式断源计分须提供事先锁定的 --frozen-digest')
      const result = scoreFailover(labels, read(values.baseline), read(values.failover), values.primary[0], digest)
      console.log(JSON.stringify(result, null, 2))
      const faults = result.baseline.sourceFailures.length + result.failover.sourceFailures.length
      if (faults) console.error('来源故障告警：共 %d 次，详见两次运行的 sourceFailures；未从分母剔除。', faults)
      if (!result.failoverOnly) process.exitCode = 1
    }
  } catch (error) {
    console.error(error instanceof assert.AssertionError ? error.message : '参数、本地文件或 JSON 无效，格式见 --help')
    process.exitCode = 2
  }
}
