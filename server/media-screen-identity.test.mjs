import assert from 'node:assert/strict'
import test from 'node:test'
import { requestMedia } from '../shared/media-discovery.mjs'
import { screenPages } from '../shared/media-screen.mjs'
import { verifyBookIdentity, wikidataItems, wikipediaItems } from '../shared/media-wikidata.mjs'

// 全部故意同名，只能用当前对象的描述和声明分类。
const title = '远岚'
const kinds = ['movie', 'series', 'documentary', 'variety', 'novel', 'manga']
const search = descriptions => ({ success: 1, searchinfo: { search: title },
  search: descriptions.map((description, i) => ({ id: `Q${i + 1}`, label: title, description })) })
const snak = (property, value, datatype) => ({ rank: 'normal', mainsnak: { property, datatype, snaktype: 'value', datavalue: { value } } })
const classes = (property, ids) => ids.map(id => snak(property, { id }))
function entity(id, types, genres = [], en = '') {
  return { id, descriptions: { en: { value: en } }, claims: {
    P31: classes('P31', types), P136: classes('P136', genres), P5733: [snak('P5733', 'md37')],
  } }
}

test('同题搜索：具体体裁优先于 film、television series、novel 等通用词尾', async () => {
  const groups = {
    movie: ['2024年中国动画电影', 'American animated feature film', 'film based on a graphic novel'],
    series: ['电视剧', 'Japanese television drama', 'American sitcom (2004–2006)', '香港處境劇集', 'British soap opera'],
    documentary: ['人物紀錄片', '纪录电影', 'British documentary television series', 'documentary film about a reality show'],
    variety: ['實境秀節目', '选秀节目', '中国电视综艺节目', 'American reality television series', 'reality TV show', 'British game show', 'variety television programme', 'late-night talk show'],
    novel: ['科幻小说', 'Japanese light novel', 'novel adapted into an animated television series'],
    manga: ['graphic novel', 'American graphic novel series', 'graphic-novel', 'comic book series', 'comic book novel', '圖像小說', '日本漫画', 'manga series by a Japanese artist'],
    none: ['电视节目', '节目', 'television programme', 'American television show', '电视新闻节目', '新闻谈话节目',
      'American news television series', 'news talk show', 'professional wrestling television series', 'animated television series',
      '日本動畫電視劇集', 'anime TV series', '动画综艺节目', 'American horror film series', 'film serial', 'visual novel', 'visual-novel', 'radio talk show', 'American radio soap opera', 'American television newsmagazine series',
      'fictional character in a television series', 'host of a reality show', 'episode of a television series', 'actor in a film', '消歧义页'],
  }
  const descriptions = Object.values(groups).flat()
  for (const kind of kinds) {
    const results = await wikidataItems(search(descriptions), kind, title)
    assert.deepEqual(results.map(hit => descriptions[Number(hit.sourceId.slice(1)) - 1]), groups[kind], kind)
  }
})

test('百科导语只认主体定义，后文的改编和同名作品不覆盖原作', async () => {
  const entries = [
    ['novel', '是一部长篇小说，后改编成电视动画。'], ['manga', '是同名小说改编的日本漫画，另有动画剧集。'],
    ['movie', '是一部改编自同名漫画的真人电影。'], ['documentary', '是一部讲述真人秀拍摄经历的纪录电影。'],
    ['series', '是由小说改编而成的电视剧，后来改编成综艺节目。'], ['variety', '是香港電視台製作的實境秀節目。'],
    ['manga', '是图像小说。'], ['series', '是同名动画改编的真人电视剧。'], ['', '是一档电视节目，内容涵盖电影和综艺节目。'], ['', '是一档新闻谈话节目。'],
    ['', '是动画电视剧集。'], ['', '是虚构人物，登场于同名电视剧。'], ['', '改编自同名小说。'],
  ]
  for (const [expected, body] of entries) {
    const page = { title, ns: 0, pageprops: { wikibase_item: 'Q11' }, extract: `《${title}》${body}` }
    for (const kind of kinds) {
      const hits = await wikipediaItems({ query: { pages: [page] } }, kind, title)
      assert.equal(hits.length, Number(expected === kind), `${body} / ${kind}`)
    }
  }
})

