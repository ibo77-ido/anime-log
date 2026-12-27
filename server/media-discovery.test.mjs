import assert from 'node:assert/strict'
import test from 'node:test'
import { mediaRef, mediaTerms, rankMedia, parseBangumiMedia, parseIqiyiMedia, requestMedia } from '../shared/media-discovery.mjs'
import { captures } from '../scripts/media-lab/snapshot.mjs'
import { cases } from '../scripts/media-lab/cases.mjs'

test('影视：回放 24 张目标表，保留所有 17 个已标 ID，不从评分编造集数或视频入口', () => {
  let count = 0
  for (const r of captures.filter(c => c.iq)) {
    const label = cases[r.id - 1]
    const kind = { 电影: 'movie', 电视剧: 'series', 综艺: 'variety', 纪录片: 'documentary' }[label.kind]
    const items = parseIqiyiMedia({ data: r.iq }, kind, r.query)
    if (label.iqRank) {
      const id = r.iq.templates.find(t => t.rank === label.iqRank).albumInfo.qipuId
      assert(items.slice(0, 5).some(item => mediaRef(item) === `iqiyi:card:${id}`), label.query)
      count++
    }
    assert(items.every(x => !('totalEps' in x) && !x.pageUrl?.includes('redirect')))
    if ([1, 17].includes(r.id)) assert(!items[0].pageUrl)
    if (r.id === 6) assert.equal(items[0].title, '年会不能停！')
    if (r.id === 15) assert.equal(items[0].title, '向往的生活第2季')
  }
  assert.equal(count, 17)
})
test('真人、剧场版、小说、漫画、纪录片按平台与类型区分，不凭同名合并', () => {
  const data = [[1, '小说'], [1, '漫画'], [2, '剧场版'], [6, '华语剧'], [6, '综艺'], [6, '华语剧'], [2, 'TV']]
    .map(([type, platform], i) => ({ name_cn: '晴空', id: i + 1, type, platform, tags: i === 5 ? [{name:'纪录片'}] : [], infobox: [{ key: '作者', value: '青鸟' }] }))
  data.push({ ...data[0], id: 22, nsfw: true })
  for (const [i, kind] of ['novel', 'manga', 'movie', 'series', 'variety', 'documentary'].entries()) {
    const hits = parseBangumiMedia({ data }, kind, '晴空')
    assert.deepEqual(hits.map(x => x.sourceId), [String(i + 1)])
    if (kind === 'novel') assert.equal(hits[0].author, '青鸟')
  }
})
test('仅相同源对象去重，指定季拒绝其他季；漫画别名不影响小说', () => {
  const one = { kind: 'series', title: '晴空第一季', source: 'bgm', sourceType: 'subject', sourceId: '1' }
  const two = { ...one, title: '晴空 第2季', sourceId: '2' }
  assert.equal(rankMedia([one, two, two, { ...two, source: 'iqiyi', sourceType: 'card' }], 'series', '晴空第二季').length, 2)
  assert.deepEqual(mediaTerms('manga', '海贼王'), ['海贼王', '航海王'])
  assert.deepEqual(mediaTerms('novel', '海贼王'), ['海贼王'])
})
test('来源拒绝、请求错误、验证页和真实空数组各自降级；不发送私人网址或未知源', async () => {
  const check = async request => (await requestMedia('series', '晴空', 'bgm', AbortSignal.timeout(3000), request)).state
  assert.equal(await check(async () => new Response('', { status: 429 })), 'blocked')
  assert.equal(await check(async () => new Response('<html>验证码</html>')), 'blocked')
  assert.equal(await check(async () => Response.json({ data: [{}] })), 'invalid')
  assert.equal(await check(async () => Response.json({ data: [] })), 'empty')
  assert.equal(await check(async () => { throw new DOMException('Timeout','TimeoutError') }), 'timeout')
  for (const [q, s] of [['https://private.example', 'bgm'], ['ok','unknown']]) {
    let called = false
    assert.equal((await requestMedia('series', q, s, null, () => { called = true })).state, 'invalid')
    assert.equal(called, false)
  }
})

test('短标题只作前缀或别名检索，不能将长书名尾部的两个字当成另一部作品', () => {
  const book = { kind:'novel', source:'bgm', sourceType:'subject', sourceId:'42871', title:'记录的地平线1 异世界的开端' }
  assert.deepEqual(rankMedia([book],'novel','开端'),[])
  assert.deepEqual(rankMedia([{ ...book, title:'开端 上册' }],'novel','开端').length,1)
})

