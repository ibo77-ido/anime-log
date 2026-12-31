import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { db } from '@/db'
import { parseBangumiMedia, rankMedia, type MediaHit } from '../../shared/media-discovery.mjs'
import { changeRecord, draftRecord, saveRecord } from './mediaStore'
import { hitVersions, reviewDraft, saveReview } from './discovery'
import { clearCatalog, importCatalog, localMatches } from './mediaCatalog'

beforeEach(async () => {
  await Promise.all([db.mediaShelf.clear(), db.recordEvents.clear(), clearCatalog()])
})

const entry: MediaHit = { kind: 'novel', source: 'bgm', sourceType: 'subject', sourceId: '403',
  title: '深蓝 典藏版', aliases: ['深蓝', '深蓝 普通版', 'Deep Blue'], originalTitle: '', year: '2024', author: '何真', region: '' }
const file = (item: MediaHit) => new Blob(['番账离线目录 v1\n', JSON.stringify(item), '\n总计 1'])
it('目录与固定响应均以主标题版次为准，保留正确中文名与译名', async () => {
  await importCatalog(file(entry))
  for (const [term, ids] of [['深蓝 普通版', []], ['深蓝 典藏版', ['403']], ['Deep Blue', ['403']]] as const) {
    const response = { data: [{ id: 403, type: 1, name: entry.title, platform: '小说', infobox: [{ key: '别名', value: entry.aliases!.map(v => ({ v })) }] }] }
    expect((await localMatches('novel', term)).map(h => h.sourceId)).toEqual(ids)
    expect(parseBangumiMedia(response, 'novel', term).map(h => h.sourceId)).toEqual(ids)
  }
})

it.each([
  ['旅途 番外', '旅途 正篇'], ['旅途 重制版', '旅途 原版'], ['旅途 上篇', '旅途 下篇'],
  ['旅途 第2季 下篇', '旅途 第3季 下篇'], ['旅途 第二季 番外', '旅途 第二季'],
  ['旅途 第2卷', '旅途 第3卷'], ['旅途 旧译本', '旅途 新译本'], ['旅途 导演剪辑版', '旅途 院线版'],
])('冲突别名不得覆盖主标题 %s → %s', (title, query) => {
  const hit = { ...entry, title, aliases: [query] }
  expect(rankMedia([hit], hit.kind, query)).toEqual([])
  expect(rankMedia([hit], hit.kind, title)).toEqual([hit])
})

it('同编号的题名变动和缺失字段均不能标为已确认同版', () => {
  const row = { ...draftRecord('novel', entry.title), author: '何真', year: '2024', sourceRef: 'bgm:subject:403' }
  expect(hitVersions(entry, [row]).exact).toBe(true)
  for (const patch of [{ title: '深蓝 普通版' }, { title: '无关' }, { author: '' }, { year: '' }]) {
    expect(hitVersions({ ...entry, ...patch }, [row]).exact).toBe(false)
  }
})

it('目录替换或失效后同编号也不能提交旧版，保留草稿可手录', async () => {
  await importCatalog(file(entry))
  const [old] = await localMatches('novel', entry.title)
  const draft = { ...reviewDraft('novel', entry.title, old), progress: 6 }
  await importCatalog(file({ ...entry, title: '深蓝 普通版' }))
  await expect(saveReview(draft)).rejects.toThrow(/重新核对/)
  await clearCatalog()
  await expect(saveReview(draft)).rejects.toThrow(/重新核对/)
  expect(await db.recordEvents.count()).toBe(0)
  expect(await db.mediaShelf.count()).toBe(0)
  await saveReview({ ...draft, hit: undefined })
  expect(await db.mediaShelf.toArray()).toMatchObject([{ title: entry.title, sourceRef: '', position: { number: 6 } }])
})

it('无来源同版在底层并发保存、编辑和恢复时也要查重，不生成孤立足迹', async () => {
  const book = (edition: string) => {
    const row = { ...draftRecord('manga', '云塔'), edition }
    row.position.number = 5
    return row
  }
  const results = await Promise.allSettled([saveRecord(book('初版')), saveRecord(book('初 版'))])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  const [row] = await db.mediaShelf.toArray()
  expect(await db.recordEvents.toArray()).toMatchObject([{ recordId: row.id, after: { number: 5 } }])
  const alt = await saveRecord(book('新版'))
  await expect(changeRecord(alt, { ...alt, action: 'metadata', edition: '初版' })).rejects.toThrow(/版本/)
  const trash = await changeRecord(row, { action: 'remove' })
  await saveRecord(book('初版'))
  await expect(changeRecord(trash, { action: 'restore' })).rejects.toThrow(/版本/)
  expect((await db.mediaShelf.get(alt.id))?.edition).toBe('新版')
})

it('显示冲突原因与证据，目录与固定搜索响应均不把冲突行列为候选', async () => {
  const { searchMedia } = await import('./mediaSearch')
  await importCatalog(file(entry))
  for (const [term, reason] of [['深蓝 普通版', '版次'], ['深蓝 2022', '年份'], ['深蓝 作者：换名', '作者']]) {
    const rejected = new Set<string>()
    expect(await localMatches('novel', term, rejected)).toEqual([])
    expect([...rejected].join()).toContain(reason)
    expect([...rejected].join()).toContain(entry.title)
    const updates: import('./mediaSearch').SourceUpdate[] = []
    await searchMedia('novel', term, ['bgm'], new AbortController().signal, u => updates.push(u),
      async () => ({ state: 'ok', items: [entry] }))
    expect(updates[0].items).toEqual([])
    expect(updates[0].rejected?.join()).toContain(reason)
  }
})

it('旧备份合并两次仍按本地主键保留同源不同译本、进度和事件', async () => {
  const { buildSnapshot, mergeSnapshot, parseSnapshot } = await import('./backup')
  const book = (edition: string, n: number) => {
    const row = { ...draftRecord('novel', '海潮来信'), sourceRef: 'bgm:subject:401', author: '周临', edition }
    row.position.number = n
    return saveRecord(row)
  }
  const old = await book('旧译本', 5)
  const second = await book('新译本', 2)
  const past = await buildSnapshot()
  const legacy = parseSnapshot(JSON.stringify({ ...past, journal: undefined, version: 1 }))
  await changeRecord(old, { action: 'progress', position: { ...old.position, number: 6 } })
  const current = await buildSnapshot()
  await mergeSnapshot(legacy)
  await mergeSnapshot(legacy)
  const merged = await buildSnapshot()
  expect(merged.mediaShelf).toEqual(current.mediaShelf)
  expect(merged.journal).toEqual(current.journal)
  expect(merged.mediaShelf?.find(row => row.id === second.id)?.position.number).toBe(2)
  expect(merged.mediaShelf?.find(row => row.id === old.id)?.position.number).toBe(6)
  expect(await db.recordEvents.count()).toBe(3)
})

it('分开存放的主标题与译本也能精确查回，不将同题名的另一版本作为命中', async () => {
  const { localVersions } = await import('./discovery')
  const a = { ...draftRecord('novel', '晴空'), author: '周临', edition: '旧译本' }
  const b = { ...draftRecord('novel', '晴空'), author: '周临', edition: '新译本' }
  expect(localVersions(['novel'], '晴空 旧译本 作者：周临', [], [a, b]).map(v => v.id)).toEqual(['record:' + a.id])
  expect(localVersions(['novel'], '晴空 作者：周临', [], [a, b])).toHaveLength(2)
})
