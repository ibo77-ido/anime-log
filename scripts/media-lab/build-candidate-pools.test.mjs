import test from 'node:test'
import assert from 'node:assert/strict'
import { candidates, buildPool } from './build-candidate-pools.mjs'
import { validateSet } from './blind.mjs'

// 只用内存构造与采集结果同形的行；不依赖本机 logs，不运行采集或保存分支。
const uri = id => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` })
function binding(n, { title = `样本${n}`, date = '2020-01-01T00:00:00Z', count = 8,
  description = 'Chinese drama television series', form, genre, lang = 'zh' } = {}) {
  return {
    item: uri(`Q${n}`), label: { value: title }, date: { value: date }, count: { value: String(count) },
    article: { value: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}` },
    description: { value: description }, ...(form && { form: uri(form) }), ...(genre && { genre: uri(genre) }),
  }
}

const sample = {
  series: { description: 'British drama television series' },
  variety: { description: 'television game show', genre: 'Q846662' },
  documentary: { description: 'documentary film', form: 'Q11424' },
  novel: { description: 'Chinese web novel', form: 'Q1667921' },
  comic: { description: 'Japanese manga series', form: 'Q21198342' },
}

test('同一批混合输入：五类只保留本类实体，不凭题名或泛电视节目放行', () => {
  const input = Object.values(sample).map((options, i) => binding(800 + i, options))
  input.push(binding(805, { description: 'television program', genre: 'Q15416' }),
    binding(806, { description: 'documentary director', form: 'Q5' }),
    binding(807, { description: 'news interview talk show', genre: 'Q622812' }),
    binding(808, { description: 'Chinese drama television series', form: 'Q5' }))
  for (const [i, name] of Object.keys(sample).entries()) {
    assert.deepEqual(candidates(name, input).map(r => r.qid), [`Q${800 + i}`], name)
  }
  const graphic = binding(809, { description: 'graphic novel', form: 'Q725377' })
  assert.equal(candidates('comic', [graphic]).length, 1)
  assert.deepEqual(candidates('novel', [graphic]), [])
})

test('类型缺失或错配不拼空的 P31/P136 证据，电视剧查询本身已限定 P31', () => {
  for (const [name, { description }] of Object.entries(sample)) {
    const rows = candidates(name, [binding(801, { description })])
    if (name === 'series') assert.match(rows[0].evidence, /P31=Q5398426/)
    else assert.deepEqual(rows, [], name)
  }
  assert.deepEqual(candidates('variety', [binding(802, { description: 'game show', genre: 'Q15416' })]), [])
  assert.deepEqual(candidates('comic', [binding(803, { description: 'manga series', form: 'Q15416' })]), [])
})

test('同 QID 的新译本和旧版无论返回顺序都只取最早有效年份，不重复入池', () => {
  const edition = date => binding(820, { ...sample.novel, date })
  const rows = [edition('2025-01-01T00:00:00Z'), edition('1998-04-01'), edition('2014-02-02'), edition('1998-04-01')]
  for (const order of [rows, rows.toReversed()]) {
    const result = candidates('novel', order)
    assert.equal(result.length, 1)
    assert.equal(result[0].year, 1998)
    assert.match(result[0].evidence, /P577 返回中最早年=1998/)
    assert.match(result[0].target, / · 1998 · 小说 · /)
  }
  const english = binding(821, { form: 'Q8261', description: '2025 novel', lang: 'en', date: '2025-06-20' })
  assert.match(candidates('novel', [english])[0].evidence, /P7937=Q8261/)
  assert.deepEqual(candidates('novel', [english, { ...english, date: { value: '1980-01-01' } }]), [])
})

test('描述和消歧标题分别与作品年核对，不能只采信其中一个', () => {
  const wrong = [binding(830, { description: '2010 drama television series' }),
    binding(831, { title: '甲 (2008年电视剧)' }),
    binding(832, { title: '乙 (2009年电视剧)', description: '2020 drama television series' })]
  assert.deepEqual(candidates('series', wrong).map(r => r.qid), [])
})

test('真实日历日期、闰年及截至日；非法月份、日期、时间和混入的后缀不能参与取最早年', () => {
  for (const date of ['2000-02-29', '2024-02-29T00:00:00Z', '2026-12-25T20:00:00.000Z']) {
    assert.equal(candidates('series', [binding(840, { date })]).length, 1, date)
  }
  const invalid = ['0000-01-01', '1900-02-29', '2025-02-29', '2026-04-31T00:00:00Z', '2024-00-01', '2024-13-01',
    '2024-01-00', '2024-01-32', '2024-2-01', '2024-03-01extra', '2024-01-01T25:01:00Z', '2026-12-26', '2027-01-01', '', null, 20250101]
  for (const date of invalid) assert.equal(candidates('series', [binding(841, { date })]).length, 0, String(date))
  const [actual] = candidates('series', [binding(842, { date: '1900-02-29' }), binding(842, { date: '2024-01-01' })])
  assert.equal(actual.year, 2024)
})

