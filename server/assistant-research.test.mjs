import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAssistantResearch } from './assistant-research.mjs'

const signal = new AbortController().signal
const turnId = 'test-turn'
const episode = (id, sort, fields = {}) => ({ id, subject_id: 20, sort, type: 0, ...fields })
const run = (research, clues, offset = 0, subject = 20, currentSignal = signal) =>
  research.run({ kind: 'episodes', args: { subject, offset, clues } }, currentSignal, turnId)
const receipt = (research, fact) => research.resolveFact('episodes', fact.receipt, turnId)

function fixture(data, total = data.length) {
  return createAssistantResearch({ fetchCatalog: async () => ({ data, total }) })
}

test('短日文、兼容字形与组合字符可以命中，引用仍是未改写的原文', async () => {
  const desc = '帰り道、𠮷田は駅で 「カ\u3099ラスの傘」を見つけ、仲間と別れる。'
  const research = fixture([episode(1, 1, { desc: '帰り道、河原で仲間と別れを告げる。' }), episode(2, 2, { desc })])
  const { facts, note } = await run(research, '駅、ｶﾞﾗｽ，𠮷')
  assert.equal(facts[0].url, 'https://bgm.tv/ep/2')
  assert.equal(receipt(research, facts[0]).plot, desc)
  assert.match(facts[0].detail, /简介匹配 3 个线索词/u)
  assert.match(note, /简介命中 1 条/u)
  assert.ok(!Object.hasOwn(facts[0], 'plot'))
  const short = await run(research, '𠮷')
  assert.equal(short.facts[0].url, 'https://bgm.tv/ep/2')
})

test('短拉丁线索不误命中英文词内，等价线索不重复计分', async () => {
  const continued = 'She said the train had stopped before dawn.'
  const exact = '夜班列车上，ＡＩ协助他们恢复了车站的广播。'
  const research = fixture([episode(1, 1, { desc: continued }), episode(2, 2, { desc: exact })])
  const { facts } = await run(research, 'AI,ａｉ,ai,!!!')
  assert.equal(facts[0].url, 'https://bgm.tv/ep/2')
  assert.match(facts[0].detail, /简介匹配 1 个线索词/u)
  assert.equal(receipt(research, facts[1]).plot, '')
})

test('长简介的晚段原文优先于标题候选，摘录不被前面的短线索拖走', async () => {
  const scene = '夜明け、二人は改札で別れると決め、約束の手紙をそっと渡した。'
  const desc = `駅で待つ。${'二人は何も知らず旅を続けた。'.repeat(450)}\n\n${scene}`
  const research = fixture([
    ...Array.from({ length: 8 }, (_, i) => episode(i + 1, i + 1, { name: '駅、改札で別れる', desc: 'いつもの帰り道で友達と楽しく話す。' })),
    episode(9, 9, { name: '旅の終わり', desc }),
  ])
  const { facts, note } = await run(research, '駅,改札で別れる')
  assert.equal(facts.length, 8)
  assert.equal(facts[0].url, 'https://bgm.tv/ep/9')
  const plot = receipt(research, facts[0]).plot
  assert.ok(desc.includes(plot))
  assert.ok(plot.slice(0, 120).includes(scene))
  assert.match(facts[0].detail, /改札で別れる/u)
  assert.equal(receipt(research, facts[1]).plot, '')
  assert.match(note, /标题线索命中 8 条/u)
  assert.match(note, /仅展示 8 条/u)
})

test('只有标题命中、简介过短或完全不命中时保留浏览候选，不生成剧情引用', async () => {
  const research = fixture([
    episode(1, 1, { name_cn: '车站', desc: '两个朋友早上都在河边放风筝。' }),
    episode(2, 2, { name: '午后', desc: '车站。' }),
    episode(3, 3, { name: '夜空', desc: '周末一大家子在山间生火过夜。' }),
  ])
  const weak = await run(research, '车站')
  assert.equal(weak.facts.length, 3)
  assert.ok(weak.facts.every(fact => receipt(research, fact).plot === ''))
  assert.match(weak.note, /无可引用的剧情摘录/u)
  assert.match(weak.facts.find(f => f.episode === 1).detail, /仅标题匹配/u)
  const miss = await run(research, '海边重逢')
  assert.match(miss.note, /简介和标题均未命中/u)
  assert.ok(miss.facts.every(fact => receipt(research, fact).plot === ''))
  const unfiltered = await run(research, null)
  assert.match(unfiltered.note, /未提供剧情线索/u)
  assert.equal(receipt(research, unfiltered.facts[0]).plot, '两个朋友早上都在河边放风筝。')
})

