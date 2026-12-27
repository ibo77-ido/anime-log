import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { parseIqiyiSearch } from '../../server/external.mjs'
import { cases } from './cases.mjs'

// 可选：从首测原始记录重新提取最小回放包。排除简介、封面、账号字段、私有协议及短视频文案。
const dir = process.argv[2]
assert(dir, '请指定 20261224 首测录制目录，日常回放不需要此步骤')
const read = file => readFileSync(join(dir, file), 'utf8')
const rows = file => read(file + '.ndjson').trim().split(/\r?\n/).map(JSON.parse)
const bg = [...rows('bg'), ...rows('bg-challenge')]
const extra = rows('extra')
const iq = rows('iq')
function capture(r) {
  if (r.err) return { error: /timed out/i.test(r.err) ? 'timeout' : /ConnectionReset/.test(r.err) ? 'reset' : 'network' }
  assert.equal(r.status, 200)
  return { ms: r.ms, items: r.rows.map(([name, , platform, date, id]) => [String(id), name, platform, date?.slice(0, 4) ?? null]) }
}
function compactIq(row) {
  const r = iq.find(r => r.i === row.id && r.q === row.query)
  assert.equal(r.status, 200)
  const raw = JSON.parse(read(`iq${row.id}.json`))
  const cards = raw.data.templates.filter(c => c.albumInfo)
  const templates = []
  for (const [index, { template, albumInfo: a }] of cards.entries()) {
    if (![101, 102, 103, 104].includes(template)) continue
    assert(index < 10, '存在前十之外的专辑卡，需复核范围')
    const { title, channel, siteId, qipuId, subscriptContent, startUpdateTime, pageUrl } = a
    const albumInfo = { title, channel, siteId, qipuId: String(qipuId), subscriptContent, startUpdateTime }
    if (a.year?.value) albumInfo.year = { value: String(a.year.value) }
    const album = a.playUrl?.match(/(?:^|;)albumid=(\d+)(?:;|$)/)?.[1]
    if (album) albumInfo.playUrl = `albumid=${album}`
    if (pageUrl && !/[?#]/.test(pageUrl)) albumInfo.pageUrl = pageUrl
    else if (/^https:\/\/www\.iqiyi\.com\/common\/redirect\.html\?url=https%3A%2F%2Fv\.qq\.com%2Fx%2Fcover%2F\w+%2F\w+\.html$/.test(pageUrl)) albumInfo.pageUrl = pageUrl
    templates.push({ rank: index + 1, template, albumInfo })
  }
  const identities = json => parseIqiyiSearch(json, row.query).map(x => [x.title, String(x.seasonId)])
  assert.deepEqual(identities({ data: { templates } }), identities(raw), `精简改变了 ${row.id} 的旧解析结果`)
  return { ms: r.ms, templates }
}
const result = cases.map(row => {
  const match = r => r.i === row.id && r.q === row.query
  const first = bg.find(match)
  assert.equal(first.c, row.kind)
  const item = { id: row.id, query: row.query, bg: capture(first) }
  if (row.retry) item.retry = capture(extra.find(match))
  if (row.id === 31) item.alias = { query: '航海王', ...capture(extra.find(r => r.q === '航海王')) }
  if (row.id <= 24) item.iq = compactIq(row)
  return item
})
writeFileSync(new URL('snapshot.ndjson', import.meta.url), result.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' })
console.log('首测提取完毕：', result.length, '条；24 份精简前后旧解析器的有序标题与 ID 均一致。')
