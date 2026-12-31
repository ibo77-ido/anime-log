import assert from 'node:assert/strict'
// 两个只读模块会先校验 NDJSON 和 CSV 的固定 SHA-256；不加载联网探针。
import { captures } from '../../../scripts/media-lab/snapshot.mjs'
import { cases } from '../../../scripts/media-lab/cases.mjs'

const kinds = new Map([['小说', 'novel'], ['漫画', 'manga']])
assert.equal(captures.length, 48)
assert.equal(cases.length, captures.length)
const primary = []
export const originals = []
for (const [i, c] of cases.entries()) {
  const row = captures[i]
  assert.deepEqual([row.id, row.query], [c.id, c.query])
  if (!kinds.has(c.kind)) continue
  assert.equal(c.status, '200')
  assert(!row.bg.error && !row.retry)
  if (c.bgId) {
    const item = row.bg.items[c.bgRank - 1]
    assert.equal(item[0], c.bgId)
    assert.equal(item[2], c.kind)
  }
  primary.push(...row.bg.items)
  originals.push({ capture: c.id, topic: c.kind, query: c.query, kind: kinds.get(c.kind),
    ids: c.bgId ? [c.bgId] : null, sourceRank: c.bgRank || null })
}
assert.equal(originals.length, 24)
function toCatalog(items) {
  const unique = new Map()
  for (const [sourceId, title, platform, year] of items) {
    if (!kinds.has(platform)) continue
    const row = { sourceId, title, kind: kinds.get(platform), year: year ?? '', author: '', originalTitle: '', aliases: [], region: '' }
    if (unique.has(sourceId)) assert.deepEqual(unique.get(sourceId), row)
    unique.set(sourceId, row)
  }
  return [...unique.values()]
}
export const first = toCatalog(primary)
export const sourceCounts = { primary: primary.length, reading: primary.filter(r => kinds.has(r[2])).length, unique: first.length }
const extra = captures.find(r => r.id === 31).alias
assert.equal(extra.query, '航海王')
assert.deepEqual(extra.items[0].slice(0, 3), ['3510', '航海王', '漫画'])
assert(!first.some(r => r.sourceId === '3510'))
export const aliasOnly = toCatalog(extra.items)
export const extraQuery = [{ capture: 31, topic: '另查航海王的独立小目录', query: '海贼王', kind: 'manga', ids: ['3510'] }]

// 只依录制可见题名/卷标/年份定目标。后造的本机词，绝非站点查词或独立样本。
export const mutations = [
  [25, 'novel', '三体２：黑暗森林', '9586'], [25, 'novel', '三体Ⅱ：死神永生'],
  [30, 'novel', '精神病院', '423788'], [33, 'manga', '一人之下 第０２册', '305470'],
  [36, 'manga', '夏目友人帳 第二卷', '13578'], [39, 'novel', '我有一座冒险屋 １１：生死迷藏', '265363'],
  [40, 'novel', '我不是戏神 第四卷'], [42, 'novel', '全球高考Ⅱ：別對我閉眼', '328349'],
  [43, 'manga', '狐妖小红娘（２０１６）', '153124'], [43, 'manga', '狐妖小红娘 2024', '550666'],
  [43, 'manga', '狐妖小红娘 2020'], [45, 'manga', '快把我哥带走 第２卷：分秒必争', '214801'],
  [45, 'manga', '快把我哥带走 第２卷：约会篇'], [48, 'manga', '天成为公', '271010'],
].map(([capture, kind, query, id]) => {
  if (id) assert(captures[capture - 1].bg.items.some(r => r[0] === id && kinds.get(r[2]) === kind))
  return { capture, kind, query, topic: '公开题名派生', ids: id ? [id] : [] }
})
