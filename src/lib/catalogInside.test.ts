import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeCatalog, canSearchInside, clearCatalog, importCatalog, localMatches, searchInsideTitles } from './mediaCatalog'

const sample = { sourceId: '8900', title: '越过铃兰谷的风', aliases: ['风从蓝山湖畔来'], originalTitle: 'Night Birds Atlas',
  kind: 'novel', year: '2021', author: '邱原、周临', region: '', edition: '初版' }
const data = (rows: unknown[], count = rows.length) => new Blob(['番账离线目录 v1\n', ...rows.map(row => JSON.stringify(row) + '\n'), '总计 ' + count])
const plants = Array.from({ length: 1000 }, (_, i) => ({ ...sample, sourceId: String(i + 1), title: '合成条目' + i, aliases: [], originalTitle: '' }))
beforeEach(async () => {
  await clearCatalog()
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('本机查找禁止访问网络') }))
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

it('只接收三个及以上字母的有效标题，不宽松折叠点号、斜杠或作者', () => {
  for (const query of ['铃兰', '铃.兰谷', '铃/兰谷', '作者 周临', '铃兰2', '第2卷', '作者：周临 题 名']) expect(canSearchInside('novel', query)).toBe(false)
  expect(canSearchInside('novel', '铃兰谷 2021 作者：周临')).toBe(true)
  expect(canSearchInside('movie', '铃兰谷 作者：周临')).toBe(false)
})

it('默认无结果后显式分批查中文、原名及别名，只交回同类同版前十，错误导入不换目录', async () => {
  await importCatalog(data([...plants, sample, { ...sample, kind: 'manga', sourceId: '8901' }]))
  const { revision } = (await activeCatalog())!
  await expect(importCatalog(data([sample], 2))).rejects.toThrow()
  const counts: number[] = []
  const run = (query: string) => searchInsideTitles('novel', query, revision, new AbortController().signal, n => counts.push(n))
  expect(await localMatches('novel', '铃兰谷')).toEqual([])
  expect(await run('铃兰谷 2021 作者:周临')).toMatchObject([{ sourceId: '8900', catalogRevision: revision, edition: '初版' }])
  expect(counts.length).toBeGreaterThan(1)
  expect(counts.at(-1)).toBe(1001)
  for (const query of ['蓝山湖', 'BIRDS']) expect((await run(query)).map(hit => hit.sourceId)).toEqual(['8900'])
  for (const query of ['铃兰谷 2022', '铃兰谷 作者:周临川', '天台晴雨']) expect(await run(query)).toEqual([])
  expect(await run('成条目')).toHaveLength(10)
})

it('取消、清库、同编号换目录中止旧任务，无部分结果', async () => {
  await importCatalog(data([...plants, sample]))
  const { revision } = (await activeCatalog())!
  const controller = new AbortController()
  const interrupt = vi.fn(() => controller.abort())
  await expect(searchInsideTitles('novel', '铃兰谷', revision, controller.signal, interrupt)).rejects.toMatchObject({ name: 'AbortError' })
  expect(interrupt).toHaveBeenCalledOnce()
  let changing: Promise<unknown> | undefined
  const task = searchInsideTitles('novel', '铃兰谷', revision, new AbortController().signal, () => { changing ??= clearCatalog() })
  await expect(task).rejects.toThrow(/目录已变化/)
  await changing
  await importCatalog(data([{ ...sample, title: '另一部' }]))
  await expect(searchInsideTitles('novel', '铃兰谷', revision, new AbortController().signal)).rejects.toThrow(/目录已变化/)
})
