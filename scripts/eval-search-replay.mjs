import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const logs = resolve(root, 'logs')
const suffix = '20261203'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const inputs = {
  'marker-four-source': '0fe8451383be41f6f2af7db151e16529a5302624bd03481ef491e5f82f63e6db',
  'alias-request-baseline': '01ecc0c4e46514f9e3964a508081fc82f4351512dadd49c5123b653309420b3c',
  'release-year-baseline': 'c5369783c9172aee082b43d653c8122aba99ae5b93c99640a4b0b7eba45f937c',
  'audio-edition-baseline': 'ac221b7d30cec2baca1e25a340c08119726c051ebabcf60fbb519398bffd2577',
  'combined-edition-baseline': '501a84c3aace3676c6392e008f40e29c251d09e713ab1142db14dff79dabb200',
}
const archive = join(logs, `search-eval-engine-before-${suffix}.zip`)
const archiveHash = '02078dab359ca7ab6bba7bc38f975a5dca0fc1fbd6b9ec3208ca6b612fc74679'
const { values } = parseArgs({ options: { 'baseline-only': { type: 'boolean' }, out: { type: 'string' }, supplement: { type: 'string', multiple: true } } })
const groups = ['常规名', '别名', '错字', '短称', '版本', '负例']
const markerKinds = {
  exact: '常规名', 'control:original': '常规名', 'control:catalog:iqiyi': '常规名',
  'control:catalog:tencent': '常规名', 'control:alias': '别名', 'control:short': '短称',
  marker: '错字', number: '错字', plain: '错字', 'control:typo': '错字', negative: '负例',
}
// 同作版另计，不替换原标签；指定粤配的条目还须有明确配音标注。
const equivalents = new Map([
  ['灌篮高手 (1993)', ['iqiyi:202745601']],
  ['咒术回战 粤语版', ['iqiyi:4434874159851614']],
])

const cases = new Map()
let rawCount = 0
for (const [fixture, hash] of Object.entries(inputs)) {
  const bytes = readFileSync(join(logs, `search-${fixture}-${suffix}.json`))
  assert.equal(sha256(bytes), hash, `录制或标签已变化：${fixture}`)
  const record = JSON.parse(bytes)
  for (const row of record.rows ?? record.test) {
    rawCount += 1
    const query = row.query ?? row.q
    const expected = row.expected ?? (row.id == null ? [] : [`bgm:${row.id}`])
    const group = !expected.length ? '负例' : fixture === 'marker-four-source' ? markerKinds[row.kind]
      : fixture === 'alias-request-baseline' ? (row.kind === 'previous' || query.endsWith('剧场版') ? '短称' : '别名')
      : fixture === 'release-year-baseline' && !row.year ? '常规名' : '版本'
    assert.ok(query && groups.includes(group), `无效样本：${fixture} ${query}`)
    assert.ok(expected.every((id) => /^(bili|tencent|iqiyi|bgm):[\da-z]+$/i.test(id)), query)
    if (cases.has(query)) {
      assert.deepEqual([...expected].sort(), [...cases.get(query).expected].sort(), `重复查询的目标不一致：${query}`)
      continue
    }
    // 跨批录制的同一 URL 可能不同，每条查询只读取固定的一份录制。
    cases.set(query, { query, group, fixture, expected, equivalent: equivalents.get(query) ?? [], pages: record.pages })
  }
}
assert.equal(rawCount, 87)
assert.equal(cases.size, 84)
assert.equal(sha256(readFileSync(archive)), archiveHash, '旧版源码快照校验不符')

const searchPath = /^\/api\/(bili|tencent|iqiyi|bgm)\/search\?/
const supplements = []
for (const path of values.supplement ?? []) {
  const bytes = readFileSync(resolve(path))
  const capture = JSON.parse(bytes)
  assert.equal(capture.pairedWithLockedBatch, false, '补采响应不能当成原始批次')
  assert.equal(capture.lockedInputsUnchanged, true, '补采时既有录制已发生变更')
  let pageCount = 0
  for (const { query, fixture, url, success, status, json } of capture.records) {
    if (!success) continue
    const sample = cases.get(query)
    assert.ok(sample && sample.fixture === fixture && searchPath.test(url), `补采不属于此样本：${query} ${url}`)
    assert.ok(!Object.hasOwn(sample.pages, url), `补采不得覆盖原响应：${url}`)
    assert.ok(status === 200 && json?.ok === true && Array.isArray(json.items), `补采响应无效：${url}`)
    sample.pages = { ...sample.pages, [url]: { status, json } }
    pageCount += 1
  }
  supplements.push({ capture: basename(path), captureSha256: sha256(bytes), pageCount })
  console.log(`混合快照：补用 ${pageCount} 页新录制，原始响应不覆盖。`)
}