// 首测精简包只保留 ID、显示名、平台和年份。按阅读平台重建 type，不补写别名、作者或系列标志。
function recordedBooks(row) {
  return { data: row.bg.items.filter(([, , platform]) => ['漫画', '小说'].includes(platform))
    .map(([id, name_cn, platform, date]) => ({ id, name_cn, platform, date, type: 1 })) }
}
test('Bangumi 阅读：首测已标注的同媒介题名仍居首位，保留同名不同 ID', () => {
  const reading = cases.filter(c => ['漫画', '小说'].includes(c.kind) && c.bgId)
  assert.equal(reading.length, 20)
  for (const c of reading) {
    const data = recordedBooks(captures[c.id - 1])
    const hits = parseBangumiMedia(data, c.kind === '漫画' ? 'manga' : 'novel', c.query)
    assert.equal(hits[0]?.sourceId, c.bgId, c.query)
    const same = data.data.filter(s => s.name_cn === c.query && s.platform === c.kind)
    assert.deepEqual(hits.filter(h => h.title === c.query).map(h => h.sourceId), same.map(s => s.id))
  }
})
test('Bangumi 阅读：录制中的全角、补零和带副题分册可按卷号找到，初筛与终排一致', () => {
  for (const [id, kind, suffix, expected] of [
    [33, 'manga', ' 第２卷', '305470'], [45, 'manga', ' 第二册：分秒必争', '214801'],
    [46, 'novel', ' Vol. 2', '458406'], [46, 'manga', ' 第02巻', '458401'],
  ]) {
    const row = captures[id - 1], q = row.query + suffix
    const hits = parseBangumiMedia(recordedBooks(row), kind, q)
    assert.deepEqual(hits.map(mediaRef), [`bgm:subject:${expected}`], q)
    assert.deepEqual(rankMedia(hits, kind, q), hits)
  }
  const row = captures[44]
  assert.deepEqual(parseBangumiMedia(recordedBooks(row), 'manga', row.query + ' 第2卷：其他副题'), [])
  // 数字加冒号是原题前缀，不能据此把续作或副标题编号改写成第几卷。
  const novel = captures[39]
  assert.deepEqual(parseBangumiMedia(recordedBooks(novel), 'novel', novel.query + ' 2').map(h => h.sourceId), ['554971'])
  assert.deepEqual(parseBangumiMedia(recordedBooks(novel), 'novel', novel.query + ' 第2卷'), [])
})

test('Bangumi 阅读：别名不能改卷号或把系列当分册，小说后卷不充整本，漫画系列词仍可找分卷', () => {
  const book = (id, name_cn, name, alias) => ({ id, type: 1, name_cn, name, infobox: [{ key: '别名', value: [{ v: alias }] }] })
  const data = [
    book(1, '海风（10）', 'Breeze Vol. 10', '海风 第1卷'),
    book(2, '海风 第十卷', 'Breeze Vol. 10', '海风'),
    book(3, '风', 'Breeze', '海风'),
    book(4, '海风', 'Breeze', '海风 第1卷'),
  ]
  function find(q, kind = 'manga') {
    const platform = kind === 'manga' ? '漫画' : '小说'
    return parseBangumiMedia({ data: data.map(s => ({ ...s, platform })) }, kind, q).map(h => h.sourceId)
  }
  assert.deepEqual(find('海风'), ['4', '3', '1', '2'])
  assert.deepEqual(find('海风', 'novel'), ['4', '3'])
  assert.deepEqual(find('海风第1卷'), [])
  assert.deepEqual(find('Breeze Vol. 1'), [])
  assert.deepEqual(find('Breeze 第十册'), ['1', '2'])
  assert.deepEqual(find('海风 (10)', 'novel'), ['1', '2'])
  assert.deepEqual(find('海风第1部'), [])
})
test('Bangumi 阅读：卷标冲突、范围或总数不能证明单卷，只提示同条目原题中的卷标，不补查', async () => {
  const data = [
    { name_cn: '星河 第1卷', name: 'Orbit Vol. 2' },
    { name_cn: '星河 第1卷 - 第3卷' },
    { name_cn: '星河', volumes: 1, series: true },
    { name_cn: '星河', name: 'Orbit Vol. 1', infobox: [{ key: '别名', value: '星河 第一卷' }] },
  ].map((s, i) => ({ ...s, id: i + 1, type: 1, platform: '漫画' }))
  const calls = []
  const result = await requestMedia('manga', '星河 （01）', 'bgm', undefined, async (url, init) => {
    calls.push([url, init.method, JSON.parse(init.body)])
    return Response.json({ data })
  })
  assert.deepEqual(calls, [['https://api.bgm.tv/v0/search/subjects?limit=10', 'POST', { keyword: '星河 （01）', filter: { type: [1], nsfw: false } }]])
  assert.deepEqual(result.items.map(h => [h.sourceId, h.title, h.summary, h.edition]), [['4', '星河', '原题标注：Vol. 1', undefined]])
  assert.deepEqual(parseBangumiMedia({ data }, 'manga', 'Orbit 第2卷'), [])
})
test('Bangumi 阅读：不能截断数字题名、把年份当卷号或跨条目借署名和链接', () => {
  const data = ['长夜 10', '长夜 1', '长夜 1', '长夜（1984）', '1984'].map((name_cn, i) => ({
    id: i + 1, type: 1, platform: '小说', name_cn,
    infobox: [{ key: '作者', value: [{ v: `笔名${i}` }] }, { key: '晋江文学城', value: '123456' }],
  }))
  const hits = parseBangumiMedia({ data }, 'novel', '长夜 1')
  assert.deepEqual(hits.map(h => [h.sourceId, h.author, h.level, h.pageUrl]), [
    ['2', '笔名1', 'info', 'https://bgm.tv/subject/2'], ['3', '笔名2', 'info', 'https://bgm.tv/subject/3'],
  ])
  assert.deepEqual(parseBangumiMedia({ data }, 'novel', '长夜 第1984卷'), [])
  assert.deepEqual(parseBangumiMedia({ data }, 'novel', '1984').map(h => h.sourceId), ['5'])
})

