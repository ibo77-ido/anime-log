import { describe, it, expect, vi } from 'vitest'
import { mediaQuery } from './mediaQuery'
import { combinedResults, searchMedia, type SourceUpdate } from './mediaSearch'
import { mediaKinds, type MediaHit } from '../../shared/media-discovery.mjs'

describe('同名作品限定', () => {
  it('不截断数字标题、季号或无间隔的数字，年份与作者不作为标题别名', () => {
    for (const text of ['1984','晴空2023','晴空 第2季','晴空 2','晴空 200']) {
      expect(mediaQuery('series',text)).toMatchObject({ title:text,year:'',author:'' })
    }
    expect(mediaQuery('movie','《夏天 1999》')).toMatchObject({title:'夏天 1999',year:''})
    expect(mediaQuery('novel','《夏天 1999》 2004 作者：海')).toMatchObject({title:'夏天 1999',year:'2004',author:'海'})
    expect(mediaQuery('novel','《夏天 １９９９》 ２０２４ 作者：海')).toMatchObject({title:'夏天 １９９９',year:'2024',author:'海'})
    expect(mediaQuery('novel','《故事 作者：佚名》')).toMatchObject({title:'故事 作者：佚名',year:'',author:''})
    expect(mediaQuery('movie','晴空 作者：笔名').title).toBe('晴空 作者：笔名')
    expect(mediaQuery('novel','晴空（２０２１） 作者：笔名')).toMatchObject({title:'晴空',year:'2021',author:'笔名'})
  })
  it('书名号内的年份在公开书目和节目源不被二次拆分', async () => {
    const request = vi.fn(async (url: string) => Response.json(url.includes('tvmaze') ? [] : {numFound:0,start:0,docs:[]}))
    vi.stubGlobal('fetch',request)
    try {
      for (const [kind,source] of [['series','tvmaze'],['novel','openlibrary']] as const) {
        const publish = vi.fn()
        await searchMedia(kind,'《夏天 1999》 2024',[source],new AbortController().signal,publish)
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({source,state:'empty'}))
      }
      expect(request.mock.calls.map(([url]) => {
        const params = new URL(url).searchParams
        return params.get('q') || params.get('title')
      })).toEqual(['夏天 1999','夏天 1999'])
    } finally { vi.unstubAllGlobals() }
  })
  it('补查途中换词或换类，响应迟到也不能写回；未开启额外平台请求', async () => {
    const stop = new AbortController(), publish = vi.fn()
    const lookup = vi.fn(async () => {
      stop.abort()
      return {state:'empty' as const,items:[]}
    })
    await searchMedia('series','夏天 2021',['wikidata','wikidata'],stop.signal,publish,lookup)
    expect(lookup).toHaveBeenCalledExactlyOnceWith('series','夏天','wikidata',expect.any(AbortSignal),false,false,true)
    expect(publish).not.toHaveBeenCalled()
  })
  it.each(mediaKinds)('%s：只发题名，不借用同作其他来源的年份或作者', async kind => {
    const base: MediaHit = {kind,source:'bgm',sourceType:'subject',title:'晴空',sourceId:'1',year:'2021',author:'甲、乙'}
    const items = [base,{...base,sourceId:'2',year:'2020'},{...base,sourceId:'3',year:undefined}]
    const reading = kind === 'novel' || kind === 'manga'
    if (reading) items.push({...base,sourceId:'4',author:'甲乙'},{...base,sourceId:'5',author:undefined})
    const lookup = vi.fn(async()=>({state:'ok' as const,items}))
    const updates: SourceUpdate[] = []
    const q = reading ? '晴空 2021 作者：乙' : '晴空 (2021)'
    await searchMedia(kind,q,['bgm'],new AbortController().signal,u=>updates.push(u),lookup)
    expect(lookup).toHaveBeenCalledExactlyOnceWith(kind,'晴空','bgm',expect.any(AbortSignal),false,false,true)
    expect(updates[0].items).toEqual([base])
    expect(combinedResults(kind,q,updates,items)).toEqual([base])
    expect(combinedResults(kind,'晴空 2019',updates,items)).toEqual([])
  })
  it('即使按别名补查，也不能用错误年份回填结果；错误和空匹配分开', async()=>{
    const hit: MediaHit = {kind:'manga',source:'bgm',sourceType:'subject',title:'航海王',sourceId:'1',year:'2023'}
    const updates: SourceUpdate[]=[]
    const lookup=vi.fn(async(_kind:string,q:string)=>q==='航海王'?{state:'ok' as const,items:[hit]}:{state:'empty' as const,items:[]})
    await searchMedia('manga','海贼王 2020',['bgm'],new AbortController().signal,u=>updates.push(u),lookup)
    expect(lookup.mock.calls.map(a=>a[1])).toEqual(['海贼王','航海王'])
    expect(updates[0]).toMatchObject({state:'empty',items:[],partial:false})
    await searchMedia('manga','海贼王 2020',['bgm'],new AbortController().signal,u=>updates.push(u),async()=>({state:'blocked',items:[hit]}))
    expect(updates[1]).toMatchObject({state:'blocked',items:[],partial:true})
  })
})

it('只有阅读作者限定才按编号补查，不外发作者；未核对不能当空结果或命中', async () => {
  const hit = {kind:'novel',title:'海风',source:'wikidata',sourceType:'item',sourceId:'Q1'}
  const request = vi.fn(async (_url:string) => {
    const verified = request.mock.calls.length === 1
    return Response.json({state:'ok',items:[verified ? {...hit,author:'小周'} : hit],supplementFailed:!verified})
  })
  vi.stubGlobal('fetch', request)
  try {
    const updates: SourceUpdate[] = []
    for (const query of ['《海风》 作者：小周','海风 作者：小肖','海风 2022','海风']) {
      await searchMedia('novel',query,['wikidata'],new AbortController().signal,u => updates.push(u))
    }
    expect(request.mock.calls.map(([url]) => Object.fromEntries(new URL(url,'http://localhost').searchParams)))
      .toEqual(['wikidataAuthor','wikidataAuthor','wikidata','wikidata'].map(source=>({kind:'novel',q:'海风',source})))
    expect(updates[0]).toMatchObject({items:[{author:'小周'}],partial:false})
    expect(updates[1]).toMatchObject({items:[],partial:true})
    expect(updates[2].items).toHaveLength(0)
    expect(updates[3].items).toHaveLength(1)
  } finally { vi.unstubAllGlobals() }
})
