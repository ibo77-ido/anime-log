import assert from 'node:assert/strict'
import test from 'node:test'
import { withWikiYear } from '../shared/media-wiki-year.mjs'

const hit = Object.freeze({ kind: 'movie', source: 'wikidata', sourceType: 'item', sourceId: 'Q42',
  title: '远岚', aliases: ['远山'], biliMediaId: '37', year: '' })
const entity = claims => ({ id: 'Q42', type: 'item', claims })
const instance = (id, property = 'P31') => ({ rank: 'normal', mainsnak: { property, snaktype: 'value', datatype: 'wikibase-item',
  datavalue: { type: 'wikibase-entityid', value: { id } } } })
function date(property, time = '+2000-00-00T00:00:00Z', precision = 9, extra = {}) {
  const value = { time, precision, before: 0, after: 0, timezone: 0, calendarmodel: 'http://www.wikidata.org/entity/Q1985727', ...extra }
  return { type: 'statement', rank: 'normal', mainsnak: { property, snaktype: 'value', datatype: 'time', datavalue: { type: 'time', value } } }
}
const publication = date('P577')
const broadcast = date('P580', '+1999-12-00T00:00:00Z', 10)
const both = { P577: [publication], P580: [broadcast] }

test('只补同一 QID 的资料，保留其他字段且不修改输入', () => {
  const details = entity(both), original = structuredClone(details)
  const updated = withWikiYear(hit, details)
  assert.deepEqual(updated, { ...hit, year: '2000' })
  assert.equal(updated.aliases, hit.aliases)
  assert.deepEqual(details, original)
  assert.equal(withWikiYear(updated, details), updated)
  assert.equal(withWikiYear({ kind: 'novel', source: 'wikipedia', sourceId: 'Q42' }, details).year, '2000')
  for (const bad of [null, {}, { entities: { Q42: details } }, { ...details, id: 'Q43' }, { ...details, missing: '' },
    { ...details, invalid: '' }, { ...details, type: 'property' }, entity(null), entity({ P577: publication })]) {
    assert.equal(withWikiYear(hit, bad), hit)
  }
  for (const id of [undefined, 42, ['Q42'], '42', 'Q0', 'Q042', 'q42', 'Q42 ', 'Q12345678901234567890']) {
    const item = { ...hit, sourceId: id }
    assert.equal(withWikiYear(item, { ...details, id }), item)
  }
  for (const item of [{ ...hit, source: 'bgm' }, { ...hit, sourceType: 'book' }, { ...hit, kind: 'other' }]) {
    assert.equal(withWikiYear(item, details), item)
  }
})

test('电影和小说只看发行，电视剧和综艺只看首播，不能拿另一种日期兜底', () => {
  for (const kind of ['movie', 'novel', 'series', 'variety']) {
    const item = { kind, sourceId: 'Q42' }
    const published = kind === 'movie' || kind === 'novel'
    assert.equal(withWikiYear(item, entity(both)).year, published ? '2000' : '1999')
    assert.equal(withWikiYear(item, entity(published ? { P580: [broadcast] } : { P577: [publication] })), item)
  }
})

test('纪录片按有效 P31 区分电影和电视，体裁、失效实例及矛盾分类不能代替载体', () => {
  const item = { ...hit, kind: 'documentary' }
  for (const [ids, expected] of [
    [['Q11424'], '2000'], [['Q93204'], '2000'], [['Q5398426'], '1999'], [['Q15416', 'Q93204'], '1999'],
    [['Q11424', 'Q5398426'], ''], [[], ''],
  ]) {
    const P31 = [...ids.map(id => instance(id)), { ...instance('Q11424'), rank: 'deprecated' }, { ...instance('Q15416'), qualifiers: { P582: [{}] } }]
    assert.equal(withWikiYear(item, entity({ ...both, P31, P136: [instance('Q93204', 'P136')] })).year, expected, ids.join(','))
  }
  assert.equal(withWikiYear(item, entity({ P31: [instance('Q11424')], P580: [broadcast] })), item)
  assert.equal(withWikiYear(item, entity({ P31: [instance('Q5398426')], P577: [publication] })), item)
})

