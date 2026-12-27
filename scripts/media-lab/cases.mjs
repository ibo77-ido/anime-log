// 此处只消费固定、已人工标注的开发样本，不读用户番库，也不接受外部 URL。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const csv = readFileSync(new URL('../../docs/番账-源站抽测48例-20261223.csv', import.meta.url), 'utf8')
  .trim().replaceAll('\r\n', '\n')
// 仅这份无引号、无嵌入逗号的固定表可按列切；改标前先复核。
assert.equal(createHash('sha256').update(csv).digest('hex'),
  '4a8ba99482d9165d37940d20bda55d46639f230c6153043a98395f20721d8cbe', '48 例人工表已变更')
export const cases = csv.split('\n').slice(1).map(line => {
  const cols = line.split(',')
  assert.equal(cols.length, 18)
  const [id, , kind, query, status, , retry, bgRank, , bgId, iqRank, iqTitle, kept, , book, first, eventual, note] = cols
  return { id: +id, kind, query, status, retry, bgRank: +bgRank, bgId, iqRank: +iqRank, iqTitle,
    kept: kept === '1', book: book === '1', first: first === '1', eventual: eventual === '1', note }
})
export const kinds = [...new Set(cases.map(row => row.kind))]
// 额外时段才确认的 ID，不能回填原词成绩。没有经复核 ID 的项一律待判。
export const probes = [1, 7, 14, 23, 38, 31].map(id => {
  const row = cases.find(c => c.id === id)
  return { id, kind: row.kind, query: row.query, target: ({ 7: '388982', 31: '3510' })[id] || row.bgId }
})
probes.push({ ...probes.at(-1), query: '航海王', alias: true })
