import 'fake-indexeddb/auto'
import { mediaTerms, parseBangumiMedia, type MediaKind } from '../../shared/media-discovery.mjs'
import { combinedResults } from './mediaSearch'
import snapshot from '../../scripts/media-lab/snapshot.ndjson?raw'
import { beforeEach, expect, it } from 'vitest'
import { activeCatalog, clearCatalog, importCatalog, localMatches, readCatalogHit, searchInsideTitles } from './mediaCatalog'

const example = { title:'海航', originalTitle:'海航', aliases:['蓝色海洋'], year:'2020',author:'作者',region:'',sourceId:'345',kind:'manga' }
const file = (list: unknown[], end = `总计 ${list.length}`) => new Blob(['番账离线目录 v1\r\n', ...list.map(x=>JSON.stringify(x)+'\r\n'),end])
beforeEach(clearCatalog)
it('目录按媒介查标题、别名，唯一本地 ID 生成资料链接，清除目录不留候选',async()=>{
  expect(await importCatalog(file([example,{...example,kind:'novel',sourceId:'346'}]))).toBe(2)
  expect(await localMatches('manga','蓝色海洋')).toMatchObject([{sourceId:'345',pageUrl:'https://bgm.tv/subject/345'}])
  expect(await localMatches('novel','海航')).toMatchObject([{sourceId:'346'}])
  expect(await localMatches('series','海航')).toEqual([])
  await clearCatalog();expect(await localMatches('novel','海航')).toEqual([])
})
it('失败时保留旧索引，拒绝截断、重复、嵌入私链的条目，替换后旧数据消失',async()=>{
  await importCatalog(file([example])); const old = await activeCatalog()
  for(const input of [file([example],'总计 2'),file([example,example]),file([{...example,title:'https://private.example'}]),
    file(Array.from({length:501},(_,i)=>({...example,sourceId:String(i+1)})),'')]) {
    await expect(importCatalog(input)).rejects.toThrow()
    expect(await activeCatalog()).toEqual(old)
  }
  await importCatalog(file([{...example, title:'替换',originalTitle:'',aliases:[]}]))
  expect(await localMatches('manga','海航')).toEqual([])
})

it('离线人工译名也能参与最终排序，不能把译名带到不同媒介',async()=>{
  await importCatalog(file([{...example,title:'航海王',originalTitle:'ONE PIECE',aliases:[]}]))
  const hits=await localMatches('manga','海贼王')
  expect(combinedResults('manga','海贼王',[],hits)).toMatchObject([{sourceId:'345',title:'航海王'}])
  expect(await localMatches('novel','海贼王')).toEqual([])
})

it('同名不同作者版本在离线截取前限定，不让较早的同名行占满结果',async()=>{
  const rows=Array.from({length:75},(_,i)=>({...example,sourceId:String(i+101),author:i===74?'甲、乙':'丙'}))
  await importCatalog(file(rows))
  expect(await localMatches('manga','海航 2020 作者:乙')).toMatchObject([{sourceId:'175'}])
  expect(await localMatches('manga','海航 2021 作者:乙')).toEqual([])
})

it('原词有前缀结果时仍可找到精确译名，不带入译名的番外；分媒介、年份及作者',async()=>{
  const rows = ['海贼王外传','航海王','航海王番外','ONE PIECE','海賊王'].map((title,i)=>({
    ...example,title,originalTitle:'',aliases:[],sourceId:String(i+1),author:i===3?'乙':'甲',
  }))
  await importCatalog(file(rows))
  const q = '海贼王 2020 作者：甲'
  const hits = await localMatches('manga',q)
  expect(combinedResults('manga',q,[],hits).map(h=>h.title)).toEqual(['航海王','海賊王','海贼王外传'])
  expect(await localMatches('novel',q)).toEqual([])
  expect(await localMatches('manga','海贼王 2021')).toEqual([])
  expect(await localMatches('manga','航海王 作者：乙')).toMatchObject([{title:'ONE PIECE'}])
})

it('既有离线目录不用重建也能跨卷标查找，先核卷号和副题，不让前 60 卷、同名系列或别名挤掉目标', async () => {
  const rows = Array.from({ length: 85 }, (_, i) => ({ ...example, sourceId: String(i + 1), originalTitle: '',
    title: `海航（${String(i + 1).padStart(2, '0')}） 潮声`, aliases: ['海航'] }))
  await importCatalog(file([...rows, { ...example, title: '海航', aliases: ['海航 第八十卷'] },
    { ...example, title: '长日 Vol. 2', originalTitle: '', aliases: [], sourceId: '400' },
    { ...example, title: '早春 第二册', originalTitle: '', aliases: [], sourceId: '401' }]))
  for (const [q, id] of [['海航 第八十卷：潮声 作者：作者', '80'], ['海航 Vol. 2', '2'], ['长日 第２卷', '400'], ['早春 (02)', '401']]) {
    const hits = await localMatches('manga', q)
    expect(hits.map(h => h.sourceId)).toEqual([id])
    expect(combinedResults('manga', q, [], hits)).toEqual(hits)
  }
  for (const q of ['海航 第2卷：归来', '海航 第九十卷', '海航 (02) 作者：另一位', '海航 第八十卷 2021']) {
    expect(await localMatches('manga', q)).toEqual([])
  }
  expect(await localMatches('novel', '海航 第二卷')).toEqual([])
})

