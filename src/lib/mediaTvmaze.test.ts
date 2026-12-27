import { describe, expect, it, afterEach, vi } from 'vitest'
import { lookupTvmaze } from './mediaTvmaze'
import { checkedRecord, hitLinks, blankPosition } from './mediaShelf'
import { mediaRef } from '../../shared/media-discovery.mjs'
import { availableSources, selectedSources } from './mediaSearch'
const show = (id:number,name:string,type='Scripted') => ({ show:{ id, name, type, url:`https://www.tvmaze.com/shows/${id}/slug`,
  premiered:'2023-01-15', officialSite:'https://v.qq.com/x/cover/mzc00200dh2x816/y4101denjjn.html',webChannel:{country:{name:'China'}} } })
const signal = new AbortController().signal
const run = () => lookupTvmaze('series','三体',signal)
afterEach(() => vi.unstubAllGlobals())
describe('TVmaze 节目级身份',()=>{
  it('只在明确支持的媒介列出，不默认勾选',()=>{
    for(const kind of ['series','documentary','variety'] as const) {
      expect(availableSources(kind)).toContain('tvmaze'); expect(selectedSources(kind)).not.toContain('tvmaze')
    }
    for(const kind of ['novel','manga','movie'] as const) expect(availableSources(kind)).not.toContain('tvmaze')
  })
  it('查别名区分翻拍，排除动画，不使用站外视频链接',async()=>{
    const fn = vi.fn().mockResolvedValueOnce(Response.json([show(53277,'3 Body Problem'),show(65038,'Three-Body'),show(56716,'San Ti','Animation')]))
      .mockResolvedValueOnce(Response.json([{name:'三体'}])).mockResolvedValueOnce(Response.json([{name:'三体'}]))
    vi.stubGlobal('fetch',fn)
    const {state,items} = await run()
    expect(state).toBe('ok');expect(items.map(mediaRef)).toEqual(['tvmaze:show:53277','tvmaze:show:65038'])
    expect(fn).toHaveBeenCalledTimes(3)
    expect(fn.mock.calls[0][1]).toMatchObject({signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'})
    expect(items[1]).toMatchObject({title:'三体',originalTitle:'Three-Body',year:'2023',region:'China'})
    const links = hitLinks(items[1]);expect(links).toEqual([{label:'TVmaze · 作品资料',url:'https://www.tvmaze.com/shows/65038/slug',level:'info'}])
    const row = { id:'media_tvmaze',kind:'series' as const,title:'三体',author:'',year:'2023',edition:'',region:'China',links,
      position:blankPosition('series'),sourceRef:mediaRef(items[1]),progressAt:1,linksAt:1,updatedAt:1,deletedAt:0,restoredAt:0 }
    expect(checkedRecord(row)).toEqual(row)
    expect(()=>checkedRecord({...row,sourceRef:'tvmaze:show:53277'})).toThrow()
    expect(()=>checkedRecord({...row,kind:'movie',position:blankPosition('movie')})).toThrow()
    expect(()=>checkedRecord({...row,links:[{...links[0],url:'https://api.tvmaze.com/shows/65038'}]})).toThrow()
  })
  it('不接受数字近似、错误编号、错媒介或冒充同季的节目页', async()=>{
    const broken = show(5,'三体');broken.show.url='https://www.tvmaze.com/shows/6/slug'
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json([broken]))
      .mockResolvedValueOnce(Response.json([show(5,'Story 2024','Reality'),show(2,'歌手2024','News')]))
      .mockResolvedValueOnce(Response.json([{name:'故事2024'}]))
      .mockResolvedValueOnce(Response.json([show(3,'Series','Documentary')]))
      .mockResolvedValueOnce(Response.json([{name:'人生一串'}])))
    expect((await run()).state).toBe('invalid')
    expect((await lookupTvmaze('variety','歌手2024',signal)).state).toBe('empty')
    expect((await lookupTvmaze('documentary','人生一串第二季',signal)).state).toBe('empty')
  })
  it('结构化类型冲突时不另猜分类，也不靠别名把动画、纪录片塞回电视剧', async()=>{
    const tagged = (id:number,type:string,genre:string) => ({show:{...show(id,'晨星',type).show,genres:[genre]}})
    const fn = vi.fn().mockResolvedValueOnce(Response.json([
      tagged(1,'Scripted','Anime'),tagged(2,'Scripted','Documentary'),tagged(3,'Scripted','Drama'),
      tagged(4,'Scripted','Animation'),tagged(5,'Documentary','Drama'),tagged(6,'Scripted','Reality'),
    ])).mockResolvedValueOnce(Response.json([tagged(7,'Reality','Anime'),tagged(8,'Game Show','Comedy')]))
      .mockResolvedValueOnce(Response.json([tagged(9,'Documentary','Variety'),tagged(10,'Documentary','History')]))
    vi.stubGlobal('fetch',fn)
    for (const [kind,expected] of [['series','3'],['variety','8'],['documentary','10']] as const) {
      const result=await lookupTvmaze(kind,'晨星',signal)
      expect(result.items.map(h=>h.sourceId)).toEqual([expected])
    }
    expect(fn).toHaveBeenCalledTimes(3)
  })
  it('相似题名、番外、不同数字不能当作已核实的节目，也不为旧前缀结果追加请求',async()=>{
    const fn=vi.fn().mockResolvedValueOnce(Response.json([show(1,'星海特别篇'),show(2,'星海先导片'),show(3,'星海岸'),show(4,'星海')]))
      .mockResolvedValueOnce(Response.json([show(5,'Station 20'),show(6,'Station 2')]))
    vi.stubGlobal('fetch',fn)
    expect((await lookupTvmaze('series','星海',signal)).items.map(h=>h.sourceId)).toEqual(['4'])
    expect((await lookupTvmaze('series','Station 2',signal)).items.map(h=>h.sourceId)).toEqual(['6'])
    expect(fn).toHaveBeenCalledTimes(2)
  })
  it('别名不能掩盖正名的季号，也不能把普通节目页冒充某季',async()=>{
    const fn=vi.fn().mockImplementation(async(path:string)=>Response.json(path.endsWith('/akas')
      ? [{name:'晨星第二季'}] : [show(1,'晨星第一季'),show(2,'Morning Star'),show(3,'Morning Star Season 1')]))
    vi.stubGlobal('fetch',fn)
    expect(await lookupTvmaze('series','晨星第二季',signal)).toEqual({state:'empty',items:[]})
    expect(fn).toHaveBeenCalledOnce()
  })
  it('按完整首播日期区分同名重制；年份不能单独证明题名，也不能由别名盖过',async()=>{
    const dated = (id:number,name:string,premiered:string|null) => ({show:{...show(id,name).show,premiered}})
    const fn=vi.fn().mockResolvedValueOnce(Response.json([
      dated(1,'晨星','2020-01-01'),dated(2,'晨星','2023-02-29'),dated(3,'晨星','2023-02-28'),
      dated(4,'晨星',null),dated(5,'Old Star','2020-01-01'),dated(6,'Morning Star','2023-03-01'),
    ])).mockResolvedValueOnce(Response.json([{name:'晨星'}]))
    vi.stubGlobal('fetch',fn)
    const res = await lookupTvmaze('series','晨星 2023',signal)
    expect(res.state).toBe('ok')
    expect(res.items.map(h=>h.sourceId)).toEqual(['3','6'])
    expect(res.items[1]).toMatchObject({title:'晨星',year:'2023',originalTitle:'Morning Star',level:'info',pageUrl:'https://www.tvmaze.com/shows/6/slug'})
    expect(fn).toHaveBeenCalledTimes(2)
    expect(fn.mock.calls[1][0]).toBe('https://api.tvmaze.com/shows/6/akas')
  })
  it('全角数字和间隔不能让季号穿透别名核对；明确的普通分季仍可匹配',async()=>{
    const fn=vi.fn().mockResolvedValueOnce(Response.json([show(1,'Morning Star'),show(2,'晨星第一季'),show(3,'晨星第二季')]))
      .mockResolvedValueOnce(Response.json([{name:'晨星第２季'}]))
    vi.stubGlobal('fetch',fn)
    expect((await lookupTvmaze('series','晨星 第 ２ 季',signal)).items.map(h=>h.sourceId)).toEqual(['3'])
    expect(fn).toHaveBeenCalledOnce()
  })
  it('别名核对失败保留已验证的节目，不在限流后继续请求', async()=>{
    const fn=vi.fn().mockResolvedValueOnce(Response.json([show(5,'三体'),show(6,'Three'),show(7,'Body')]))
      .mockResolvedValueOnce(new Response('',{status:429}))
    vi.stubGlobal('fetch',fn)
    const res = await run();expect(res.state).toBe('blocked');expect(res.items).toHaveLength(1)
    expect((await run()).state).toBe('blocked');expect(fn).toHaveBeenCalledTimes(2)
  })
})