test('可选维基数据：仅按明确媒介及同一条目标题和别名选取，分开同名不同版', async () => {
  const lookup = (kind, data) => requestMedia(kind, '三体', 'wikidata', AbortSignal.timeout(4000), async (url,init) => {
    const target = new URL(url)
    assert.equal(target.origin, 'https://www.wikidata.org')
    if (target.searchParams.get('action') === 'wbgetentities') {
      const ids = target.searchParams.get('ids').split('|')
      return Response.json({ success:1, entities:Object.fromEntries(ids.map(id=>[id,{id,claims:{}}])) })
    }
    assert.equal(target.searchParams.get('search'), '三体')
    assert.equal(init.credentials,'omit'); assert.equal(init.referrerPolicy,'no-referrer')
    return Response.json(data)
  })
  const data = { success: 1, searchinfo: { search: '三体' }, search: [
    { id:'Q1', label:'三體', description:'2008年劉慈欣的科幻小說' },
    { id:'Q2', label:'三体', description:'2023年中国大陆电视剧' },
    { id:'Q3', label:'3 體', aliases:['三体'], description:'2024年Netflix電視劇集' },
    { id:'Q4', label:'三体', description:'节目' },
    { id:'Q5', label:'三体', description:'日本漫畫' },
    { id:'Q6', label:'三体', description:'中国纪录电影' },
    { id:'Q7', label:'三体', description:'中国科幻电影' },
    { id:'Q8', label:'三体', description:'中国综艺节目' },
  ] }
  for(const [kind,ids] of Object.entries({ novel:['Q1'], series:['Q2','Q3'], manga:['Q5'], documentary:['Q6'], movie:['Q7'], variety:['Q8'] })) {
    const result = await lookup(kind,data)
    assert.deepEqual(result.items.map(x=>x.sourceId), ids)
    assert.ok(result.items.every(h=>h.level==='info' && h.pageUrl === `https://www.wikidata.org/wiki/${h.sourceId}`))
  }
  assert.equal((await lookup('movie',{error:{code:'ratelimited'}})).state,'blocked')
  assert.equal((await lookup('movie',{...data, searchinfo:{search:'其它'}})).state,'invalid')
  assert.equal((await lookup('movie',{...data,search:[{id:'xx'}]})).state,'invalid')
  assert.equal((await lookup('movie',{...data,search:[]})).state,'empty')
  assert.throws(()=>parseIqiyiMedia({code:403,data:{templates:[]}},'movie','三体'))
})

