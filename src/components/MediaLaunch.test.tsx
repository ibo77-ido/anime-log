import { useState, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MediaLaunch, { PlatformRows } from './MediaLaunch'
import MediaLaunchSettings from './MediaLaunchSettings'
import { launchKey, platformKey, type Destination, type LaunchKind, type PrivateLink, type WorkLinks } from '@/lib/mediaLaunch'

// Node 下只替换弹层挂载点和指定的交互状态，面板仍读取真实的平台与作品设置。
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useState: vi.fn(react.useState) }
})
vi.mock('react-dom', () => ({ createPortal: (children: ReactNode) => children }))

afterEach(() => {
  vi.mocked(useState).mockReset()
  vi.unstubAllGlobals()
})

function renderPanel({ links = [], work = {}, hidden = [], title = '山海', kind = 'anime' }: {
  links?: Destination[]; work?: Partial<WorkLinks>; hidden?: string[]; title?: string; kind?: LaunchKind
}) {
  const saved = new Map([
    [launchKey(kind, 's1'), JSON.stringify(work)],
    [platformKey, JSON.stringify({ hidden })],
  ])
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null })
  vi.stubGlobal('document', { body: {} })
  vi.mocked(useState).mockReturnValueOnce([true, vi.fn()])
  const html = renderToStaticMarkup(<MediaLaunch kind={kind} workKey="s1" title={title} links={links} />)
  expect(html).toContain('<dialog')
  return html
}

function hrefs(html: string) {
  return Array.from(html.matchAll(/<a\b[^>]*href="([^"]+)"/g), match => match[1])
}

const season: Destination = { level: 'work', label: '哔哩哔哩 · 本季', url: 'https://www.bilibili.com/bangumi/play/ss8' }
const info: Destination = { level: 'info', label: 'Bangumi · 作品资料', url: 'https://bgm.tv/subject/8' }

describe('MediaLaunch 管理', () => {
  const order = ['优酷', '腾讯视频', '爱奇艺', '腾讯动漫', 'Bangumi', 'Open Library', '哔哩哔哩']
  function platforms(query: string, hiddenOnly: boolean) {
    vi.mocked(useState).mockReturnValueOnce([query, vi.fn()]).mockReturnValueOnce([hiddenOnly, vi.fn()])
    return renderToStaticMarkup(<PlatformRows notify={vi.fn()} prefs={{ order, hidden: ['腾讯视频', '优酷'] }} />)
  }

  it('长列表按名称或字标查找，可与只看隐藏叠加；恢复入口不改复选框标签和平台顺序', () => {
    const all = platforms('', false)
    expect(all).toContain('aria-label="查找平台"')
    expect(all).toContain('只看隐藏 · 2')
    expect(all).toContain('腾讯视频</label>')
    expect(all.match(/type="checkbox"/g)).toHaveLength(order.length)
    const hidden = platforms('', true)
    expect(hidden.indexOf('优酷')).toBeLessThan(hidden.indexOf('腾讯视频'))
    expect(hidden.match(/class="ml-restore"/g)).toHaveLength(2)
    expect(hidden).not.toContain('腾讯动漫')
    const match = platforms(' 腾讯 ', true)
    expect(match).toContain('腾讯视频</label>')
    expect(match.match(/type="checkbox"/g)).toHaveLength(1)
    expect(platforms('BGM', false)).toContain('Bangumi</label>')
    expect(platforms('openlibrary', false)).toContain('Open Library</label>')
    expect(platforms('BGM', true)).toContain('没有匹配的平台')
  })

  it('本作短列表不加筛选栏，能恢复相关的隐藏平台，不引入其他平台', () => {
    const html = renderPanel({ hidden: ['腾讯视频', '微信读书'] })
    expect(html).not.toContain('查找平台')
    expect(html).not.toContain('微信读书')
    expect(html.match(/class="ml-restore"/g)).toHaveLength(1)
    expect(html).toContain('腾讯视频</label>')
    expect(html).not.toContain('v.qq.com')
  })

  it('只有主动查看才渲染原地址；更换从空白开始，外部换址后旧查看或编辑状态不转移', () => {
    const item: PrivateLink = { key: launchKey('anime', 's1'), id: 's1', kind: 'anime', name: '本机', url: 'https://example.org/private/123' }
    function selected(mode: 'view' | 'replace', items = [item]) {
      vi.mocked(useState).mockReturnValueOnce([{ prefs: { order, hidden: [] }, items, incomplete: false }, vi.fn()])
        .mockReturnValueOnce(['', vi.fn()]).mockReturnValueOnce(['', vi.fn()]).mockReturnValueOnce([{ item, mode }, vi.fn()])
      return renderToStaticMarkup(<MediaLaunchSettings />)
    }
    const view = selected('view', [item, { ...item }])
    expect(view).toContain('aria-label="私人链接地址"')
    expect(view.match(/aria-label="私人链接地址"/g)).toHaveLength(1)
    expect(view).toContain(`value="${item.url}"`)
    expect(view).toContain('收起地址')
    const edit = selected('replace')
    expect(edit).toMatch(/aria-label="新的私人链接地址"[^>]*value=""/)
    expect(edit).toContain('确认更换')
    expect(edit).not.toMatch(/private\/123|<a\b|\bhref=|\bsrc=/)
    for (const mode of ['view', 'replace'] as const) {
      const stale = selected(mode, [{ ...item, url: 'https://example.org/changed/456' }])
      expect(stale).toContain('查看地址')
      expect(stale).not.toMatch(/私人链接地址|private\/123|changed\/456/)
      expect(selected(mode, [{ ...item }, { ...item }])).not.toContain('私人链接地址')
    }
  })
})

