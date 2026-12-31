// 与原实验并排运行，直接调用产品的默认查询和显式查找。可额外传入原始、修复作者后、修复版次后的 comparison.json。
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { Socket } from 'node:net'
import { createHash } from 'node:crypto'
import { examples, fiction } from '../../docs/R8-产品体验研究/目录实验/fixtures.mjs'
import { mediaTitleKey } from '../../shared/media-discovery.mjs'
import { mediaQuery } from '../../src/lib/mediaQuery.ts'

const root = new URL('../../', import.meta.url)
const fixture = 'docs/R8-产品体验研究/目录实验/fixtures.mjs'
const fingerprint = createHash('sha256').update(readFileSync(new URL(fixture, root), 'utf8').trim().replaceAll('\r\n', '\n')).digest('hex')
let requests = 0
function offline() { requests++; throw Error('禁止联网') }
globalThis.fetch = offline
Socket.prototype.connect = offline
assert.deepEqual(await indexedDB.databases(), [])
const url = new URL('src/lib/mediaCatalog.ts', root)
const hooks = registerHooks({ resolve(name, ctx, next) {
  return next(ctx.parentURL === url.href && name === './mediaQuery' ? './mediaQuery.ts' : name, ctx)
} })
const { importCatalog, localMatches, canSearchInside, searchInsideTitles, activeCatalog, clearCatalog } = await import(url)
hooks.deregister()
const previous = process.argv.slice(2).map(path => {
  const run = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(run.sha256TrimLF[fixture], fingerprint)
  assert.equal(run.groups.fiction.rows.length, examples.length)
  return run.groups.fiction.rows
})
const list = hits => hits.map(h => h.sourceId)
const rows = []
const added = [], lost = [], wrong = []
const input = ['番账离线目录 v1', ...fiction.map(row => JSON.stringify(row)), '总计 ' + fiction.length]
assert.equal(await importCatalog(new Blob([input.join('\n')])), fiction.length)
const { revision } = await activeCatalog()
for (const [i, example] of examples.entries()) {
  const { query, kind, ids } = example
  const phases = previous.map(run => {
    const row = run[i]
    assert.deepEqual([row.query, row.kind, row.ids], [query, kind, ids])
    return row.A
  })
  const indexed = list(await localMatches(kind, query))
  const scanned = indexed.length === 0 && canSearchInside(kind, query)
  const accepted = scanned ? list(await searchInsideTitles(kind, query, revision, new AbortController().signal)) : indexed
  const key = mediaTitleKey(mediaQuery(kind, query).title)
  // 未过滤字面包含的独立对照。含错误别名，不参与正式得分。
  const literal = key ? list(fiction.filter(row => row.kind === kind && [row.title, row.originalTitle, ...row.aliases].some(v => mediaTitleKey(v).includes(key)))) : []
  const row = { ...example, literal, phases, indexed, scanned, accepted }
  rows.push(row)
  for (const id of new Set([...phases.flat(), ...indexed])) if (ids.includes(id) && !accepted.includes(id)) lost.push({ query, kind, id })
  for (const id of accepted) {
    if (!ids.includes(id)) wrong.push({ query, kind, id })
    else if (!indexed.includes(id)) added.push({ query, kind, id })
  }
  assert(accepted.length <= 10 && accepted.length === new Set(accepted).size)
}
await clearCatalog()
const score = pick => ({
  positive: rows.filter(r => pick(r).some(id => r.ids.includes(id))).length,
  all: rows.filter(r => r.ids.length && r.ids.every(id => pick(r).includes(id))).length,
  falsePositive: rows.filter(r => !r.ids.length && pick(r).length).length,
})
const summary = { fingerprint, requests, size: rows.length, phases: previous.map((_, i) => score(r => r.phases[i])),
  indexed: score(r => r.indexed), withExplicitAction: score(r => r.accepted), added, lost, wrong }
const out = new URL('logs/r8-research/catalog/', root)
mkdirSync(out, { recursive: true })
writeFileSync(new URL('r8-ids.json', out), JSON.stringify({ summary, rows }, null, 2) + '\n')
console.log(JSON.stringify(summary))
assert.equal(requests, 0)
assert.equal(rows.length, 80)
assert.equal(rows.filter(r => !r.ids.length).length, 29)
assert.deepEqual(lost, [])
assert.deepEqual(wrong, [])
assert.equal(rows.filter(r => r.topic === '书名中间词' && r.scanned && r.ids.some(id => r.accepted.includes(id))).length, 7)