test('中文百科：仅可信标题及显式重定向，分清改编、资料页、同名消歧与同一 QID', async () => {
  const page = (title,id,extract) => ({title,ns:0,pageprops:{wikibase_item:id},extract})
  const data = { query:{ redirects:[{from:'青空',to:'天空'}], pages:[
    page('天空','Q12','《天空》，由电视台出品的一部美食紀錄片。后来改编成同名小说。'),
    page('青空 (电视剧)','Q22','《青空》是一部电视连续剧，改编自同名小说。'),
    page('青空 (小说)','Q23','《青空》是作者创作的一部长篇小说。'),
    page('青空 (电影)','Q24','《青空》是一部纪录电影。'),
    page('青空 (漫画)','Q25','《青空》（英文：Sky）是日本漫画家青鸟创作的少年漫画。'),
    {...page('青空 (网络剧)','Q26','《青空》是一部网络剧。'),pageprops:{wikibase_item:'Q26',disambiguation:''}},
    page('另一部','Q27','《青空》是一部纪录片。'),
  ] } }
  const lookup = (kind, payload=data, q='青空') => requestMedia(kind,q,'wikipedia',undefined,async (url,init)=>{
    const target = new URL(url)
    assert.equal(target.origin,'https://zh.wikipedia.org')
    assert.equal(target.searchParams.get('titles').split('|')[0],q)
    assert.equal(init.credentials,'omit'); assert.equal(init.redirect,'error')
    return Response.json(payload)
  })
  for (const [kind,expected] of Object.entries({documentary:['Q12'],movie:[],series:['Q22'],novel:['Q23'],manga:['Q25']})) {
    const response = await lookup(kind)
    assert.equal(response.state,expected.length?'ok':'empty')
    assert.deepEqual(response.items.map(h=>h.sourceId),expected)
    assert.ok(response.items.every(h=>h.level==='info'))
  }
  const [doc] = (await lookup('documentary')).items
  assert.equal(mediaRef(doc),'wikidata:item:Q12')
  assert.equal(rankMedia([doc,{...doc,source:'wikidata'}],'documentary','青空').length,1)
  assert.equal((await lookup('novel',{query:{pages:[]}})).state,'invalid')
  assert.equal((await lookup('novel',{error:{code:'maxlag'}})).state,'blocked')
  assert.equal((await lookup('series',data,'青空|其它')).state,'invalid')
})

test('微信读书：仅本机显式授权时查询官方搜索，保留书目身份但不返回账号、封面、简介或错误正文', async () => {
  const { requestWeread } = await import('./media-weread.mjs')
  const { officialUrl } = await import('../shared/media-shelf.mjs')
  const book = {bookId:'314159',title:'晴空（重印本）',author:'作家',publisher:'甲社',intro:'仅测试',deepLink:'https://weread.qq.com/book-detail?type=1&v=dcd326b0811e752b6g018459'}
  const env = { ANIME_LOG_WEREAD:'1', WEREAD_API_KEY:'isolated-test' }
  let count=0
  const request = async (url,init)=>{
    count++
    assert.equal(url,'https://i.weread.qq.com/api/agent/gateway')
    assert.equal(init.method,'POST'); assert.equal(init.headers.Authorization,'Bearer isolated-test')
    assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error')
    assert.deepEqual(JSON.parse(init.body),{api_name:'/store/search',keyword:'晴空',context:'晴空',scope:count===1?10:16,skill_version:'1.0.7'})
    return Response.json({results:[{title:count===1?'电子书':'网文小说',scope:count===1?17:16,books:[{bookInfo:book,newRating:90,readingCount:42}]}]})
  }
  for(const cfg of [{},{ANIME_LOG_WEREAD:'1'},{WEREAD_API_KEY:'isolated-test'}]) assert.equal((await requestWeread('novel','晴空',undefined,cfg,request)).state,'unconfigured')
  for(const [kind,q] of [['movie','晴空'],['manga','https://test.example']]) assert.equal((await requestWeread(kind,q,undefined,env,request)).state,'invalid')
  assert.equal(count,0)
  const {items:[review]}=await requestWeread('novel','晴空',undefined,env,request)
  const {items:[typed]}=await requestWeread('novel','晴空',undefined,env,request,'wereadNovel')
  assert.ok(review.reviewKind);assert.equal(typed.reviewKind,undefined)
  assert.equal(typed.summary,'评分 90/100 · 42 人在读')
  assert.equal(typed.author,book.author);assert.equal(typed.edition,book.publisher)
  assert.equal(mediaRef(review),'weread:book:314159');assert.equal(mediaRef(typed),mediaRef(review))
  assert.deepEqual(rankMedia([review,typed],'novel','晴空'),[typed])
  assert.equal(officialUrl({url:typed.pageUrl,level:'work'}),book.deepLink)
  assert.doesNotMatch(JSON.stringify(typed),/isolated-test|仅测试/)
  const lookup = json => requestWeread('manga','晴空',undefined,env,async()=>Response.json(json))
  assert.equal((await lookup({errcode:0,results:[]})).state,'empty')
  assert.equal((await lookup({errcode:0,results:[{books:[{bookInfo:{...book,category:'小说'}}]}]})).state,'empty')
  assert.deepEqual(await lookup({errcode:429,errmsg:'isolated-test'}),{state:'blocked',items:[]})
  assert.equal((await lookup({errcode:0,data:{}})).state,'invalid')
  const readerLink = 'https://weread.qq.com/web/reader/dcd326b0811e752b6g018459'
  const good = await lookup({errcode:0,data:{results:[{scope:17,books:[]},{scope:17,books:[{bookInfo:{...book,category:'漫画',readerLink}}]}]}})
  assert.equal(good.items[0].pageUrl,readerLink)
  assert.equal(officialUrl({url:readerLink,level:'work'}),readerLink)
  assert.equal((await lookup({errcode:0,books:[book]})).state,'invalid')
  for(const link of [book.deepLink+'&session=abc','https://weread.qq.com.evil.test/book-detail?type=1&v=dcd326b0811e752b6g018459', 'https://weread.qq.com/web/bookDetail/314159']) {
    const [h]=(await lookup({errcode:0,results:[{books:[{bookInfo:{...book,category:'漫画',deepLink:link}}]}]})).items
    assert.equal(h.reviewKind,undefined); assert.equal(h.pageUrl,undefined);assert.equal(officialUrl({level:'work',url:link}),null)
  }
})

