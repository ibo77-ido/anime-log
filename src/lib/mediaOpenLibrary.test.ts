import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupLibrary, parseLibrary, previouslyReviewed } from './mediaOpenLibrary'
import { blankPosition, checkedRecord, hitLinks } from './mediaShelf'
import { mediaRef } from '../../shared/media-discovery.mjs'
import { selectedSources } from './mediaSearch'
const book = {key:'/works/OL34294890W',title:'开端',author_name:['&#31048;&#31095;&#21531;'],first_publish_year:2022}
const data = {numFound:1,start:0,docs:[book]}
const edition = {key:'/books/OL46511163M',title:book.title,isbn:['9781087911397','1087911397']}
const single = {...data,docs:[{...book,editions:{numFound:1,start:0,numFoundExact:true,docs:[edition]}}]}
const subject = (tags:string[]) => ({...data,docs:[{...book,subject:tags}]})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
describe('Open Library 低频交互书目', () => {
  it('同名书只有书目证据时须手动核对，作者名解码，资料页与书号一致', () => {
    expect(selectedSources('novel')).not.toContain('openlibrary')
    const [h] = parseLibrary(data,'novel','开端')
    expect(h).toMatchObject({ title:'开端',author:'祈祷君',reviewKind:true,year:'2022' })
    const links = hitLinks(h)
    expect(links).toEqual([{level:'info',label:'Open Library · 作品资料',url:'https://openlibrary.org/works/OL34294890W'}])
    const row = {id:'media_ol0001',kind:'novel' as const,position:blankPosition('novel'),title:h.title,links,author:h.author!,
      sourceRef:mediaRef(h),edition:'',region:'',year:'2022',linksAt:0,progressAt:0,updatedAt:0,restoredAt:0,deletedAt:0}
    expect(checkedRecord(row)).toEqual(row)
    expect(previouslyReviewed(h,[row])).toEqual([row])
    const [hinted] = parseLibrary(single,'novel','开端')
    expect(hinted).toEqual({...h,summary:'版次 ISBN 9781087911397'})
    expect(hitLinks(hinted)).toEqual(links)
    expect(previouslyReviewed(hinted,[row])).toEqual([row])
    expect(h.reviewKind).toBe(true)
    for (const change of [{year:''},{edition:'上册'},{author:''},{author:'甲'},{title:'开端2'},{deletedAt:1},{sourceRef:'openlibrary:work:OL1W'},{links:[]}]) {
      expect(previouslyReviewed(h,[{...row,...change}])).toEqual([])
    }
    expect(previouslyReviewed(h,[{...row,kind:'manga'}])).toEqual([])
    for (const tags of [['Novels','Manga'],['Nonfiction'],['Animation'],['Novels']]) {
      expect(previouslyReviewed(parseLibrary(subject(tags),'novel','开端')[0],[row])).toEqual([])
    }
    expect(() => checkedRecord({...row,sourceRef:'openlibrary:work:OL1W'})).toThrow()
    expect(() => checkedRecord({...row,kind:'movie',position:blankPosition('movie')})).toThrow()
    expect(() => checkedRecord({...row,links:[{...links[0],url:'https://bgm.tv/subject/1'}]})).toThrow()
  })
  it('只提示唯一有效的 ISBN-13，重复值去重，错误校验位或冲突号码不猜', () => {
    const summary = (isbn:unknown[]) => parseLibrary({...data,docs:[{...book,editions:{docs:[{...edition,isbn}]}}]},'novel',book.title)[0].summary
    expect(summary(['9791090636071','9791090636071'])).toBe('版次 ISBN 9791090636071')
    for (const isbn of [[],['1087911397'],['9781087911398'],['4006381333931'],[9781087911397],
      ['9781087911397','9787555295365'],['9781087911397','9781087911398'],['9781087911397','1087911398']]) {
      expect(summary(isbn),String(isbn)).toBeUndefined()
    }
  })
  it('无效版次号、题名不符、混合或只展开部分版次时不提示', () => {
    for (const editions of [
      {docs:[{...edition,key:book.key}]}, {docs:[{...edition,key:'/books/OL0M'}]},
      {docs:[{...edition,title:'开端 第2册'}]}, {docs:[{...edition,title:'开端 修订版'}]},
      {docs:[edition,{...edition,key:'/books/OL18M'}]}, {numFound:2,docs:[edition]},
      {start:1,docs:[edition]}, {numFoundExact:false,docs:[edition]},
    ]) {
      const [hit] = parseLibrary({...data,docs:[{...book,editions}]},'novel',book.title)
      expect(hit.summary).toBeUndefined()
    }
    const conflict = {...data,docs:[{...single.docs[0],subject:['Novels','Manga']}]}
    expect(parseLibrary(conflict,'novel',book.title)[0].summary).toBeUndefined()
  })
  it('区分小说、漫画、泛虚构及冲突标签，不把图像小说当作文字小说', () => {
    expect(parseLibrary(subject(['Graphic novels']),'novel','开端')).toEqual([])
    expect(parseLibrary(subject(['Novels']),'manga','开端')).toEqual([])
    expect(parseLibrary(subject(['Fiction']),'novel','开端')[0].reviewKind).toBe(true)
    expect(parseLibrary(subject(['Manga','Novels']),'manga','开端')[0].reviewKind).toBe(true)
    expect(parseLibrary(subject(['Light novels']),'novel','开端')[0].reviewKind).toBe(false)
    expect(parseLibrary(subject(['Comics & Manga']),'manga','开端')[0].reviewKind).toBe(false)
    expect(parseLibrary({...data,docs:[{...book,title:'Beginning',editions:{docs:[{key:'/books/OL42M',title:'开端'}]}}]},'novel','开端')[0].title).toBe('Beginning')
  })
  it('题材、改编关系和研究对象不能单独证明作品体裁', () => {
    for (const tags of [['Manga -- History and criticism'],['日本漫画研究'],['How to draw manga'],['Manga','Study guides']]) {
      expect(parseLibrary(subject(tags),'manga',book.title)[0]?.reviewKind, tags.join(' / ')).toBe(true)
    }
    for (const tags of [['Novels','Criticism and interpretation'],['Novels','Graphic novel adaptations'],['Novels','Periodicals']]) {
      expect(parseLibrary(subject(tags),'novel',book.title)[0]?.reviewKind, tags.join(' / ')).toBe(true)
    }
    expect(parseLibrary(subject(['Novels']),'series',book.title)).toEqual([])
  })
  it('独立漫画形式标签与泛小说分开；冲突证据只待核对', () => {
    for (const tag of ['Comics & Graphic Novels','Graphic memoirs','Comic books, strips, etc.','圖像小說','日本漫画','Webtoons']) {
      expect(parseLibrary(subject([tag]),'manga',book.title)[0]?.reviewKind,tag).toBe(false)
      expect(parseLibrary(subject([tag]),'novel',book.title),tag).toEqual([])
    }
    expect(parseLibrary(subject(['Graphic novels','Novels']),'novel',book.title)[0].reviewKind).toBe(true)
  })
  it('跨卷、改编和非分册编号不作作品别名；同卷译名仍指向原作品资料', () => {
    const edition = (title:string,key='/books/OL17M') => ({title,key})
    const work = {...book,title:'Skyline Vol. 2',subject:['Manga'],editions:{docs:[
      edition('天际线 第1卷'),edition('天际线 第2卷','/books/OL18M'),edition('天际线 第3卷','/works/OL19W'),
    ]}}
    const sample = {...data,docs:[work]}
    expect(parseLibrary(sample,'manga','天际线 第1卷')).toEqual([])
    expect(parseLibrary(sample,'manga','天际线 第3卷')).toEqual([])
    const [hit] = parseLibrary(sample,'manga','天际线 第2卷')
    expect(hit).toMatchObject({title:work.title,aliases:['天际线 第2卷'],reviewKind:false,level:'info',pageUrl:'https://openlibrary.org/works/OL34294890W'})
    const prose = {...data,docs:[{...book,title:'Skyline',subject:['Novels'],editions:{docs:[edition('天际线 漫画版')]}}]}
    expect(parseLibrary(prose,'novel','天际线 漫画版')).toEqual([])
  })
  it('查询明确到数字、初版年或分册时不能凭前缀命中，普通漫画系列词仍能找到分卷', () => {
    const named = (title:string) => ({...data,docs:[{...book,title,subject:['Manga']}]})
    expect(parseLibrary(named('Skyline Vol. 10'),'manga','Skyline Vol. 1')).toEqual([])
    expect(parseLibrary(named('Skyline Vol. 10'),'manga','Skyline')).toHaveLength(1)
    expect(parseLibrary(named('天际线 10'),'manga','天际线 1')).toEqual([])
    expect(parseLibrary(named('天际线'),'manga','天际线 2022')).toHaveLength(1)
    expect(parseLibrary(named('天际线'),'manga','天际线 2020')).toEqual([])
    expect(parseLibrary(named('1984'),'manga','1984')).toHaveLength(1)
    expect(parseLibrary({...data,docs:[{...book,title:'天际线 第2册',subject:['Novels']}]},'novel','天际线')).toEqual([])
  })
  it('卷号后有副标题也须一致，不能用研究书或旧版译名给另一媒介导流', () => {
    const named = (title:string,alias:string,tags:string[]) => ({...data,docs:[{...book,title,subject:tags,
      editions:{docs:[{key:'/books/OL71M',title:alias}]}}]})
    const work=named('Orbit Vol. 2: Dawn','轨道 第1卷：夜',['Manga'])
    expect(parseLibrary(work,'manga','轨道 第1卷：夜')).toEqual([])
    expect(parseLibrary(named('How to Draw Manga','漫画技法',['Manga']),'manga','漫画技法')[0].reviewKind).toBe(true)
    expect(parseLibrary(named('Orbit: A Graphic Novel','轨道',['Graphic novels']),'manga','轨道')[0].reviewKind).toBe(false)
    expect(parseLibrary(named('Orbit','轨道',['Japanese Manga']),'novel','轨道')).toEqual([])
    expect(parseLibrary(named('Orbit','轨道',['Novels','Nonfiction']),'novel','轨道')[0].reviewKind).toBe(true)
  })
  it('损坏数据不冒充空结果；限制访问速率，不发送正确书名之外的内容、不带账号', async () => {
    vi.useFakeTimers()
    const request = vi.fn().mockResolvedValueOnce(Response.json(single)).mockResolvedValueOnce(Response.json({...data,docs:[]}))
      .mockResolvedValueOnce(new Response('',{status:429})).mockResolvedValueOnce(Response.json({numFound:0,start:0,docs:[]}))
    vi.stubGlobal('fetch', request)
    const signal = new AbortController().signal
    expect((await lookupLibrary('movie','开端',signal)).state).toBe('invalid')
    expect((await lookupLibrary('novel','开端',signal)).items[0]).toMatchObject({reviewKind:true,summary:'版次 ISBN 9781087911397'})
    expect(new URL(request.mock.calls[0][0]).searchParams.get('fields')?.split(',')).toContain('editions.isbn')
    expect(new URL(request.mock.calls[0][0]).searchParams.get('title')).toBe('开端')
    expect(request.mock.calls[0][1]).toMatchObject({credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
    expect((await lookupLibrary('novel','开端',signal)).state).toBe('ok')
    expect((await lookupLibrary('novel','次词',signal)).state).toBe('blocked')
    expect(request).toHaveBeenCalledOnce()
    for (const state of ['invalid','blocked','empty']) {
      vi.advanceTimersByTime(1200)
      expect((await lookupLibrary('novel','次词',signal)).state).toBe(state)
    }
    expect((await lookupLibrary('novel','开端',AbortSignal.abort())).state).toBe('timeout')
  })
})