test('漫画兼容出版或连载；跨属性异年不猜，重复同年可用', () => {
  const item = { ...hit, kind: 'manga' }
  assert.equal(withWikiYear(item, entity({ P580: [broadcast] })).year, '1999')
  assert.equal(withWikiYear(item, entity({ P577: [publication] })).year, '2000')
  assert.equal(withWikiYear(item, entity({ ...both, P580: [date('P580')] })).year, '2000')
  assert.equal(withWikiYear(item, entity(both)).year, '')
})

test('正常和优先声明同等核对，冲突清空已有年份，无可用数据原样返回', () => {
  const earlier = { ...date('P577', '+1999-12-31T00:00:00Z', 11), rank: 'preferred' }
  const known = { ...hit, year: '2000' }
  for (const P577 of [[earlier, publication], [publication, earlier], [earlier]]) {
    assert.deepEqual(withWikiYear(known, entity({ P577 })), hit)
  }
  assert.equal(withWikiYear(hit, entity({ P577: [publication, earlier] })).year, '')
  assert.equal(withWikiYear(known, entity({ P577: [{ ...earlier, rank: 'deprecated' }] })), known)
  assert.equal(withWikiYear(hit, entity({ P577: [publication, date('P577', '+2000-02-29T00:00:00Z', 11)] })).year, '2000')
})

test('忽略无效声明、未知值以及终止、部分、分集、重播、地区等限定，不干扰整部作品的日期', () => {
  const other = date('P577', '+2024-01-01T00:00:00Z', 11)
  const snak = other.mainsnak
  const ignored = [null, {}, { ...other, type: 'claim' }, { ...other, rank: 'deprecated' }, { ...other, rank: undefined },
    ...[{ property: 'P580' }, { snaktype: 'novalue' }, { snaktype: 'somevalue' }, { datatype: 'string' },
      { datavalue: { ...snak.datavalue, type: 'string' } }, { datavalue: null }].map(change => ({ ...other, mainsnak: { ...snak, ...change } })),
    ...['P582', 'P518', 'P1545', 'P4908', 'P3831', 'P291', 'P17', 'P1001', 'P437', 'P1480'].map(key => ({ ...other, qualifiers: { [key]: [{}] } })),
    { ...other, 'qualifiers-order': ['P291'] }]
  assert.equal(withWikiYear(hit, entity({ P577: ignored, P582: [date('P582')] })), hit)
  assert.equal(withWikiYear(hit, entity({ P577: [...ignored, publication] })).year, '2000')
})

test('校验完整时间、精度、占位月日、闰年和不确定区间', () => {
  for (const [time, precision, extra] of [
    ['+2000-00-00T00:00:00Z', 8], ['+2000-01-01T00:00:00Z', '11'], ['+2000-01-01T00:00:00Z', 9.5],
    ['+2000-01-01T00:00:00Z', 15], ['+2000-00-00T00:00:00Z', 10], ['+2000-01-00T00:00:00Z', 11],
    ['+2000-00-01T00:00:00Z', 9], ['+2000-13-01T00:00:00Z', 11], ['+1900-02-29T00:00:00Z', 11],
    ['+2000-04-31T00:00:00Z', 11], ['+2000-01-01T24:00:00Z', 14], ['+2000-01-01T00:60:00Z', 14],
    ['+2000-01-01T00:00:60Z', 14], ['+2000-01-01T00:00:00Z?', 11], ['+2000', 9], ['2000-00-00T00:00:00Z', 9],
    ['-2000-01-01T00:00:00Z', 11], ['+0000-00-00T00:00:00Z', 9], ['+9999-00-00T00:00:00Z', 9], [null, 9],
    [undefined, 9, { before: 1 }], [undefined, 9, { after: 1 }], [undefined, 9, { precision: undefined }],
    [undefined, 9, { calendarmodel: 'unknown' }],
  ]) {
    assert.equal(withWikiYear(hit, entity({ P577: [date('P577', time, precision, extra)] })), hit, `${time} / ${precision}`)
  }
  for (const [time, precision] of [['+1605-00-00T00:00:00Z', 9], ['+2000-02-29T00:00:00Z', 11], ['+2024-06-30T12:30:59Z', 14]]) {
    assert.equal(withWikiYear(hit, entity({ P577: [date('P577', time, precision)] })).year, time.slice(1, 5))
  }
})