test('微信读书检索不接受跨设备请求，未配置不能误报为空', async () => {
  const {withMediaServer} = await import('../scripts/media-lab/service.mjs')
  await withMediaServer(async origin=>{
    const url=origin+'/api/media/search?kind=novel&q=test&source=weread'
    assert.equal((await fetch(url)).status,403)
    const headers = {'X-Anime-Log-Source':'weread'}
    assert.equal((await fetch(url,{headers:{...headers,'x-forwarded-for':'192.0.2.10'}})).status,403)
    const r=await fetch(url,{headers})
    assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store')
    assert.deepEqual(await r.json(),{state:'unconfigured',items:[]})
  })
})

test('维基书目按身份批量核对：漫画剔除动画误标，小说只有唯一有效起点编号才推作品页',async()=>{
  const snak = (property,value,rank='normal') => ({rank,mainsnak:{property,snaktype:'value',datavalue:{value}}})
  const get=async(kind,description,claims,other={})=>{
    const ids=claims.map((_,i)=>'Q'+(i+1))
    const entities=Object.fromEntries(ids.map((id,i)=>[id,{id,claims:claims[i]}]))
    const result=await requestMedia(kind,'作品','wikidata',undefined,async url=>{
      const params=new URL(url).searchParams
      if(params.get('action')==='wbgetentities'){
        assert.equal(params.get('ids'),ids.join('|'));assert.equal(params.get('search'),null)
        return Response.json({success:1,entities,...other})
      }
      return Response.json({success:1,searchinfo:{search:'作品'},search:ids.map(id=>({id,label:'作品',description}))})
    })
    return result
  }
  const type=id=>[snak('P31',{id})]
  const manga=await get('manga','日本漫画',[{P31:type('Q21198342')},{P31:type('Q63952888')}])
  assert.deepEqual(manga.items.map(x=>x.sourceId),['Q1'])
  const qidian = snak('P14786','12345')
  const novel=await get('novel','网络小说',[
    {P31:type('Q8261'),P14786:[qidian]}, {P31:type('Q8261'),P14786:[qidian,snak('P14786','223')]},
    {P31:type('Q1667921'),P14786:[snak('P14786','222','deprecated')]}, {P31:type('Q277759'),P14786:[qidian]},
    {P31:type('Q8261'),P14786:[snak('P14786','notAnID')]},
  ])
  assert.deepEqual(novel.items.map(h=>h.qidianId),['12345',undefined,undefined,undefined,undefined])
  assert.equal((await get('manga','日本漫画',[{}],{entities:{}})).state,'invalid')
  assert.equal((await get('novel','网络小说',[{}],{error:{code:'ratelimited'}})).state,'blocked')
})