describe('MediaLaunch 平台分组', () => {
  it('同一首选平台只标记唯一的本集，整季、资料和站内搜索不冒充这个落点', () => {
    const episode: Destination = { level: 'episode', label: '哔哩哔哩 · 第 7 集', url: 'https://www.bilibili.com/bangumi/play/ep804' }
    const data: Destination = { level: 'info', label: '哔哩哔哩 · 作品资料', url: 'https://www.bilibili.com/bangumi/media/md8' }
    const html = renderPanel({ links: [season, data, episode], work: { favorite: '哔哩哔哩' } })
    expect(html.match(/本作首选/g)).toHaveLength(1)
    expect(html.match(/data-favorite="true"/g)).toHaveLength(1)
    expect(html).toContain('data-level="episode" data-favorite="true"')
    for (const level of ['work', 'info', 'search']) expect(html).toContain(`data-level="${level}" data-favorite="false"`)
    expect(hrefs(html).slice(0, 3)).toEqual([episode.url, season.url, data.url])
    expect(html).toContain('搜索哔哩哔哩')
    expect(html).toContain('只复制片名')
  })

  it('同名私人首选不把星标借给书籍作品页或搜索，也不把地址带到站内搜索', () => {
    const page: Destination = { level: 'work', label: '起点中文网 · 自填作品页', url: 'https://www.qidian.com/book/123/' }
    const bookmark = { name: '起点中文网', url: 'https://example.org/private/888' }
    const html = renderPanel({ kind: 'novel', links: [page], work: { favorite: 'local:起点中文网', bookmarks: [bookmark] } })
    expect(html).toContain('只复制书名')
    expect(html).toContain('data-level="private" data-favorite="true"')
    expect(html.match(/本作首选/g)).toHaveLength(1)
    expect(html).not.toContain('private/888')
    expect(hrefs(html)).toContain(page.url)
    expect(hrefs(html)).toContain(`https://www.qidian.com/search?kw=${encodeURIComponent('山海')}`)
  })

  it('同名不同编号的作品页都保留并标明编号，不把第一条当作首选', () => {
    const other = { ...season, url: 'https://www.bilibili.com/bangumi/play/ss12/' }
    const html = renderPanel({ links: [season, other], work: { favorite: '哔哩哔哩' } })
    expect(hrefs(html).slice(0, 2)).toEqual([season.url, other.url])
    expect(html).toContain('有多个落点')
    expect(html).toContain('本季 · ss8')
    expect(html).toContain('本季 · ss12')
    expect(html).not.toContain('本作首选')
  })

  it.each([
    { favorite: '哔哩哔哩', hidden: ['哔哩哔哩'], reason: '恢复显示' },
    { favorite: '优酷', hidden: [], reason: '暂无直达页，可去站内搜索' },
    { favorite: 'Bangumi', hidden: [], reason: '只有资料页' },
    { favorite: '芒果TV', hidden: [], reason: '本版暂无首选平台的入口' },
    { favorite: 'local:哔哩哔哩', hidden: [], reason: '首选私人链接已不可用' },
  ])('首选 $favorite 无法续看时明确提示，不替换成上次平台或同名入口', ({ favorite, hidden, reason }) => {
    const html = renderPanel({ links: [info, season], hidden, work: { favorite, last: '腾讯视频' } })
    expect(html).toContain(reason)
    expect(html).not.toContain('本作首选')
    expect(html).not.toContain('data-favorite="true"')
    expect(html).toContain('搜索腾讯视频')
    if (hidden.length) expect(html).not.toContain('bilibili.com')
  })

  it('首选只提升同级入口，分集仍排在作品页前，资料、同名私链和搜索各自独立', () => {
    const episode: Destination = { level: 'episode', label: '本集', url: 'https://www.bilibili.com/bangumi/play/ep9' }
    const other: Destination = { level: 'work', label: '本季作品页', url: 'https://v.qq.com/x/cover/abcdefghijklmno.html' }
    const bookmark = { name: '腾讯视频', url: 'https://private.example.org/book/12' }
    const html = renderPanel({
      links: [info, season, other, episode],
      work: { favorite: '腾讯视频', last: 'local:腾讯视频', bookmarks: [bookmark] },
    })
    const groups: string[] = html.match(/<section\b[^>]*>[\s\S]*?<\/section>/g) ?? []
    expect(groups).toHaveLength(4)
    const [direct, references, personal, search] = groups
    expect(direct).toContain('可直达')
    expect(hrefs(direct)).toEqual([episode.url, other.url, season.url])
    expect(direct).toContain('aria-label="取消首选 本季作品页"')
    expect(direct).toContain('aria-pressed="true"')
    expect(references).toContain('仅供查阅')
    expect(hrefs(references)).toEqual([info.url])
    expect(personal).toContain('仅本机')
    expect(personal).toContain('class="ml-private"')
    expect(personal).toContain('private.example.org')
    expect(personal).toContain('上次使用')
    expect(personal).toContain('aria-label="设为首选 腾讯视频"')
    expect(personal).not.toContain('本作首选')
    expect(hrefs(personal)).toEqual([])
    expect(html).not.toContain(bookmark.url)
    expect(search).toContain('不代表已收录')
    expect(hrefs(search)[0]).toContain('https://v.qq.com/x/search/')
    expect(search).toContain('aria-label="取消首选 搜索腾讯视频"')
  })

  it('唯一可直达的平台被隐藏后不留空组，不把资料或搜索首选提升为直达', () => {
    const html = renderPanel({ links: [season, info], hidden: ['哔哩哔哩'], work: { favorite: '优酷' } })
    expect(html).not.toContain('可直达')
    expect(html).not.toContain('我的链接')
    expect(html).not.toContain('bilibili.com')
    expect(hrefs(html)[0]).toBe(info.url)
    expect(html).toContain('aria-label="取消首选 搜索优酷"')
    expect(html).toContain('去平台搜索 · 不代表已收录')
  })

  it.each([
    { title: '山海', hidden: ['哔哩哔哩', '腾讯视频', '爱奇艺', '优酷'], reason: '搜索平台已隐藏' },
    { title: 'https://example.org/book', hidden: [], reason: '当前标题无法用于站内搜索' },
  ])('无外部入口时区分「$reason」，仍可复制标题和添加私链', ({ title, hidden, reason }) => {
    const html = renderPanel({ title, hidden })
    expect(hrefs(html)).toEqual([])
    expect(html).toContain(reason)
    expect(html).toContain('aria-label="复制标题"')
    expect(html).toContain('添加本作私人链接')
    expect(html).toContain('常用平台 · 排序和隐藏')
  })
})