test('书目补查：图像小说、人物和影视条目不借用起点入口；改编说明不排除原著', () => {
  const records = [entity('Q1', ['Q8261'], [], 'novel adapted into an anime television series'),
    entity('Q2', ['Q725377']), entity('Q3', ['Q8261'], [], 'graphic novel by an artist'),
    entity('Q4', ['Q5']), entity('Q5', ['Q11424'], [], 'film based on a novel'), entity('Q6', ['Q8261'], ['Q725377']),
    entity('Q7', ['Q8261'], [], 'television show'), entity('Q8', ['Q8261'], [], 'American television personality')]
  for (const row of records) row.claims.P14786 = [snak('P14786', '123')]
  const data = { success: 1, entities: Object.fromEntries(records.map(r => [r.id, r])) }
  const items = records.map(r => ({ title, kind: 'novel', sourceId: r.id }))
  assert.deepEqual(verifyBookIdentity(items, data), [{ ...items[0], qidianId: '123' }])
  const comic = { ...items[1], kind: 'manga' }
  records[1].claims.P856 = [snak('P856', 'https://manga.bilibili.com/detail/mc42', 'url')]
  assert.deepEqual(verifyBookIdentity([comic], data), [{ ...comic, biliComicId: '42' }])
})

test('补查：明确反证剔除；泛节目、未知身份保留资料但不提供直达', async () => {
  const cases = [
    ['variety', ['Q15416'], [], 'television program', 'info'], ['variety', ['Q3464665']],
    ['variety', ['Q15416', 'Q5'], ['Q336181']], ['variety', ['Q11424'], ['Q336181']],
    ['variety', ['Q5398426'], ['Q93204']], ['variety', ['Q5398426'], ['Q1358344', 'Q336181']],
    ['variety', ['Q15416'], ['Q336181'], 'American drama television series'],
    ['series', ['Q5398426'], ['Q182415']], ['series', ['Q5398426'], [], 'American reality television series'],
    ['series', ['Q5398426', 'Q506240']], ['series', ['Q5398426', 'Q24856']], ['series', ['Q5398426', 'Q63952888']], ['series', ['Q5398426'], ['Q93204']],
    ['movie', ['Q11424', 'Q5']], ['movie', ['Q11424'], ['Q93204']], ['movie', ['Q11424'], [], 'documentary film'],
    ['variety', ['Q5398426'], ['Q336181', 'Q581714']], ['documentary', ['Q5398426'], ['Q3421644']], ['series', [], [], '', 'info'],
  ]
  for (const [kind, types, genres, en, expected] of cases) {
    const item = { title, sourceId: 'Q1', kind }
    const result = await screenPages([item], { success: 1, entities: { Q1: entity('Q1', types, genres, en) } },
      () => assert.fail('冲突或缺少依据时不得访问平台'), true)
    assert.deepEqual(result, expected === 'info' ? [item] : [], `${kind}: ${types} / ${genres} / ${en}`)
  }
})

test('补查：保留同名正片及媒体入口；体裁可细分节目、剧集和电影；过期反证不参与', async () => {
  for (const [kind, types, genres] of [
    ['variety', ['Q15416'], ['Q336181']], ['variety', ['Q5398426'], ['Q3421644']], ['variety', ['Q182415'], []],
    ['documentary', ['Q11424'], ['Q93204']], ['documentary', ['Q5398426'], ['Q93204']], ['documentary', ['Q93204'], []],
    ['movie', ['Q11424'], []], ['movie', ['Q202866'], []], ['series', ['Q5398426'], []],
  ]) {
    const valid = entity('Q2', types, genres)
    valid.claims.P136.push({ ...snak('P136', { id: 'Q1358344' }), rank: 'deprecated' })
    const data = { success: 1, entities: { Q1: entity('Q1', ['Q5']), Q2: valid } }
    const items = ['Q1', 'Q2'].map(sourceId => ({ kind, title, sourceId }))
    const hits = await screenPages(items, data, () => assert.fail('没有授权补查季度'), false)
    assert.deepEqual(hits, [{ ...items[1], biliMediaId: '37' }], `${kind} / ${types} / ${genres}`)
  }
})