test('腾讯电视剧：历史专辑卡只提取 CID，不访问中转、不复用 VID；综艺先导片不直达',()=>{
  const cards = captures.filter(c=>c.iq).map(r=>[r,cases[r.id-1]])
  let works=0
  for(const [row,label] of cards){
    const a=row.iq.templates.find(c=>c.rank===label.iqRank)?.albumInfo
    if(a?.siteId!=='qq') continue
    const kind=label.kind==='电视剧'?'series':'variety'
    const match=parseIqiyiMedia({data:row.iq},kind,row.query).find(h=>h.sourceId===String(a.qipuId))
    if(kind==='variety') { assert.ok(!match.pageUrl);continue }
    const expected=new URL(new URL(a.pageUrl).searchParams.get('url')).pathname.split('/')[3]
    assert.equal(match.pageUrl,'https://v.qq.com/x/cover/'+expected+'.html');assert.equal(match.level,'work');works++
  }
  assert.equal(works,4)
  const wrap=t=>'https://www.iqiyi.com/common/redirect.html?url='+encodeURIComponent(t)
  const safe='https://v.qq.com/x/cover/mzc002007knmh3g/i0045u918s5.html'
  const parse=(pageUrl,siteId='qq')=>parseIqiyiMedia({data:{templates:[{template:101,albumInfo:{title:'晴空',channel:'电视剧',qipuId:123,siteId,pageUrl}}]}},'series','晴空')[0]
  for(const url of [safe+'?to=xxx',safe.replace('v.qq.com','v.qq.com.example.org'),wrap(wrap(safe)),wrap(safe)+'&to=x',wrap(safe+'?a=1'),wrap(safe.replace('https:','http:')),wrap(safe).replace('%3A','%ZZ')]) {
    assert.equal(parse(url).pageUrl,undefined)
  }
  assert.equal(parse(safe,'youku').pageUrl,undefined)
})

test('Bangumi 线路仅用户显式切换，站点固定、单次请求无凭据、原身份不变',async()=>{
  const seen=[]
  const mock=async(url,init)=>{
    seen.push(url)
    assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');assert.equal(init.referrerPolicy,'no-referrer')
    assert.deepEqual(JSON.parse(init.body),{keyword:'航海王',filter:{type:[1],nsfw:false}})
    return Response.json({data:[{type:1,id:3510,platform:'漫画',name_cn:'航海王'}]})
  }
  const search=source=>requestMedia('manga','航海王',source,new AbortController().signal,mock)
  const direct=await search('bgm'),mirror=await search('bgmMirror')
  assert.deepEqual(mirror,direct);assert.equal(mediaRef(mirror.items[0]),'bgm:subject:3510')
  assert.equal((await search('https://example.org')).state,'invalid')
  assert.deepEqual(seen,['https://api.bgm.tv/v0/search/subjects?limit=10','https://bgmapi.anibt.net/v0/search/subjects?limit=10'])
})

test('漫画只取结构化作品页的唯一编号；不同站互不影响；无作品身份、失效及分话地址不推荐', async () => {
  const snak = (property,value,rank='normal') => ({rank,mainsnak:{property,datatype:'url',snaktype:'value',datavalue:{value}}})
  const qq = snak('P856','http://ac.qq.com/comic/index/id/55')
  const mc = 'https://manga.bilibili.com/detail/mc11'
  const base = {P31:[snak('P31',{id:'Q137637896'})],P856:[qq],P973:[snak('P973',mc)]}
  const variants = [base,{...base,P953:[snak('P953',mc+'2')]}, {...base,P31:[]},
    {...base,P31:[...base.P31,snak('P31',{id:'Q8261'})]},
    {...base,P856:[{...qq,rank:'deprecated'}],P973:[snak('P973',mc+'?foo=1'),snak('P973',mc+'/1'),snak('P973',mc.replace('com/','com.example.org/')),
      {...snak('P973',mc),qualifiers:{P582:[{}]}},snak('P856',mc)]}]
  const ids=variants.map((_,i)=>'Q'+(i+1))
  const result=await requestMedia('manga','晴空','wikidata',undefined,async url=>Response.json(String(url).includes('wbgetentities')
    ? {success:1,entities:Object.fromEntries(ids.map((id,i)=>[id,{id,claims:variants[i]}]))}
    : {success:1,searchinfo:{search:'晴空'},search:ids.map(id=>({id,label:'晴空',description:'网络漫画系列，2012年首次连载'}))}))
  assert.deepEqual(result.items.map(h=>[h.sourceId,h.biliComicId,h.qqComicId]),[['Q1','11','55'],['Q2',undefined,'55'],['Q3',undefined,undefined],['Q5',undefined,undefined]])
  assert.ok(!JSON.stringify(result).includes('http://ac.qq.com'))
})

