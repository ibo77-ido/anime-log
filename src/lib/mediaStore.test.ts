import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, expect, it } from 'vitest'
import { db, AnimeDB } from '@/db'
import { changeRecord, draftRecord, saveRecord } from './mediaStore'
import { checkedRecord, hitLinks } from './mediaShelf'
import { requestMedia } from '../../shared/media-discovery.mjs'

beforeEach(async () => { await db.mediaShelf.clear() })
const draft = (edition = '') => ({ ...draftRecord('manga', '晴空'), edition, sourceRef: 'bgm:subject:123' })
it('旧版数据库升级保留收藏并提供独立的书架索引', async () => {
  const old = new Dexie('upgrade-shelf-test')
  old.version(7).stores({ works: 'id, title, pinned, deletedAt, createdAt, updatedAt' })
  const work = { id: 'w_prior', title: '旧版番库' }
  await old.table('works').put(work)
  old.close()
  const next = new AnimeDB(old.name)
  try {
    expect(await next.works.get(work.id)).toEqual(work)
    expect(await next.mediaShelf.count()).toBe(0)
    await next.mediaShelf.add(draft())
    expect(await next.mediaShelf.where('sourceRef').equals('bgm:subject:123').count()).toBe(1)
  } finally { await next.delete() }
})
it('同一来源各版进度独立，编辑、恢复冲突和过期写入不覆盖记录', async () => {
  const a = await saveRecord(draft('单行本'))
  const b = await saveRecord(draft('连载'))
  await expect(saveRecord(draft('单 行 本'))).rejects.toThrow(/版本/)
  const c = await changeRecord(a, { action: 'progress', position: { ...a.position, number: 7 } })
  await expect(changeRecord(a, { action: 'remove' })).rejects.toThrow(/变化/)
  await expect(changeRecord(b, { ...b, action: 'metadata', edition: '单行本' })).rejects.toThrow(/版本/)
  expect((await db.mediaShelf.get(b.id))?.position.number).toBe(0)
  const trash = await changeRecord(c, { action: 'remove' })
  await saveRecord(draft('单行本'))
  await expect(changeRecord(trash, { action: 'restore' })).rejects.toThrow(/版本/)
  expect((await db.mediaShelf.get(a.id))?.position.number).toBe(7)
})
it('维基数据只以原条目身份保存资料页，拒绝跨条目绑定', async () => {
  const response = await requestMedia('manga', '晴空', 'wikidata', new AbortController().signal, async url => Response.json(String(url).includes('wbgetentities') ? { success:1, entities:{ Q123:{id:'Q123',claims:{}} } } : {
    success: 1, searchinfo: { search: '晴空' }, search: [{ id: 'Q123', label: '晴空', description: '日本漫畫' }],
  }))
  const row = await saveRecord({ ...draft(), sourceRef: 'wikidata:item:Q123', links: hitLinks(response.items[0]) })
  expect(row.links).toEqual([{ label: '维基数据 · 作品资料', level: 'info', url: 'https://www.wikidata.org/wiki/Q123' }])
  expect(() => checkedRecord({ ...row, sourceRef: 'wikidata:item:Q987' })).toThrow(/不一致/)
})

it('起点仅从小说资料的有效编号生成作品级入口；解除后不再显示',async()=>{
  const data = {kind:'novel',source:'wikidata',sourceType:'item',sourceId:'Q92',title:'晴空',pageUrl:'https://www.wikidata.org/wiki/Q92',level:'info',qidianId:'12345'} as const
  const links=hitLinks(data)
  expect(links.map(l=>l.url)).toEqual(['https://www.qidian.com/book/12345/',data.pageUrl])
  expect(hitLinks({...data,kind:'manga'})).toHaveLength(1)
  expect(hitLinks({...data,qidianId:'54321?src=bad'})).toHaveLength(1)
  const stored=await saveRecord({...draftRecord('novel','晴空'),sourceRef:'wikidata:item:Q92',links})
  expect((await changeRecord(stored,{action:'unbind'})).links).toEqual([])
})