test('剔除同名错项后，平台类型不符只退回正确资料；两个有效候选争用一个媒体编号时不猜测', async () => {
  const items = ['Q1', 'Q2'].map(sourceId => ({ kind: 'movie', title, sourceId }))
  const data = { success: 1, entities: { Q1: entity('Q1', ['Q5']), Q2: entity('Q2', ['Q11424']) } }
  const wrong = async () => ({ code: 0, result: { media: { title, media_id: 37, type: 7, type_name: '综艺' } } })
  assert.deepEqual(await screenPages(items, data, wrong, true), [items[1]])
  data.entities.Q1 = entity('Q1', ['Q11424'])
  const noCall = () => assert.fail('不能向平台发起补查')
  assert.deepEqual(await screenPages(items, data, noCall, true), items)
})

test('普通影视搜索仍只请求一次；明确选择 B 站后只核对有效综艺的作品和季度', async () => {
  const calls = []
  const request = async url => {
    calls.push(url)
    if (url.includes('wbsearchentities')) return Response.json(search(['电视节目', 'reality television series']))
    if (url.includes('wbgetentities')) {
      assert.equal(new URL(url).searchParams.get('ids'), 'Q2')
      return Response.json({ success: 1, entities: { Q2: entity('Q2', ['Q15416'], ['Q182415']) } })
    }
    const media = { title, type: 7, type_name: '综艺', media_id: 37, season_id: 9, new_ep: { id: 8 } }
    if (url === 'https://api.bilibili.com/pgc/review/user?media_id=37') return Response.json({ code: 0, result: { media } })
    assert.equal(url, 'https://api.bilibili.com/pgc/view/web/season?season_id=9')
    return Response.json({ code: 0, result: { ...media, positive: { title: '正片' }, publish: { is_started: 1 }, episodes: [{ id: 8, cid: 12, pub_time: 1 }] } })
  }
  const plain = await requestMedia('variety', title, 'wikidata', undefined, request)
  assert.deepEqual(plain.items.map(h => h.sourceId), ['Q2'])
  assert.equal(calls.length, 1)
  calls.length = 0
  const checked = await requestMedia('variety', title, 'wikidataBili', undefined, request)
  assert.deepEqual(checked.items, [{ ...plain.items[0], biliMediaId: '37', biliSeasonId: '9' }])
  assert.equal(calls.length, 4)
})

test('按年份补证只查同一 QID；动画、旧年冲突均不得命中，同站点核对不触发 B 站', async () => {
  const date = year => snak('P580', { time:`+${year}-01-01T00:00:00Z`, precision:11 }, 'time')
  const calls = []
  const show = (id,year,kind='Q5398426') => {
    const e = entity(id,[kind])
    e.claims.P580 = [date(year)]
    return e
  }
  const result = await requestMedia('series',title,'wikidataYear',undefined,async url => {
    calls.push(new URL(url))
    if (url.includes('wbsearchentities')) return Response.json(search(['电视剧','2010年电视剧','电视剧']))
    return Response.json({success:1, entities:{Q1:show('Q1',2023),Q2:show('Q2',2011),Q3:show('Q3',2023,'Q63952888')}})
  })
  assert.equal(result.state,'ok')
  assert.deepEqual(calls.map(u=>u.hostname),['www.wikidata.org','www.wikidata.org'])
  assert.equal(calls[1].searchParams.get('ids'),'Q1|Q2|Q3')
  assert.deepEqual(result.items.map(h=>[h.sourceId,h.year,h.biliMediaId]),[['Q1','2023',undefined],['Q2','',undefined]])
})

test('正版平台补查超时也不复活已经排除的人物和错误媒介', async () => {
  const result = await requestMedia('movie',title,'wikidataBili',undefined,async url => {
    if (url.includes('wbsearchentities')) return Response.json(search(['电影','电影']))
    if (url.includes('wbgetentities')) return Response.json({success:1, entities:{Q1:entity('Q1',['Q5']),Q2:entity('Q2',['Q11424'])}})
    throw Error('平台超时')
  })
  assert.equal(result.supplementFailed,true)
  assert.deepEqual(result.items.map(h=>h.sourceId),['Q2'])
})