test('B 站作品补查明确选择才发编号；验证正片、标题、媒介、编号、目录、发行时间和唯一性',async()=>{
  const snak=(property,value)=>({rank:'normal',mainsnak:{property,snaktype:'value',datavalue:{value}}})
  const lookup=async({route='wikidataBili',ids=['md23'],info={},ep={},season={},blocked=false}={})=>{
    const calls=[]
    const res=await requestMedia('movie','青空',route,undefined,async(url,init)=>{
      calls.push(url);assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error')
      if(url.includes('wbsearchentities'))return Response.json({success:1,searchinfo:{search:'青空'},search:[{id:'Q1',label:'青空',description:'电影'}]})
      if(url.includes('wbgetentities'))return Response.json({success:1,entities:{Q1:{id:'Q1',claims:{P31:[snak('P31',{id:'Q11424'})],P5733:ids.map(v=>snak('P5733',v))}}}})
      if(blocked)return new Response('',{status:429})
      if(url==='https://api.bilibili.com/pgc/review/user?media_id=23')return Response.json({code:0,result:{media:{title:'青空',type_name:'电影',type:2,season_id:12,media_id:23,new_ep:{id:8},...info}}})
      assert.equal(url,'https://api.bilibili.com/pgc/view/web/season?season_id=12')
      return Response.json({code:0,result:{title:'青空',season_id:12,media_id:23,type:2,positive:{title:'正片'},publish:{is_started:1},episodes:[{id:8,cid:44,pub_time:2,title:'正片',...ep}],...season}})
    })
    return {...res,hit:res.items[0],count:calls.length}
  }
  const wiki=await lookup({route:'wikidata'});assert.equal(wiki.count,1);assert.equal(wiki.hit.biliMediaId,undefined);assert.ok(!wiki.hit.biliSeasonId)
  const found=await lookup();assert.equal(found.hit.biliSeasonId,'12');assert.equal(found.count,4)
  const blocked=await lookup({blocked:true});assert.ok(blocked.supplementFailed && blocked.hit.title==='青空');assert.equal(blocked.count,3)
  for(const ids of [['md23','md24'],['23'],['md23?ref=1']])assert.equal((await lookup({ids})).count,2)
  for(const info of [{title:'别的作品'},{media_id:22},{type:5},{season_id:'11'}])assert.equal((await lookup({info})).count,3)
  for(const season of [{season_id:11},{type:5},{title:'青空2'},{media_id:12},{episodes:[]},{publish:{is_started:0}}])assert.equal((await lookup({season})).hit.biliSeasonId,undefined)
  for(const ep of [{id:9},{badge:'预告'},{title:'特别篇'},{pub_time:1e12},{cid:null}])assert.equal((await lookup({ep})).hit.biliSeasonId,undefined)
})

