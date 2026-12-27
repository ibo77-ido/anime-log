import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import MediaResume from '@/components/MediaResume'
import { recentPosition, resumeDestination } from './mediaResume'
import { blankPosition, type ShelfRecord } from './mediaShelf'
import type { Destination, WorkLinks } from './mediaLaunch'
import { BILI_TIMELINE_CACHE } from './updateCalendar'
import type { SeasonRow } from '@/types'

const first: ShelfRecord={id:'media_resume',kind:'novel',title:'读到这里',year:'',author:'',edition:'',region:'',sourceRef:'',links:[],
  position:{...blankPosition('novel'),number:3},linksAt:1,progressAt:3,updatedAt:1,deletedAt:0,restoredAt:0}
const anime = { work:{id:'w'},season:{id:'s',status:'watching',watchedEps:3,lastWatchedAt:2} } as SeasonRow
const page: Destination = {level:'work',label:'本季',url:'https://www.bilibili.com/bangumi/play/ss1'}
const episode: Destination = {level:'episode',label:'续看',url:'https://www.bilibili.com/bangumi/play/ep2'}
const prefs={order:[],hidden:[]}, work={favorite:'哔哩哔哩',bookmarks:[]}
describe('首页继续上次',()=>{
  it('仅按未完成的真实进度排序，资料修改、空白记录、回收及已完成不参与',()=>{
    const other={...first,id:'media_second',progressAt:5}
    expect(recentPosition([anime],[first,{...other,deletedAt:8},{...other,position:{...other.position,done:true}},
      {...other,position:blankPosition('novel')},{...other,progressAt:1,updatedAt:10}])).toEqual({at:3,record:first})
    const paused = {...anime,season:{...anime.season,resume:{episode:4,seconds:55},resumeAt:8}}
    expect(recentPosition([paused],[first])).toEqual({at:8,anime:paused})
    expect(recentPosition([{...paused,season:{...paused.season,status:'dropped'}}],[])).toBeUndefined()
    expect(recentPosition([anime],[{...first,position:blankPosition('novel')}])).toEqual({at:2,anime})
  })
  it('按位置字段判断开始：章节名可与空白文案相同，电影部号和空白文本不算进度',()=>{
    const novel = blankPosition('novel'), movie = blankPosition('movie')
    const chapter = {...first,position:{...novel,chapter:'未开始'}}
    expect(recentPosition([anime],[chapter])?.at).toBe(3)
    expect(recentPosition([anime],[{...first,position:{...novel,part:'  '}},
      {...first,kind:'movie',position:{...movie,number:1}}])?.at).toBe(2)
    const positions = [
      {...first,position:{...novel,volume:'上卷'}},{...first,position:{...novel,page:1}},
      {...first,kind:'movie',position:{...movie,seconds:12}},{...first,kind:'movie',position:{...movie,part:'上篇'}},
      {...first,kind:'variety',position:{...blankPosition('variety'),date:'2024-03-01'}},
    ] as const
    for (const record of positions) expect(recentPosition([],[record])?.at).toBe(3)
  })
  it('首选须可见、唯一，不能用资料页或搜索替代。私人入口始终要求确认',()=>{
    expect(resumeDestination([page,episode],prefs,work)).toMatchObject({url:episode.url,private:false})
    expect(resumeDestination([page],prefs,{bookmarks:[],last:work.favorite})).toBeNull()
    expect(resumeDestination([page],{...prefs,hidden:[work.favorite]},work)).toBeNull()
    expect(resumeDestination([page,episode,{...page,url:page.url+'2'}],prefs,work)).toBeNull()
    expect(resumeDestination([{level:'info',label:'资料',url:'https://www.bilibili.com/bangumi/media/md5'}],prefs,work)).toBeNull()
    expect(resumeDestination([],prefs,{favorite:'local:私人',bookmarks:[{name:'私人',url:'https://example.org/1'}]})).toMatchObject({private:true})
  })
  it('快捷入口独立检查私人地址，拒绝不安全地址和同名歧义，不回退到官方页',()=>{
    const favorite = 'local:私人', link = {name:'私人',url:'https://example.org/1'}
    for (const url of ['http://example.org/1','javascript:void(0)','https://example.org/book?token=123','https://localhost/']) {
      expect(resumeDestination([page],prefs,{favorite,bookmarks:[{...link,url}]})).toBeNull()
    }
    expect(resumeDestination([page],prefs,{favorite,bookmarks:[link,{...link,url:'https://example.org/2'}]})).toBeNull()
  })
  it('本地首选或书签结构损坏时不抛错、不将非字符串名称强转为匹配项',()=>{
    const favorite = 'local:私人', url = 'https://example.org/1'
    for (const value of [{favorite:42,bookmarks:[]},{favorite,bookmarks:null},{favorite,bookmarks:{}},
      {favorite,bookmarks:[null,{name:['私人'],url}]},{favorite,bookmarks:[{name:'私人',url:null}]},
      {favorite:'local:  ',bookmarks:[{name:'  ',url}]}]) {
      expect(resumeDestination([],prefs,value as unknown as WorkLinks)).toBeNull()
    }
  })
  it('只有能核对分集的 B 站主源才读取时间线，兼容旧季的 biliSeasonId',()=>{
    const read = vi.fn(()=>null)
    vi.stubGlobal('localStorage',{getItem:(key:string)=>key === BILI_TIMELINE_CACHE ? read() : null})
    try {
      const season = {...anime.season,biliSeasonId:1,episodes:[{no:4,title:'正片'}]}
      const render = (s:SeasonRow['season']) => renderToStaticMarkup(createElement(MediaResume,{
        shelf:[],rows:[{...anime,season:s}],openShelf:vi.fn(),openWork:vi.fn(),
      }))
      render({...season,source:'bgm',sourceLinks:[{key:'bili:1',title:'整季'}]})
      render({...season,episodes:[]})
      render({...season,mediaType:'movie'})
      render({...season,kind:'extra'})
      render({...season,sourceId:0})
      expect(read).not.toHaveBeenCalled()
      render(season)
      expect(read).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })
})
