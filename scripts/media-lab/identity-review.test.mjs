// 仅重放本次公开身份证据。更新候选必须重新绑定原始指纹，补证不能把自动规则未通过项改为通过。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { auditRow } from './audit-candidate-identities.mjs'
import { validateSet } from './blind.mjs'
import { kinds } from './cases.mjs'

const read = name => readFileSync(new URL('../../docs/media-evaluation/' + name, import.meta.url), 'utf8')
test('六类候选按原指纹离线重判；每条补证对应同一目标且不改自动成绩', () => {
  const { pools, supplements } = JSON.parse(read('identity-review.json'))
  const facts = read('identity-facts.ndjson').trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.deepEqual(pools.map(p => p.kind).sort(), [...kinds].sort())
  const pending = []
  let index = 0
  for (const { file, kind, digest, passed } of pools) {
    const labels = JSON.parse(read(file))
    assert.deepEqual(validateSet(labels), { kind, digest })
    let count = 0
    for (const label of labels) {
      const entity = facts[index++]
      assert.equal(entity.id, label.id)
      assert.ok(label.expected.includes('wikidata:item:' + entity.qid))
      const result = auditRow(label, kind, entity)
      if (result.pass) count++
      else {
        assert.deepEqual(result.reasons, [`缺少${kind}作品身份证据`])
        pending.push({ id: label.id, qid: entity.qid, title: label.target.split(' · ')[0] })
      }
    }
    assert.equal(count, passed, kind)
  }
  assert.equal(index, facts.length)
  assert.deepEqual(supplements.map(({ id, qid, title, basis, url }) => {
    assert.ok(basis.trim() && new URL(url).protocol === 'https:')
    return { id, qid, title }
  }), pending)
})
