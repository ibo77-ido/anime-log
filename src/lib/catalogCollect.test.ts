import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { db } from '@/db'
import { clearCatalog, importCatalog, localMatches } from './mediaCatalog'
import { confirmCatalogNovel, reviewDraft, saveReview } from './discovery'
import { quickIssue, verifyCatalogSelection } from './mediaIdentity'
import { draftRecord, saveRecord } from './mediaStore'

const title = '星塔来信'
const book = { kind: 'novel', sourceId: '7101', title, originalTitle: 'Letters', aliases: ['星塔别名'],
  author: '何青、周临', year: '2021', region: '', edition: '初译本' }
const sample = (rows = [book]) => new Blob(['番账离线目录 v1\n', ...rows.map(row => JSON.stringify(row) + '\n'), '总计 ' + rows.length])
const term = title + ' 2021 作者:周临'
const choose = async () => (await localMatches('novel', term))[0]
const options = () => ({ term, signal: new AbortController().signal, online: () => true })

beforeEach(async () => {
  await Promise.all([clearCatalog(), db.mediaShelf.clear(), db.recordEvents.clear()])
  await importCatalog(sample())
})

it('仅主标题精确、有作者年份和版次的小说条目可确认，别名及不明证据退回普通核对', async () => {
  const hit = await choose()
  expect(quickIssue(hit, term, [])).toBe('')
  for (const raw of ['星塔', '星塔别名', '星塔来信 作者:何青山', '星塔来信 2022', '星塔来信 新译本']) expect(quickIssue(hit, raw, [])).toBeTruthy()
  for (const patch of [{ reviewKind: true }, { author: '' }, { year: undefined }, { edition: '' }, { sourceId: '' }, { catalogRevision: undefined }]) {
    expect(quickIssue({ ...hit, ...patch }, term, [])).toBeTruthy()
  }
  expect(quickIssue({ ...hit, title: '星塔来信 典藏版', edition: undefined }, '星塔来信 典藏版', [])).toBe('')
  expect(quickIssue(hit, term, [draftRecord('novel', title)])).toMatch(/同名/)
})

it('两个确认并发只写一条本机小说，无足迹，另一标签先收藏也不改进度', async () => {
  const hit = await choose()
  const results = await Promise.allSettled([confirmCatalogNovel(hit, options()), confirmCatalogNovel(hit, options())])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(await db.mediaShelf.toArray()).toMatchObject([{ title, sourceRef: 'bgm:subject:7101', edition: '初译本', position: { number: 0 } }])
  expect(await db.recordEvents.count()).toBe(0)
  await db.mediaShelf.clear()
  const other = await saveRecord({ ...draftRecord('novel', title), edition: '旧译本' })
  await expect(confirmCatalogNovel(hit, options())).rejects.toThrow(/同名/)
  expect(await db.mediaShelf.toArray()).toEqual([other])
})

it('同名另一版即使被年份过滤也不给快捷确认，普通核对仍可保存', async () => {
  await importCatalog(sample([book, { ...book, sourceId: '7102', year: '2020', edition: '旧译本' }]))
  const hit = await choose()
  expect(await localMatches('novel', term)).toHaveLength(1)
  await expect(verifyCatalogSelection(hit, true)).rejects.toThrow(/多版/)
  await expect(confirmCatalogNovel(hit, options())).rejects.toThrow(/多版/)
  expect(await db.mediaShelf.count()).toBe(0)
  await saveReview(reviewDraft('novel', term, hit))
  expect(await db.mediaShelf.count()).toBe(1)
})

it('离线、切词、同编号异内容、批次变化均不提交', async () => {
  const hit = await choose()
  await expect(confirmCatalogNovel(hit, { ...options(), online: () => false })).rejects.toThrow(/离线/)
  await expect(confirmCatalogNovel(hit, { ...options(), signal: AbortSignal.abort() })).rejects.toThrow()
  await expect(confirmCatalogNovel({ ...hit, edition: '不同版' }, options())).rejects.toThrow(/重新核对/)
  await importCatalog(sample([{ ...book, title: '另一部' }]))
  await expect(confirmCatalogNovel(hit, options())).rejects.toThrow(/重新核对/)
  expect(await db.mediaShelf.count()).toBe(0)
  expect(await db.recordEvents.count()).toBe(0)
})

it('含糊、占位和自相矛盾的身份字段不能快捷确认', async () => {
  const hit = await choose()
  for (const patch of [{ author: '未知' }, { author: '待核对' }, { author: '—' }, { edition: '默认版' }, { edition: '未注明' }, { edition: '待核对' },
    { title: '星塔来信 典藏版', edition: '普通版' }, { title: '星塔来信 旧译本', edition: '新译本' }, { originalTitle: 'Letters Season 2', title: '星塔来信 第三季' }]) {
    expect(quickIssue({ ...hit, ...patch }, patch.title || title, []), JSON.stringify(patch)).toBeTruthy()
  }
})