test('同季内集号不跨条目借简介，可信回执仍绑定工具、轮次且会过期', async () => {
  const data = [
    episode(101, 1, { ep: 1, subject_id: 10, desc: '两个人在古老车站向对方告别' }),
    episode(201, 31, { ep: 1, name_cn: '车站', desc: '回家后他才发现朋友寄来的信。' }),
    episode(202, 32, { ep: 2, type: 1, desc: '两个人在古老车站向对方告别' }),
  ]
  let now = 0
  const research = createAssistantResearch({ clock: () => now, fetchCatalog: async () => ({ data }) })
  const { facts: [wrong], facts } = await run(research, '车站')
  assert.equal(facts.length, 1)
  assert.equal(wrong.subject, 20)
  assert.equal(wrong.episode, 1)
  assert.equal(receipt(research, wrong).plot, '')
  const { facts: [right] } = await run(research, '车站', 0, 10)
  assert.equal(right.episode, 1)
  assert.match(receipt(research, right).plot, /古老车站/u)
  assert.equal(research.resolveFact('episodes', right.receipt, 'other-turn'), null)
  assert.equal(research.resolveFact('catalog', right.receipt, turnId), null)
  now += 3 * 60_000
  assert.equal(receipt(research, right), null)
})

test('分集接口错误不作空结果缓存，空页短缓存，之后重查并说明部分覆盖', async () => {
  let now = 0
  let requests = 0
  const research = createAssistantResearch({ clock: () => now, fetchCatalog: async () => {
    switch (++requests) {
      case 1: return { error: { message: 'temporary' }, total: 0, data: [] }
      case 2: return { data: [], total: 0 }
      default: return { data: [episode(1, 1, { desc: '少女在月台与故人道别。' })], total: 101 }
    }
  } })
  const failure = await run(research, '月台')
  assert.deepEqual(failure.facts, [])
  assert.match(failure.note, /暂时无法取得；这不等于没有匹配/u)
  const empty = await run(research, '月台')
  assert.deepEqual(empty.facts, [])
  assert.match(empty.note, /本页未返回分集/u)
  await run(research, '少女')
  assert.equal(requests, 2)
  now = 46_000
  const recovered = await run(research, '月台')
  assert.equal(requests, 3)
  assert.match(recovered.note, /下一页偏移 100/u)
  const warm = await run(research, '少女')
  assert.match(warm.note, /复用近期分集资料/u)
  assert.match(warm.facts[0].detail, /少女/u)
  assert.equal(requests, 3)
})

test('后页取到了分集但首页编号校核失败时，保留候选而不猜季内编号', async () => {
  const research = createAssistantResearch({ fetchCatalog: async route => {
    if (route.endsWith('offset=0')) throw new Error('missing first page')
    return { data: [episode(401, 131, { ep: 101, desc: '少女在月台与故人道别。' })], total: 101 }
  } })
  const result = await run(research, '月台', 100)
  assert.equal(result.facts.length, 1)
  assert.equal(result.facts[0].episode, undefined)
  assert.match(result.facts[0].title, /条目内编号未知/u)
  assert.match(result.note, /首页编号依据未取得/u)
})

test('目录和网页工具分别说明失败、空返回、不可用条目与有限候选', async () => {
  const browser = [
    Response.json({ type: 'error', web: { results: [] } }),
    Response.json({ type: 'search', web: { results: 'wrong-type' } }),
    Response.json({ type: 'search' }),
    Response.json({ type: 'search', web: { results: [null, { url: 'file:///example.html' }] } }),
    Response.json({ web: { results: [{ url: 'https://example.test/first', title: '候选', description: '提到了第八集' }] } }),
  ]
  const search = createAssistantResearch({ webKey: 'test-only', fetchWeb: async url => {
    assert.equal(url.hostname, 'api.search.brave.com')
    return browser.shift()
  }, fetchCatalog: async (_route, _signal, { keyword }) => {
    if (keyword === '错误') return { error: {}, data: [] }
    if (keyword === '空') return { data: [] }
    if (keyword === '无效') return { data: [{ id: 0, name: '无效候选' }] }
    return { total: 12, data: [{ id: 5, name: '作品候选' }] }
  } })
  const catalog = keyword => search.run({ kind: 'catalog', args: { keyword } }, signal, turnId)
  assert.match((await catalog('错误')).note, /暂时无法取得/u)
  assert.match((await catalog('空')).note, /未返回匹配/u)
  assert.match((await catalog('无效')).note, /没有可用的作品条目/u)
  assert.match((await catalog('候选')).note, /仅展示本页/u)
  const web = () => search.run({ kind: 'web', args: { query: '公开标题' } }, signal, turnId)
  assert.match((await web()).note, /暂时无法取得/u)
  assert.match((await web()).note, /暂时无法取得/u)
  assert.match((await web()).note, /未返回网页候选/u)
  assert.match((await web()).note, /没有可用的网页链接/u)
  const result = await web()
  assert.equal(result.facts.length, 1)
  assert.match(result.note, /没有阅读网页全文/u)
  assert.match(result.note, /不作为查证集号的单独依据/u)
})