async function replay(engineRoot) {
  const originalFetch = globalThis.fetch
  let current
  let attempts
  let unplanned = null
  globalThis.fetch = async (url, { signal } = {}) => {
    if (!current || typeof url !== 'string' || !searchPath.test(url)) {
      unplanned = String(url)
      throw new Error(`离线评测禁止联网：${unplanned}`)
    }
    signal?.throwIfAborted()
    const page = Object.hasOwn(current, url) ? current[url] : undefined
    const body = page?.json ?? page?.j
    attempts.push({ url, outcome: !page ? '未录制' : page.error ?? (body?.ok ? '响应' : `接口错误 ${page.status}`) })
    if (!page || page.error) throw new DOMException(page?.error ?? '未录制', page?.error ?? 'UnrecordedPage')
    assert.ok(body, `无法读取录制响应：${url}`)
    return Response.json(body, { status: page.status })
  }
  let vite
  try {
    vite = await createServer({
      root: engineRoot, configFile: false, envDir: false, mode: 'production', logLevel: 'silent',
      resolve: { alias: { '@': join(engineRoot, 'src') } },
      server: { middlewareMode: true, hmr: false, watch: null },
    })
    const load = (name) => vite.ssrLoadModule(`/src/lib/${name}.ts`)
    const { rankByRelevance, searchSource, SEARCH_SOURCES } = await load('query')
    const { classify } = await load('importer')
    const { dedupeRemote } = await load('series')
    const { sourceItemKey } = await load('source')
    const { resetAllSources } = await load('sourceHealth')
    const { DEFAULT_ORDER } = await load('sourcePrefs')
    assert.deepEqual(SEARCH_SOURCES, ['bili', 'tencent', 'iqiyi', 'bgm'])
    const rows = []
    for (const { pages, ...sample } of cases.values()) {
      current = pages
      attempts = []
      resetAllSources()
      const { query } = sample
      const signal = new AbortController().signal
      const outcome = await Promise.all(SEARCH_SOURCES.map((source) => searchSource(source, query, signal)))
      assert.equal(unplanned, null, '评测期间发生意外请求')
      const candidates = dedupeRemote(outcome.flatMap((result) => result.items))
      const ranked = rankByRelevance(candidates, query)
      const imported = classify(query, candidates, null, DEFAULT_ORDER)
      const picked = imported.picked && !imported.excluded ? sourceItemKey(imported.picked) : null
      const errors = Object.fromEntries(SEARCH_SOURCES.flatMap((source, i) =>
        outcome[i].error ? [[source, { message: outcome[i].error, partial: !!outcome[i].partialTimeout }]] : []))
      rows.push({ ...sample, ids: ranked.map(sourceItemKey), topTitle: ranked[0]?.title ?? null,
        picked, status: imported.status, errors, attempts: SEARCH_SOURCES.flatMap((source) =>
          attempts.filter(({ url }) => url.startsWith(`/api/${source}/`))) })
      current = null
    }
    return rows
  } finally {
    globalThis.fetch = originalFetch
    await vite?.close()
  }
}

const complete = (row) => row.attempts.every(({ outcome }) => outcome !== '未录制')
function summarize(rows, matched = new Set(rows.filter(complete).map(({ query }) => query))) {
  const metric = (rows) => {
    const valid = rows.filter(({ query }) => matched.has(query))
    const positive = valid.filter(({ expected }) => expected.length)
    const accepted = (r, key, equivalent) => r.expected.includes(key) || (equivalent && r.equivalent.includes(key))
    const counts = (equivalent) => ({
      top1: positive.filter((r) => accepted(r, r.ids[0], equivalent)).length,
      recall: positive.filter((r) => r.ids.some((id) => accepted(r, id, equivalent))).length,
      correctChecked: positive.filter((r) => accepted(r, r.picked, equivalent)).length,
      unconfirmedChecked: valid.filter((r) => r.picked && !accepted(r, r.picked, equivalent)).length,
    })
    return {
      total: rows.length, covered: valid.length, positive: positive.length, negative: valid.length - positive.length,
      strict: counts(false), sameEdition: counts(true),
      checked: valid.filter((r) => r.picked).length,
      negativeWithCandidates: valid.filter((r) => !r.expected.length && r.ids.length).length,
      negativeChecked: valid.filter((r) => !r.expected.length && r.picked).length,
      requests: valid.reduce((sum, r) => sum + r.attempts.length, 0),
      missingAttempts: rows.flatMap((r) => r.attempts).filter(({ outcome }) => outcome === '未录制').length,
    }
  }
  return Object.fromEntries([['合计', metric(rows)], ...groups.map((group) =>
    [group, metric(rows.filter((r) => r.group === group))])])
}

const beforeRoot = mkdtempSync(join(logs, '.search-eval-before-'))
let before
try {
  execFileSync('tar', ['-xf', archive, '-C', beforeRoot], { windowsHide: true })
  before = await replay(beforeRoot)
} finally {
  assert.ok(dirname(beforeRoot) === logs && basename(beforeRoot).startsWith('.search-eval-before-'))
  rmSync(beforeRoot, { recursive: true, force: true })
}
const report = { ...(supplements.length ? { cohort: { type: 'mixed-snapshot-offline-only', supplements } } : {}),
  inputs, archiveHash, before: { summary: summarize(before), rows: before } }
if (!values['baseline-only']) {
  const after = await replay(root)
  assert.deepEqual(after.map((r) => r.query), before.map((r) => r.query))
  const paired = new Set(before.filter((r, i) => complete(r) && complete(after[i])).map((r) => r.query))
  report.after = { summary: summarize(after), rows: after }
  report.paired = { before: summarize(before, paired), after: summarize(after, paired) }
}
for (const [label, summary] of Object.entries(report.paired ?? { before: report.before.summary })) {
  console.log(label === 'before' ? '旧版' : '当前版')
  console.table(Object.entries(summary).map(([类别, m]) => ({ 类别, 可比: `${m.covered}/${m.total}`,
    正例: m.positive, 'Top1 严格/同作版': `${m.strict.top1}/${m.sameEdition.top1}`,
    '召回 严格/同作版': `${m.strict.recall}/${m.sameEdition.recall}`, 勾选: m.checked,
    '正确勾选 严格/同作版': `${m.strict.correctChecked}/${m.sameEdition.correctChecked}`,
    '负例候选/勾选': `${m.negativeWithCandidates}/${m.negativeChecked}`, 请求: m.requests, 缺录: m.missingAttempts })))
}
if (values.out) writeFileSync(resolve(values.out), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' })