it('同一作品多平台直达保留原资料，待核对及不同媒介不生成；B站只有作品资料时不当播放',()=>{
  const source = {source:'wikidata',sourceType:'item',sourceId:'Q16',title:'晴空',level:'info',pageUrl:'https://www.wikidata.org/wiki/Q16'} as const
  const comic = {...source, kind:'manga',biliComicId:'56',qqComicId:'42'} as const
  expect(hitLinks(comic).map(l=>l.url)).toEqual(['https://manga.bilibili.com/detail/mc56','https://ac.qq.com/Comic/comicInfo/id/42',source.pageUrl])
  for (const hit of [{...comic,reviewKind:true},{...comic,kind:'novel' as const},{...comic,sourceId:'Q2'},{...comic,source:'wikipedia' as const}]) expect(hitLinks(hit)).toHaveLength(1)
  const screen = {...source,kind:'series',biliMediaId:'222'} as const
  expect(hitLinks(screen).map(l=>l.level)).toEqual(['info','info'])
  expect(hitLinks({...screen,biliSeasonId:'333'})[0]).toMatchObject({url:'https://www.bilibili.com/bangumi/play/ss333',level:'work'})
  expect(hitLinks({...screen,biliSeasonId:'333',biliMediaId:undefined})).toHaveLength(1)
})

it('手动补链保留版本、原资料、进度及同步来源；解除和并发写入相互隔离', async()=>{
  const original = {level:'info',label:'Open Library · 作品资料',url:'https://openlibrary.org/works/OL12W'} as const
  const row = await saveRecord({...draft(),sourceRef:'openlibrary:work:OL12W',links:[original]})
  const link = 'https://ac.qq.com/Comic/comicInfo/id/123'
  const next = await changeRecord(row,{action:'link',url:link+'/'})
  expect(next.links).toEqual([original,{level:'work',origin:'user',url:link,label:'腾讯动漫 · 自填作品页'}])
  expect(next.progressAt).toBe(row.progressAt); expect(next.sourceRef).toBe(row.sourceRef)
  await expect(changeRecord(row,{action:'unbind'})).rejects.toThrow(/变化/)
  await expect(changeRecord(next,{action:'link',url:link+'1'})).rejects.toThrow(/先解除/)
  const clean=await changeRecord(next,{action:'unbind'})
  expect(clean.links).toEqual([next.links[1]])
  expect((await changeRecord(clean,{action:'unlink',url:link})).links).toEqual([])
  expect(()=>checkedRecord({...next,links:[{...next.links[1],url:link+'?v=2'}]})).toThrow()
  expect(()=>checkedRecord({...next,links:[{...next.links[1],url:'https://www.qidian.com/book/12/'}]})).toThrow()
})

it('公开作品页仅收本类作品或整季地址，不保存跟踪参数、分集、分话或私人链接', async()=>{
  const {userWorkLink} = await import('../../shared/media-shelf.mjs')
  for(const kind of ['movie','series','documentary','variety'] as const) {
    expect(userWorkLink(kind,'https://www.bilibili.com/bangumi/play/ss12/')?.url).toBe('https://www.bilibili.com/bangumi/play/ss12')
    expect(userWorkLink(kind,'https://v.qq.com/x/cover/mzc002007knmh3g.html')?.origin).toBe('user')
    for(const url of ['https://www.bilibili.com/bangumi/play/ep12','https://v.qq.com/x/cover/abc.html','https://www.qidian.com/book/12/','https://www.iqiyi.com/a_abcd.html?share=1','https://www.mgtv.com.evil.org/h/1.html']) expect(userWorkLink(kind,url)).toBeNull()
  }
  expect(userWorkLink('novel','https://www.jjwxc.net/onebook.php?novelid=4292425')?.url).toBe('https://m.jjwxc.net/book2/4292425')
  expect(userWorkLink('novel','https://www.qidian.com/book/12')?.url).toBe('https://www.qidian.com/book/12/')
  for(const url of ['https://manga.bilibili.com/mc42/551','https://www.qidian.com/book/12','https://other.example.org/read/23','https://ac.qq.com/Comic/comicInfo/id/123?p=1']) expect(userWorkLink('manga',url)).toBeNull()
})