// 仅回放公开开发录制的题名、类别、年份、ID；变体是本机查询，不代表源站会返回这些行。
it.each([
  [25, 'novel', '三体Ⅱ', ['9586']],
  [25, 'novel', '三体２：黑暗森林', ['9586']],
  [25, 'novel', '三体2：死神永生', []],
  [25, 'novel', '三体3', ['10538']],
  [39, 'novel', '我有一座冒险屋 11：生死迷藏', ['265363']],
  [39, 'novel', '我有一座冒险屋 1', ['483798']],
  [40, 'novel', '我不是戏神', ['554969']],
  [40, 'novel', '我不是戏神 4', ['558817']],
  [40, 'novel', '我不是戏神 第4卷', []],
  [36, 'manga', '夏目友人帐 第二卷', ['13578']],
  [36, 'manga', '夏目友人帳', ['3821','3430','13578','13579','13580','13581','13582','13583','13584','13585']],
] satisfies [number, MediaKind, string, string[]][])('开发录制 %i %s：%s 初筛、终排和旧索引一致', async (id, kind, q, expected) => {
  const row = JSON.parse(snapshot.trim().split('\n')[id - 1])
  expect(row.id).toBe(id)
  const items: [string, string, string, string | null][] = row.bg.items
  const data = items.map(([id, name_cn, platform, date]) => ({ id, name_cn, platform, date, type: 1 }))
  const hits = parseBangumiMedia({ data }, kind, q)
  expect(hits.map(h => h.sourceId)).toEqual(expected)
  expect(combinedResults(kind, q, [{ source:'bgm', state:'ok', items:hits, aliases:[], partial:false }])).toEqual(hits)
  expect(mediaTerms(kind, q)).toEqual([q])
  await importCatalog(file(data.filter(s => s.platform === (kind === 'novel' ? '小说' : '漫画')).map(s => ({
    ...example, kind, sourceId:s.id, title:s.name_cn, originalTitle:'', aliases:[], year:s.date ?? '', author:'',
  }))))
  const local = await localMatches(kind, q)
  expect(combinedResults(kind, q, [], local).map(h => h.sourceId)).toEqual(expected)
})

it('本机编号核对保留作者限制，别名不能改号，拉丁字母 X 不作编号', async () => {
  const row = { ...example, kind:'novel', originalTitle:'', aliases:[], author:'甲' }
  await importCatalog(file([
    { ...row, title:'海航 002：东岸', sourceId:'1' },
    { ...row, title:'海航 2：东岸', sourceId:'2', author:'乙' },
    { ...row, title:'海航Ⅲ：东岸', sourceId:'3', aliases:['海航 2：东岸'] },
    { ...row, title:'海航 X', sourceId:'4' },
  ]))
  expect((await localMatches('novel', '海航Ⅱ：东岸 作者：甲')).map(h => h.sourceId)).toEqual(['1'])
  expect(await localMatches('novel', '海航 10')).toEqual([])
  expect(await localMatches('novel', '海航 X')).toMatchObject([{ sourceId:'4' }])
})

it('紧凑批次号仍唯一，跨批重复来源号不影响现用目录，旧结果不可用于新批次', async () => {
  const input = { ...example, title: '纵贯北岸灯塔的路', author: '黄青、方林' }
  await importCatalog(file([input]))
  const first = (await activeCatalog())!
  expect(atob(first.revision + '==')).toHaveLength(16)
  const [hit] = await localMatches('manga', '作者 方林')
  expect(await readCatalogHit(hit, true)).toEqual(hit)
  const rows = Array.from({ length: 501 }, (_, i) => ({ ...input, sourceId: String(1000 + i) }))
  await expect(importCatalog(file([...rows, { ...rows[0], kind: 'novel' }]))).rejects.toThrow()
  expect(await activeCatalog()).toEqual(first)
  expect(await searchInsideTitles('manga', '北岸灯塔', first.revision, new AbortController().signal)).toEqual([hit])
  await importCatalog(file([input]))
  expect((await activeCatalog())?.revision).not.toBe(first.revision)
  expect(await readCatalogHit(hit)).toBeUndefined()
})
