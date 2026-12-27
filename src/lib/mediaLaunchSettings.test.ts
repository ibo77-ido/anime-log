import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MediaLaunchSettings, { filterPrivateLinks } from '@/components/MediaLaunchSettings'
import { resumeDestination } from './mediaResume'
import { addPrivateLink, changePlatform, directPlatforms, launchKey, listPrivateLinks, loadPlatforms, loadWorkLinks,
  ordered, platformKey, replacePrivateLink, searchLinks, setLaunchChoice, subscribeLaunch, unlinkPrivateLink } from './mediaLaunch'

const first = { name: '本机收藏', url: 'https://example.com/read/123' }
const second = { name: '备用', url: 'https://example.org/456' }
const key = launchKey('novel', 'media_removed')
const otherKey = launchKey('anime', 'other')
const store = new Map<string, string>()
const storage = {
  get length() { return store.size },
  key: (i: number) => [...store.keys()][i] ?? null,
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, value: string) => { store.set(k, value) },
  removeItem: (k: string) => { store.delete(k) },
}
function put(k: string, value: unknown) { store.set(k, JSON.stringify(value)) }
function render() { return renderToStaticMarkup(createElement(MediaLaunchSettings)) }

beforeEach(() => {
  store.clear()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('不得访问外站') }))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('本机私人链接管理', () => {
  it('同名作品的不同版本、检索词和同编号的其他媒介不共用私链或首选', () => {
    const bookmark = { ...first, title: '晴空' }
    expect(addPrivateLink(key, bookmark)).toBeUndefined()
    expect(setLaunchChoice(key, 'favorite', 'local:' + first.name)).toBe(true)
    for (const other of [launchKey('novel', 'media_second'), launchKey('novel', 'query:晴空'), launchKey('manga', 'media_removed')]) {
      expect(loadWorkLinks(other)).toEqual({ bookmarks: [] })
      expect(setLaunchChoice(other, 'favorite', 'local:' + first.name)).toBe(false)
    }
    expect(loadWorkLinks(key)).toMatchObject({ favorite: 'local:' + first.name, bookmarks: [bookmark] })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('平台搜索与书架检索一致，不把网址形标题或控制字符传给站点', () => {
    for (const title of ['https://example.com/read/123', 'https：//example.com/read/123', '站点 https：／／example.com/secret',
      ' //example.org/book/1 ', '晴\u0000空', '不完整\ud800']) {
      expect(searchLinks('novel', title)).toEqual([])
    }
    const title = '山海 Ａ＆Ｂ #1 🌙'
    const links = searchLinks('anime', ` ${title} `)
    expect(links).toHaveLength(4)
    expect(links.every(link => link.url.endsWith(encodeURIComponent(title)))).toBe(true)
  })
  it('同一整季只呈现一次；同平台不同编号保留歧义，搜索页不能伪装成作品页', () => {
    const page = { level: 'work' as const, label: '作品页', url: 'https://www.bilibili.com/bangumi/play/ss8' }
    const work = { favorite: '哔哩哔哩', bookmarks: [] }
    const pages = [page, { ...page, url: page.url + '/' }, { ...page, url: searchLinks('anime', '片名')[0].url }]
    expect(directPlatforms(pages)).toEqual([{ ...page, name: work.favorite }])
    expect(resumeDestination(pages, loadPlatforms(), work)?.url).toBe(page.url)
    expect(resumeDestination([...pages, { ...page, url: page.url + '1' }], loadPlatforms(), work)).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('直接列出已移除作品、搜索与原番库的私链，不读取其他命名空间或访问地址', () => {
    const query = launchKey('manga', 'query:一 & 二')
    const ignored = ['anime-log:sync', 'anime-log:launch:2:anime:old', 'anime-log:launch:1:other:a',
      'anime-log:launch:1:anime:%', 'anime-log:launch:1:anime:', platformKey]
    for (const k of [key, otherKey, query, ...ignored]) put(k, { bookmarks: [first] })
    const read = vi.spyOn(storage, 'getItem')
    const { items, incomplete } = listPrivateLinks()
    expect(incomplete).toBe(false)
    expect(items.map(b => [b.kind, b.id])).toEqual([['novel', 'media_removed'], ['anime', 'other'], ['manga', 'query:一 & 二']])
    expect(read.mock.calls.flat()).toEqual([key, otherKey, query])
    const html = render()
    expect(html).toContain('常用平台')
    expect(html).toContain('example.com')
    expect(html).toContain('查看地址')
    expect(html).not.toContain(first.url)
    expect(html).not.toMatch(/<a\b|\bhref=|\bsrc=/)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('仅按可见的作品、检索词、分类、名称和域名组合查找，不匹配隐藏的路径和参数', () => {
    const query = launchKey('manga', 'query:晴空 续篇')
    put(key, { bookmarks: [{ ...first, title: '晴空', url: 'https://example.com/secretpart?chapter=777' }] })
    put(query, { bookmarks: [second] })
    put(otherKey, { bookmarks: [first] })
    const before = new Map(store)
    const { items } = listPrivateLinks()
    const keys = (q: string) => filterPrivateLinks(items, q).map(({ item }) => item.key)
    expect(keys('  ')).toEqual([key, query, otherKey])
    expect(keys('晴空')).toEqual([key, query])
    expect(keys('  EXAMPLE.COM  小说 本机收藏')).toEqual([key])
    expect(keys('搜索 续篇 备用')).toEqual([query])
    expect(keys('番剧 other')).toEqual([otherKey])
    for (const term of ['secretpart', '777', 'chapter', 'https://', 'media_removed']) expect(keys(term)).toEqual([])
    const html = render()
    expect(html).toContain('aria-label="查找私人链接"')
    expect(html).toContain('更换地址')
    expect(html).not.toMatch(/secretpart|777|新的私人链接地址|私人链接地址|\bhref=|\bsrc=/)
    expect(store).toEqual(before)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('原位换址只写一次，保留其他窗口的增量、首选、上次使用、原排序和未识别字段', () => {
    const original = { ...first, title: '晴空', extra: { future: 1 } }
    const invalid = { name: '旧数据', url: 'http://example.com' }
    put(key, { bookmarks: [original] })
    const [item] = listPrivateLinks().items
    const latest = { favorite: 'local:本机收藏', last: 'local:本机收藏', extra: true, bookmarks: [second, original, invalid] }
    put(key, latest)
    put(otherKey, { bookmarks: [original] })
    put(platformKey, { hidden: ['腾讯视频'] })
    const before = new Map(store)
    const listener = vi.fn(), unsubscribe = subscribeLaunch(listener)
    const write = vi.spyOn(storage, 'setItem')
    const url = 'https://new.example.com/book?chapter=1'
    expect(replacePrivateLink(key, item, 'https://NEW.example.com/book?chapter=1')).toBeUndefined()
    expect(write).toHaveBeenCalledTimes(1)
    expect(JSON.parse(store.get(key)!)).toEqual({ ...latest, bookmarks: [second, { ...original, url }, invalid] })
    for (const [k, value] of before) if (k !== key) expect(store.get(k)).toBe(value)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0][0]).not.toHaveProperty('detail')
    unsubscribe()
    expect(render()).toContain('new.example.com')
    expect(render()).not.toContain(url)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('换址拒绝不安全、规范化后超长、未变化或与同版本重复的地址，不写入、不通知、不回显', () => {
    put(key, { bookmarks: [first, second] })
    const listener = vi.fn(), unsubscribe = subscribeLaunch(listener)
    const write = vi.spyOn(storage, 'setItem')
    for (const value of ['', 'javascript:alert(1)', 'http://example.com/x', 'intent://example.com/x', 'https://localhost/x',
      'https://127.0.0.1/x', 'https://example.com:8443/x', 'https://login:secret@example.com/x', 'https://example.com/login',
      'https://example.com/%72edirect', 'https://example.com/book?token=secret', 'https://example.com/book#secret',
      'https://example.com/\u202etest', `https://example.com/${'书'.repeat(180)}`]) {
      const issue = replacePrivateLink(key, first, value)
      expect(issue).toMatch(/HTTPS/)
      expect(issue).not.toMatch(/secret|example\.com/)
    }
    expect(replacePrivateLink(key, first, 'https://EXAMPLE.com:443/read/123')).toMatch(/原地址/)
    expect(replacePrivateLink(key, first, 'https://example.org/a/../456')).toMatch(/已有/)
    expect(write).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('换址不覆盖已删除、已改名、已换址、标题变化或不唯一的记录，存储异常保留原文', () => {
    const next = 'https://example.com/new'
    const listener = vi.fn(), unsubscribe = subscribeLaunch(listener)
    for (const bookmarks of [[], [{ ...first, name: '新名称' }], [{ ...first, url: second.url }],
      [{ ...first, title: '新版' }], [first, { ...first, url: second.url }]]) {
      put(key, { bookmarks })
      const before = store.get(key)
      expect(replacePrivateLink(key, first, next)).toMatch(/变更/)
      expect(store.get(key)).toBe(before)
    }
    store.clear()
    expect(replacePrivateLink(key, first, next)).toMatch(/变更/)
    expect(store.has(key)).toBe(false)
    expect(() => replacePrivateLink(platformKey, first, next)).toThrow()
    store.set(key, '{')
    expect(() => replacePrivateLink(key, first, next)).toThrow()
    expect(store.get(key)).toBe('{')
    put(key, { bookmarks: [first] })
    vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new Error('拒绝写入') })
    expect(() => replacePrivateLink(key, first, next)).toThrow()
    expect(loadWorkLinks(key).bookmarks).toEqual([first])
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
  })
  it('精确解绑目标项，清除对应首选/上次使用并保留同名跨作品、其他字段、平台设置和未识别数据', () => {
    const invalid = { name: '旧记录', url: 'http://example.com' }
    put(key, { favorite: 'local:本机收藏', last: 'local:本机收藏', bookmarks: [first, invalid, second], extra: 10 })
    put(otherKey, { bookmarks: [first] })
    put(platformKey, { hidden: ['腾讯视频'] })
    store.set('other', 'unchanged')
    const before = new Map(store)
    const item = listPrivateLinks().items.find(b => b.key === key && b.name === first.name)!
    expect(unlinkPrivateLink(item.key, item)).toBe(true)
    expect(JSON.parse(store.get(key)!)).toEqual({ bookmarks: [invalid, second], extra: 10 })
    for (const [k, value] of before) if (k !== key) expect(store.get(k)).toBe(value)
    expect(unlinkPrivateLink(key, item)).toBe(false)
    expect(() => unlinkPrivateLink('other', first)).toThrow()
    expect(() => unlinkPrivateLink(platformKey, first)).toThrow()
    expect(storage.getItem('other')).toBe('unchanged')
  })
  it('清理最后一个孤立书签只移除空键，保留无关首选、后加入的书签和同名新地址', () => {
    put(key, { bookmarks: [first], last: 'local:本机收藏' })
    const [old] = listPrivateLinks().items
    expect(unlinkPrivateLink(key, old)).toBe(true)
    expect(store.has(key)).toBe(false)
    expect(setLaunchChoice(key, 'favorite', 'local:本机收藏')).toBe(false)
    expect(store.has(key)).toBe(false)
    put(key, { bookmarks: [{ ...first, url: 'https://example.com/changed' }], favorite: '微信读书' })
    const before = store.get(key)
    expect(unlinkPrivateLink(key, old)).toBe(false)
    expect(store.get(key)).toBe(before)
    const [current] = listPrivateLinks().items
    addPrivateLink(key, second)
    expect(unlinkPrivateLink(key, current)).toBe(true)
    expect(loadWorkLinks(key)).toMatchObject({ favorite: '微信读书', bookmarks: [second] })
    expect(unlinkPrivateLink(key, second)).toBe(true)
    expect(JSON.parse(store.get(key)!)).toEqual({ favorite: '微信读书' })
  })
  it('拒绝损坏或重复的输入，部分损坏时仍可管理其他记录；不覆盖错误原件', () => {
    store.set(otherKey, '{')
    put(platformKey, null)
    expect(addPrivateLink(key, { ...first, url: 'javascript:alert(1)' })).toMatch(/HTTPS/)
    expect(addPrivateLink(key, { ...first, title: '书名' })).toBeUndefined()
    expect(addPrivateLink(key, first)).toMatch(/已存在/)
    expect(listPrivateLinks()).toMatchObject({ incomplete: true, items: [{ title: '书名' }] })
    expect(render()).toContain('列表可能不完整')
    expect(loadPlatforms().unavailable).toBe(true)
    expect(() => unlinkPrivateLink(otherKey, first)).toThrow()
    expect(() => changePlatform('优酷', 'pin')).toThrow()
    expect(store.get(otherKey)).toBe('{')
    expect(store.get(platformKey)).toBe('null')
  })
  it('读取异常不伪装为空，写入或删除失败不通知成功也不丢失原项', () => {
    const fail = () => { throw new Error('存储拒绝访问') }
    put(key, { bookmarks: [first] })
    const listener = vi.fn(), unsubscribe = subscribeLaunch(listener)
    vi.spyOn(storage, 'setItem').mockImplementation(fail)
    vi.spyOn(storage, 'removeItem').mockImplementation(fail)
    expect(() => unlinkPrivateLink(key, first)).toThrow()
    expect(() => changePlatform('腾讯视频', 'hide')).toThrow()
    expect(listPrivateLinks().items).toHaveLength(1)
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
    vi.spyOn(storage, 'key').mockImplementation(fail)
    expect(listPrivateLinks()).toEqual({ items: [], incomplete: true })
    expect(render()).not.toContain('此浏览器没有私人链接')
  })
  it('成功写入即通知同页，其他窗口的变更与清空也会刷新，卸载后取消监听', () => {
    const listener = vi.fn(() => listPrivateLinks().items.length)
    const unsubscribe = subscribeLaunch(listener)
    addPrivateLink(key, first)
    setLaunchChoice(key, 'favorite', 'local:本机收藏')
    changePlatform('微信读书', 'pin')
    unlinkPrivateLink(key, first)
    expect(listener.mock.results.map(r => r.value)).toEqual([1, 1, 1, 0])
    const emit = (k: string | null) => window.dispatchEvent(Object.assign(new Event('storage'), { key: k }))
    emit('unrelated'); emit(platformKey); emit(otherKey); emit(null)
    expect(listener).toHaveBeenCalledTimes(7)
    unsubscribe()
    emit(null); addPrivateLink(key, first)
    expect(listener).toHaveBeenCalledTimes(7)
  })
  it('常用平台显示与置顶分别生效，按域名处理直达别名，不干扰私人入口', () => {
    const direct = directPlatforms([{ level: 'work', label: '本季作品页', url: 'https://v.qq.com/x/cover/abc.html' }])
    const work = { bookmarks: [], favorite: '腾讯视频' }
    changePlatform('腾讯视频', 'hide')
    changePlatform('优酷', 'pin')
    const prefs = loadPlatforms()
    expect(ordered(direct, prefs, work)).toEqual([])
    expect(ordered(searchLinks('anime', '作品'), prefs, work).map(p => p.name)).toEqual(['优酷', '哔哩哔哩', '爱奇艺'])
    expect(ordered([{ name: 'local:腾讯视频' }], prefs, work)).toHaveLength(1)
    changePlatform('腾讯视频', 'show')
    expect(ordered(direct, loadPlatforms(), work)).toEqual(direct)
    expect(loadPlatforms().order[0]).toBe('优酷')
    expect(fetch).not.toHaveBeenCalled()
  })
})
