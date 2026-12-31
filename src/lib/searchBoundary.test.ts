import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { mediaQuery } from './mediaQuery'
import { localVersions, queryIssue, reviewDraft } from './discovery'
import { lookupPlan, lookupSource } from './discoverySearch'
import { draftRecord } from './mediaStore'
import { searchMedia } from './mediaSearch'
import { clearCatalog, importCatalog, localMatches } from './mediaCatalog'

afterEach(async () => { vi.unstubAllGlobals(); await clearCatalog() })

it.each(['作者:周临 夜河来信', '夜河来信 作者：周临', '夜河来信 作者 周临', '夜河来信 作者 ： 周临', '作者 周临 《夜河来信》'])('%s 仅提交标题且按合著者逐个核对', async text => {
  const lookup = vi.fn(async () => ({ state: 'empty' as const, items: [] }))
  await searchMedia('novel', text, ['bgm'], new AbortController().signal, vi.fn(), lookup)
  expect(lookup).toHaveBeenCalledExactlyOnceWith('novel', '夜河来信', 'bgm', expect.any(AbortSignal), false, false, true)
  const criteria = mediaQuery('novel', text)
  expect(criteria.matches({ author: '周临、方雨' })).toBe(true)
  expect(criteria.matches({ author: '周临川' })).toBe(false)
  expect(criteria.matches({ author: '秦岸' })).toBe(false)
  expect(reviewDraft('novel', text)).toMatchObject({ title: '夜河来信', author: '周临' })
})

it('前置、全角年份、书名号内文字与裸人名的边界', () => {
  for (const text of ['《夜河来信》 ２０２１ 作者:方雨', '作者:方雨 《夜河来信》 ２０２１']) {
    expect(mediaQuery('novel', text)).toMatchObject({ title: '夜河来信', year: '2021', author: '方雨' })
  }
  for (const title of ['我的作者：方雨', '作者 周临', '夏天 1999']) {
    expect(mediaQuery('novel', '《' + title + '》 2024')).toMatchObject({ title, year: '2024', author: '' })
  }
  for (const title of ['周临 夜河来信', '作者的夜晚', '1984']) expect(mediaQuery('novel', title)).toMatchObject({ title, author: '', year: '' })
})

it('仅作者可在本机收藏与新目录精确查找，不调用任何公开来源', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const book = { ...draftRecord('novel', '沿河采星记'), author: '方雨,周临' }
  const row = { kind: 'novel', title: book.title, originalTitle: '', year: '', author: book.author, region: '', sourceId: '1', aliases: [] }
  await importCatalog(new Blob(['番账离线目录 v1\n', JSON.stringify(row), '\n总计 1']))
  for (const text of ['作者：周临', '作者 周临']) {
    for (const kind of ['anime', 'movie', 'manga', 'novel'] as const) await lookupSource(lookupPlan(kind, ['bgm'])[0], text, new AbortController().signal)
    expect(request).not.toHaveBeenCalled()
    expect(localVersions(['novel'], text, [], [book, { ...book, author: '周临川' }])).toHaveLength(1)
    expect(await localMatches('novel', text)).toMatchObject([{ sourceId: '1' }])
  }
})

it('私人地址、路径、凭据及不支持的类别在请求层也无法提交', async () => {
  const lookup = vi.fn(async () => ({ state: 'empty' as const, items: [] }))
  for (const text of ['https://private.example', 'D:\\temp\\book', '\\\\host\\book', '/home/me/book', '~/secret', 'file:///abc', 'book?access_token=foo', '书 api_key=foo', '《C:\\private》', '127.0.0.1:5274/item', 'example.com/book']) {
    expect(queryIssue(text)).toBeTruthy()
    await searchMedia('novel', text, ['bgm'], new AbortController().signal, vi.fn(), lookup)
  }
  await searchMedia('series', '作者:周临 夜河来信', ['bgm'], new AbortController().signal, vi.fn(), lookup)
  expect(lookup).not.toHaveBeenCalled()
})