test('阅读作者：限定查询只按同作 P50 批量核对，普通查询仅采已有署名，不借用其他作品标签', async () => {
  const claim = (property, value, extra = {}) => ({rank:'normal', mainsnak:{property, snaktype:'value', datavalue:{value}}, ...extra})
  const author = id => claim('P50', {id, 'entity-type':'item'})
  const P31 = [claim('P31',{id:'Q8261'})]
  const entities = {
    Q1: {id:'Q1', claims:{P31, P50:[author('Q31'), author('Q31')], P2093:[claim('P2093','張三'), claim('P2093','假名',{rank:'deprecated'})]}},
    Q2: {id:'Q2', claims:{P31, P50:[author('Q32')], P2093:[claim('P2093','甲、乙'),claim('P2093','过期',{qualifiers:{P582:[{}]}})]}},
    Q3: {id:'Q3', claims:{P31, P50:[author('Q3'),author('Q31|Q44'),{...author('Q33'),rank:'deprecated'}]}},
    Q4: {id:'Q4', claims:{P50:[author('Q34')], P2093:[claim('P2093','未核实')]}},
    Q5: {id:'Q5', claims:{P31:[claim('P31',{id:'Q5398426'})], P50:[author('Q35')]}},
  }
  const label = (id, value) => ({id, labels:{zh:{language:'zh',value}}})
  const run = async (route, mode) => {
    const queried = []
    const response = await requestMedia('novel','晨星',route,undefined,async (url, init) => {
      const {origin, searchParams:p} = new URL(url)
      queried.push([origin,p.get('search'),p.get('ids'),init.credentials,init.referrerPolicy])
      if (p.get('props') === 'labels') {
        if (mode === 'blocked') return new Response(null,{status:429})
        return Response.json({success:1,entities:{Q31:label(mode === 'wrong' ? 'Q32' : 'Q31','李四'),Q32:label('Q32','林風')}})
      }
      if (p.get('props')) return Response.json({success:1,entities})
      return Response.json({success:1,searchinfo:{search:'晨星'},search:Object.keys(entities).map(id=>({id,label:'晨星',description:'中国网络小说'}))})
    })
    const expected = [['晨星',null],[null,'Q1|Q2|Q3|Q4|Q5']]
    if (route === 'wikidataAuthor') expected.push([null,'Q31|Q32'])
    assert.deepEqual(queried, expected.map(args=>['https://www.wikidata.org',...args,'omit','no-referrer']))
    assert.equal(response.state,'ok')
    assert.deepEqual(response.items.map(h=>h.sourceId),['Q1','Q2','Q3','Q4'])
    return response
  }
  assert.deepEqual((await run('wikidata')).items.map(h=>h.author), ['张三',undefined,undefined,undefined])
  assert.deepEqual((await run('wikidataAuthor')).items.map(h=>h.author), ['张三、李四','林风',undefined,undefined])
  for (const mode of ['wrong','blocked']) {
    const failed=await run('wikidataAuthor',mode)
    assert.equal(failed.supplementFailed,true)
    assert.deepEqual(failed.items.map(h=>h.author), ['张三',undefined,undefined,undefined])
  }
  assert.equal((await requestMedia('movie','晨星','wikidataAuthor',undefined,()=>assert.fail())).state,'invalid')
})


test('同号简题不否决另一标题的完整副题；不同号、冲突副题和两边都缺副题不能通过', () => {
  const full = '我有一座冒险屋 拾壹: 生死迷藏'
  const short = '我有一座冒险屋 拾壹'
  const q = '我有一座冒险屋 11：生死迷藏'
  const data = [
    [265363, short, full], [2, full, short], [3, short, short],
    [4, '我有一座冒险屋 拾贰', full], [5, short + '：别的副题', full],
    [6, full, short + '：别的副题'],
  ].map(([id, name, name_cn]) => ({ id, name, name_cn, type: 1, platform: '小说' }))
  const hits = parseBangumiMedia({ data }, 'novel', q)
  assert.deepEqual(hits.map(h => h.sourceId), ['265363', '2'])
  assert.deepEqual(rankMedia(hits, 'novel', q), hits)
})

test('主书名补查只在原线路用主标题取一次候选，仍以原题的编号、卷号和副题作最终判定', async () => {
  const calls = []
  const request = async (url, init) => {
    const { keyword } = JSON.parse(init.body)
    calls.push([new URL(url).hostname, keyword])
    const manga = keyword === '晴空'
    const names = manga ? ['晴空', '晴空 (2)', '晴空 (20)'] : ['海航', '海航 壹', '海航 拾壹：归来', '海航 拾壹：西岸', '海航 拾贰：归来']
    return Response.json({ data: names.map((name, i) => ({ name, id: i+1, type: 1, platform: manga ? '漫画' : '小说' })) })
  }
  const one = await requestMedia('novel', '海航 11：归来', 'bgmBook', undefined, request)
  assert.deepEqual(one.items.map(h => h.sourceId), ['3'])
  const two = await requestMedia('manga', '晴空 第二册', 'bgmMirrorBook', undefined, request)
  assert.deepEqual(two.items.map(h => h.sourceId), ['2'])
  for (const [kind, q] of [['movie','海航 11'],['novel','海航'],['manga','晴空 第2卷-第3卷'],['novel','海航 X'],['novel','https：//example.org/海航 11']]) {
    assert.equal((await requestMedia(kind, q, 'bgmBook', undefined, request)).state, 'invalid')
  }
  assert.deepEqual(calls, [['api.bgm.tv','海航'],['bgmapi.anibt.net','晴空']])
})
