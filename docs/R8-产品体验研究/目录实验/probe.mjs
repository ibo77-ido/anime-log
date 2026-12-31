import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { Socket } from 'node:net'
import { examples, fiction } from './fixtures.mjs'
import { originals, first, sourceCounts, mutations, aliasOnly, extraQuery } from './replay.mjs'

let blocked = 0
function offline() { blocked++; throw Error('本实验禁止访问网络') }
globalThis.fetch = offline
Socket.prototype.connect = offline
assert(indexedDB instanceof IDBFactory)
assert.deepEqual(await indexedDB.databases(), [])
const root = new URL('../../../', import.meta.url)
const script = 'docs/R8-产品体验研究/目录实验/'
const read = path => readFileSync(new URL(path, root), 'utf8')
const hash = path => createHash('sha256').update(read(path).trim().replaceAll('\r\n', '\n')).digest('hex')
const inputs = ['src/lib/mediaCatalog.ts', 'src/lib/mediaQuery.ts', 'shared/media-discovery.mjs',
  'scripts/media-lab/snapshot.ndjson', 'docs/番账-源站抽测48例-20261223.csv',
  'scripts/media-lab/snapshot.mjs', 'scripts/media-lab/cases.mjs',
  ...['fixtures', 'controls', 'replay', 'probe'].map(name => script + name + '.mjs')]
const fingerprints = () => Object.fromEntries(inputs.map(path => [path, hash(path)]))
const before = fingerprints()
// Node 24 直接去类型；只补该模块唯一省略的 .ts 后缀，不转写产品代码。
const catalogURL = new URL('src/lib/mediaCatalog.ts', root)
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL === catalogURL.href && specifier === './mediaQuery') return next('./mediaQuery.ts', context)
  return next(specifier, context)
} })
const { importCatalog, localMatches, clearCatalog, activeCatalog } = await import(catalogURL)
hooks.deregister()
const { compare } = await import('./controls.mjs')
const arms = ['A', 'B', 'C', 'D']
function score(rows) {
  const pos = rows.filter(r => r.ids?.length)
  const neg = rows.filter(r => r.ids?.length === 0)
  const per = arm => {
    const extra = r => r[arm].filter(id => !r.ids.includes(id))
    const all = r => r.ids.every(id => r[arm].includes(id))
    return {
      top1: pos.filter(r => r.ids.includes(r[arm][0])).length,
      any10: pos.filter(r => r[arm].some(id => r.ids.includes(id))).length,
      all10: pos.filter(all).length,
      exactSet: pos.filter(r => all(r) && !extra(r).length).length,
      extraPositiveQueries: pos.filter(r => extra(r).length).length,
      negativeHits: neg.filter(r => r[arm].length).length,
      negativeItems: neg.reduce((n, r) => n + r[arm].length, 0),
    }
  }
  return { positive: pos.length, negative: neg.length, unlabelled: rows.length - pos.length - neg.length,
    ...Object.fromEntries(arms.map(a => [a, per(a)])) }
}

async function run(catalog, groups) {
  assert.equal(await activeCatalog(), undefined)
  const lines = ['番账离线目录 v1', ...catalog.map(r => JSON.stringify(r)), '总计 ' + catalog.length]
  const size = await importCatalog(new Blob([lines.join('\n') + '\n']))
  assert.equal(size, catalog.length)
  assert.equal((await activeCatalog()).count, size)
  const pool = catalog.map(row => ({ ...row, source: 'bgm', sourceType: 'subject' }))
  const local = async (kind, raw) => (await localMatches(kind, raw)).map(h => h.sourceId)
  const results = {}
  for (const [name, cases] of Object.entries(groups)) {
    const rows = []
    for (const example of cases) {
      const response = await compare(example, pool, local)
      for (const list of [example.ids ?? [], ...arms.map(a => response[a])]) {
        assert(list.length <= 10 && new Set(list).size === list.length)
        for (const id of list) assert(pool.some(r => r.sourceId === id && r.kind === example.kind), example.query + ': ' + id)
      }
      rows.push({ ...example, ...response })
    }
    const byTopic = Object.fromEntries([...new Set(rows.map(r => r.topic))].map(topic =>
      [topic, score(rows.filter(r => r.topic === topic))]))
    results[name] = { size, summary: score(rows), byTopic, rows }
  }
  await clearCatalog()
  assert.equal(await activeCatalog(), undefined)
  return results
}
const groups = {
  ...await run(fiction, { fiction: examples }),
  ...await run(first, { original: originals, derived: mutations }),
  ...await run(aliasOnly, { extra: extraQuery }),
}
assert.deepEqual((await indexedDB.databases()).map(d => d.name), ['anime-log-media-catalog'])
assert.equal(blocked, 0)
assert.deepEqual(fingerprints(), before, '运行期间输入变更，请重跑')
const version = name => JSON.parse(read('node_modules/' + name + '/package.json')).version
const output = {
  environment: { node: process.version, dexie: version('dexie'), fakeIndexedDB: version('fake-indexeddb'), blocked },
  sha256TrimLF: before, sourceCounts,
  arms: { A: '产品 localMatches，前十', B: 'A 空时兼容显式作者格式/单作者精确列举',
    C: 'B 空时对至少三个字母或汉字的题名键做同类全池 rankMedia（保留年份、作者）',
    D: 'C 空时试裸作者、两词、合著逗号、部分标点折叠等宽松边界' },
  scoring: '逐查询；ids 为目标集合，[] 应空，null 不计。公开原词标注不完备，只看目标位置，不把额外 ID 判错。各组不混算。',
  groups,
}
const outputDir = new URL('logs/r8-research/catalog/', root)
mkdirSync(outputDir, { recursive: true })
writeFileSync(new URL('comparison.json', outputDir), JSON.stringify(output, null, 2) + '\n')
for (const [name, group] of Object.entries(groups)) {
  const report = (label, s) => console.log(label, s.positive, s.negative, s.unlabelled,
    ...arms.map(a => [s[a].top1, s[a].any10, s[a].all10, s[a].exactSet, s[a].negativeHits, s[a].negativeItems].join('/')))
  report(name, group.summary)
  if (name === 'fiction' || name === 'original') for (const [topic, summary] of Object.entries(group.byTopic)) report(topic, summary)
  for (const r of group.rows) {
    if (!r.ids || !r.ids.length && r.D.length || r.ids.length && !r.ids.every(id => r.A.includes(id)) ||
        name !== 'original' && r.A.some(id => !r.ids.includes(id))) console.log(r.query, JSON.stringify([r.ids, ...arms.map(a => r[a])]))
  }
}