test('开发词含繁体、标点及括号；已知开发 QID 即使换名、分季条目和伪来源也要剔除', () => {
  const invalid = [binding(850, { title: '開端 (電視劇)' }), binding(851, { title: '非・自然死亡' }),
    binding(108659445, { title: '另一个名字' }), binding(852, { title: '独立作品第二季' }),
    { ...binding(853), item: uri('Q0') }, { ...binding(854), article: { value: 'https://zh.wikipedia.org.example/wiki/甲' } }]
  assert.deepEqual(candidates('series', invalid).map(r => r.qid), [])
})

// 每层恰好满额。版本可选的消歧条目优先于长尾，额外样本不能改变该分层口径。
const batch = (start, size, options) => Array.from({ length: size }, (_, i) => binding(start + i, options(i)))
function groups() {
  return {
    热门: batch(1000, 25, () => ({ count: 10 })),
    近期: batch(2000, 20, i => ({ date: `${2024 + i % 3}-01-01` })),
    长尾: batch(3000, 25, i => ({ count: 1 + i % 6, date: '2023-12-31' })),
    别名: batch(4000, 15, i => ({ title: `書房${i}` })),
    版本: batch(5000, 15, i => ({ title: `旧作${i} (电视剧)`, date: `${2000 + i}-05-01` })),
  }
}
const flatten = parts => Object.values(parts).flat()
const draft = (qid, query) => ({ kind: '电视剧', query, target: `${query} · 2021 · 电视剧`,
  evidence: '离线草稿样本', expected: [`wikidata:item:${qid}`] })

test('五层配额、编号、真实别名、长尾边界及版本年份准确且生成结果可重现', () => {
  const data = flatten(groups())
  const copy = structuredClone(data)
  const pool = buildPool('series', [], data)
  assert.deepEqual(data, copy)
  assert.equal(validateSet(pool).digest, validateSet(buildPool('series', [], data.toReversed())).digest)
  assert.deepEqual(pool.map(r => r.id), Array.from({ length: 100 }, (_, i) => `ser${String(i + 1).padStart(3, '0')}`))
  const expected = { 热门: 25, 近期: 20, 长尾: 25, 别名: 15, 版本: 15 }
  assert.deepEqual(pool.map(r => r.group), Object.entries(expected).flatMap(([g, n]) => Array(n).fill(g)))
  assert.equal(new Set(pool.flatMap(r => r.expected)).size, 100)
  for (const r of pool) {
    const n = Number(r.expected[0].split(':Q')[1])
    assert.equal(r.group, Object.keys(expected)[Math.floor(n / 1000) - 1])
    if (r.group === '近期') assert.match(r.target, / · 202[456] · /)
    if (r.group === '长尾') assert.match(r.evidence, /最早年=2023，站点链接数=[1-6]；/)
    if (r.group === '别名') assert.equal(r.query, `書房${n - 4000}`)
    if (r.group === '版本') {
      assert.equal(r.query, `旧作${n - 5000} ${2000 + n - 5000}`)
      assert.ok(r.evidence.includes(`P580 返回中最早年=${2000 + n - 5000}`))
    }
  }
})

test('草稿也隔离错品类、开发词和开发 ID；排除清单对草稿与采集同时生效，跨层不重复', () => {
  const g = groups()
  const drafts = [{ ...draft('Q9100', '错品类'), kind: '小说' }, draft('Q9101', '开端'),
    draft('Q108659445', '改名开发项'), draft('Q9102', '暂缓草稿'), draft('Q2000', '与近期同标识'),
    draft('Q9103', '样本2001'), draft('Q9104', '保留草稿')]
  const pool = buildPool('series', drafts, flatten(g), new Set(['Q9102', 'Q1000']))
  const hot = pool.filter(r => r.group === '热门')
  assert.equal(hot[0].query, '保留草稿')
  assert.deepEqual(hot.slice(1).map(r => r.query), g.热门.slice(1).map(x => x.label.value))
})

test('任意一层名额不足都必须报具体缺口；即使有充足的其他层也不补位', () => {
  for (const group of Object.keys(groups())) {
    const g = groups()
    g[group].pop()
    // 年份早于 2024 的长尾本身也是可用版本；测版本不足时以多余近期项替换它们。
    if (group === '版本') g.长尾 = batch(6000, 25, () => ({ date: '2024-01-01' }))
    const extras = batch(7000, 8, () => ({ date: group === '近期' ? '2022-09-30' : '2024-01-01', count: 7 }))
    const data = [...flatten(g), ...extras]
    assert.ok(data.length > 100)
    assert.throws(() => buildPool('series', [], data), new RegExp(`电视剧「${group}」仍缺 1 项`))
  }
})