it('地址和敏感参数即使藏在标点和转义中也不会进入公开检索或历史', async () => {
  const { rememberQuery } = await import('./history')
  const storage = { getItem: () => null, setItem: vi.fn() }
  const lookup = vi.fn()
  for (const raw of ['书名（private.example/book）', '前言：D:/work/file', '题:user@example.org', '「//host/book」', '书名（token=abc）', 'https%3A%2F%2Fprivate.example', '题?redirect=auth%3Dabc', '书%40private.example', '链接：localhost:1234', '《书名》 2024 #session_id=foo']) {
    expect(queryIssue(raw), raw).toBeTruthy()
    expect(rememberQuery(raw, storage)).toEqual([])
    await searchMedia('novel', raw, ['bgm'], new AbortController().signal, vi.fn(), lookup)
  }
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(lookup).not.toHaveBeenCalled()
  for (const title of ['白昼/夜航', 'Re:从零开始', '作者的书', '1984', 'Dr.STONE', '命运/零']) expect(queryIssue(title), title).toBe('')
})

it('书名号残缺、作者边界含糊或重复作者不外发，可明确按字面检索', async () => {
  const lookup = vi.fn(async () => ({ state: 'empty' as const, items: [] }))
  const search = (raw: string) => searchMedia('novel', raw, ['bgm'], new AbortController().signal, vi.fn(), lookup)
  for (const raw of ['作者：', '夜河来信 作者：', '作者:周临 2021', '《夜河来信》作者:周临《另一部》', '作者:周临 《夜河来信》 作者:雨', '夜河来信 作者:周临 作者:雨', '《夜河来信》》', '《》', '作者:周临 远处 的信']) await search(raw)
  expect(lookup).not.toHaveBeenCalled()
  for (const raw of ['《作者:周临 远处 的信》', '《我的作者：方雨》', '《夏天 1999》 2024', '《1984》 作者：周临']) await search(raw)
  expect(lookup.mock.calls.map(args => (args as unknown[])[1])).toEqual(['作者:周临 远处 的信', '我的作者：方雨', '夏天 1999', '1984'])
})

it('前置作者和年份在镜像重试、整书补查、公开译名补查中仍只留本机', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, 'http://localhost')
    calls.push(url.searchParams.get('source') + ':' + url.searchParams.get('q'))
    return Response.json({ state: calls.length === 1 ? 'timeout' : 'empty', items: [] })
  })
  const task = { ...lookupPlan('manga', ['bgm'])[0], mirror: true }
  const signal = new AbortController().signal
  const term = '作者:周临 《晴空 第２卷》 ２０２１'
  const first = await lookupSource(task, term, signal)
  const retry = await lookupSource(first!, term, signal)
  await lookupSource(retry!, term, signal)
  await lookupSource(task, '作者:方雨 海贼王 2021', signal)
  expect(calls).toEqual(['bgmMirror:晴空 第２卷', 'bgmMirror:晴空 第２卷', 'bgmMirrorBook:晴空 第２卷', 'bgmMirror:海贼王', 'bgmMirror:航海王'])
})

it('裸域名即使大小写混写或藏在书名号里也不出站，合法英文点号题名仍能检索', () => {
  for (const text of ['EXAMPLE.COM', '《EXAMPLE.OrG》', '书名 PRIVATE.NET', '朋友发的（book.example.com）', '书名：example.APP']) expect(queryIssue(text), text).toBeTruthy()
  expect(queryIssue('Dr.STONE 2019')).toBe('')
})

it('失败源同编号回报作者变化时，不继续展示该源旧候选或同编号目录快照，保留其他编号', async () => {
  const { combinedResults, retryMediaSource } = await import('./mediaSearch')
  const old = { kind: 'novel', source: 'bgm', sourceType: 'subject', sourceId: '471', title: '夜河来信', year: '2021', author: '周临' } as const
  const other = { ...old, sourceId: '472' }
  const cached = { ...old, catalogRevision: 'old' }
  const term = '作者:周临 夜河来信 2021'
  const responses: import('./mediaSearch').SourceUpdate[] = []
  const request = vi.fn(async () => Response.json({ state: 'ok', items: [{ ...old, author: '秦岸' }] }))
  vi.stubGlobal('fetch', request)
  await retryMediaSource('novel', term, { source: 'bgm', state: 'timeout', items: [old, other], aliases: [], partial: true },
    new AbortController().signal, result => responses.push(result))
  expect(request).toHaveBeenCalledTimes(1)
  expect(responses[0].rejected?.join()).toContain('作者不同')
  expect(responses[0].items).toEqual([other])
  expect(combinedResults('novel', term, responses, [cached])).toEqual([other])
  expect(combinedResults('novel', term, [], [cached])).toEqual([cached])
})
