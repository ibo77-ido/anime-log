import 'fake-indexeddb/auto'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { db, activeSourceSeasons, createWork } from '@/db'
import { absorbSeason, collectSearchItem, collectSeriesItems, groupSameSeason } from '@/lib/series'
import { commitImport } from '@/lib/commitImport'
import { changeSourceLink, readLibrary, searchableNames } from '@/lib/libraryIdentity'
import { checkImportRow, matchImportDraft } from '@/lib/importMatch'
import { replaceImportDraft, loadImportDraft } from '@/lib/importDraft'
import { parseImportText } from '@/lib/importer'
import { setTotalEps } from '@/lib/progress'
import { netEpisodes } from '@/lib/stats'
import { buildSnapshot, mergeSnapshot, parseSnapshot } from '@/lib/backup'
import type { BiliItem } from '@/types'

function item(title: string, seasonId: number, totalEps: number, source: 'bili' | 'bgm' = 'bili'): BiliItem {
  return { title, seasonId, totalEps, source, type: 'tv', airedEps: totalEps, yearSeason: null,
    cover: null, indexShow: '', styles: '' }
}
const row = (item: BiliItem, watchedEps: number | null = null) => ({ item, watchedEps })
const tv = item('罪恶王冠', 1588, 22)
const ova = { ...item('罪恶王冠 失落的圣诞节 an episode of port town', 3781, 1), type: 'ova' as const, sourceTypeLabel: 'OVA' }
const episodes = (...titles: string[]) => titles.map((title, i) => ({ no: i + 1, title }))
const first = { ...item('雾山五行', 305515, 3, 'bgm'), catalogAliases: ['雾山五行 灼源神火篇'], episodes: episodes('焕离神火', '嗔兽孔雀', '幻指结界') }
const next = { ...item('雾山五行 犀川幻紫林', 312658, 4, 'bgm'), catalogAliases: ['雾山五行 第二篇章'],
  episodes: episodes('蛊毒惑乱', '崅炎羁绊', '穷源溯流', '紫林魄殇') }
const bundle = { ...item('雾山五行', 33323, 7), episodes: [...first.episodes,
  ...next.episodes.map(({no, title}) => ({no: no + 3, title: `犀川幻紫林篇0${no} ${title}`}))] }

beforeEach(async () => { await Promise.all(db.tables.map(table => table.clear())) })
afterEach(() => vi.unstubAllGlobals())

it('已收正片时单条收 OVA，跨源重交需核对，关联及解除均不动观看记录', async () => {
  await commitImport([row(tv, 5)])
  await collectSearchItem(ova)
  expect(await db.works.count()).toBe(1)
  const extra = (await db.seasons.toArray()).find(x => x.kind === 'extra')!
  expect(extra).toMatchObject({ sourceId: 3781, mediaType: 'ova', totalEps: 1 })
  const alternate = { ...ova, source: 'bgm' as const, seasonId: 45706 }
  expect((await commitImport([row(alternate)])).review).toHaveLength(1)
  await changeSourceLink(alternate, extra.id)
  expect((await activeSourceSeasons()).get('bgm:45706')?.id).toBe(extra.id)
  expect(await commitImport([row(alternate)])).toEqual({ works: 0, seasons: 0 })
  await changeSourceLink(alternate, extra.id, true)
  expect((await activeSourceSeasons()).has('bgm:45706')).toBe(false)
  expect(await db.seasons.count()).toBe(2)
  expect(await db.logs.count()).toBe(1)
})

it('中文和外文同一来源ID在一批内只写一次，两个窗口并发不会重复入库', async () => {
  const rows = [row(tv, 2), row({ ...tv, title: 'GUILTY CROWN' }, 4)]
  await Promise.all([commitImport(rows), commitImport(rows)])
  expect(await db.seasons.toArray()).toMatchObject([{ watchedEps: 4 }])
  expect(await db.logs.count()).toBe(1)
})

it('不同来源的明确续季归入已有作品，旧记录和进度保持不变', async () => {
  await createWork({ title: '银河邮局', source: 'bili', sourceId: 7, totalEps: 12 })
  expect(await commitImport([row(item('银河邮局 第二季', 559, 12, 'bgm'), 3)])).toEqual({ works: 0, seasons: 1 })
  expect(await db.works.count()).toBe(1)
  expect((await db.seasons.toArray()).find(x => x.sourceId === 559)).toMatchObject({ label: '第 2 季', watchedEps: 3 })
})

it('同名异年可独立收录，同名证据不足不静默写入', async () => {
  await commitImport([row({ ...first, yearSeason: '2020' })])
  expect(await collectSearchItem({ ...item('雾山五行', 204863, 1, 'bgm'), yearSeason: '2016' })).toBe(true)
  expect((await commitImport([row(item('雾山五行', 911, 3))])).review).toHaveLength(1)
  expect(await db.works.count()).toBe(2)
})

it('已有合集时分篇共享原记录，保存范围不复制日志，超出分篇集数要求核对', async () => {
  await commitImport([row(bundle, 7)])
  const { index, seasons } = await readLibrary()
  expect(index.match(first)).toMatchObject({ kind: 'covered', range: { start: 1, end: 3 } })
  expect(index.match(next)).toMatchObject({ kind: 'covered', range: { start: 4, end: 7 } })
  expect(await commitImport([row(first, 3), row(next, 4)])).toEqual({ works: 0, seasons: 0 })
  expect((await commitImport([row(first, 4)])).review?.[0].reason).toContain('超过分篇')
  await changeSourceLink(next, seasons[0].id)
  const snap = parseSnapshot(await buildSnapshot())
  expect(snap.seasons[0].sourceLinks).toEqual([{ key: 'bgm:312658', title: next.title, start: 4, end: 7 }])
  expect(searchableNames(snap.works[0], snap.seasons[0])).toContain(next.title)
  expect((await readLibrary()).index.match({ ...next, episodes: [] })).toMatchObject({ kind: 'linked', range: { start: 4, end: 7 } })
  expect(netEpisodes(snap.logs, 0, Date.now() + 500).total).toBe(7)
})

it.each([true, false])('并发解除与确认不同来源，双向只保留新键（解除较早：%s）', async removeFirst => {
  await commitImport([row(bundle, 5)])
  const [season] = await db.seasons.toArray()
  await changeSourceLink(first, season.id)
  const common = await buildSnapshot()
  const at = common.seasons[0].updatedAt
  const clock = vi.spyOn(Date, 'now')
  try {
    clock.mockReturnValue(at + (removeFirst ? 1 : 2))
    await changeSourceLink(first, season.id, true)
    const a = await buildSnapshot()

    await db.seasons.put(common.seasons[0])
    clock.mockReturnValue(at + (removeFirst ? 2 : 1))
    await changeSourceLink(next, season.id)
    const b = await buildSnapshot()

    const results = []
    for (const [local, incoming] of [[a, b], [b, a]]) {
      await db.seasons.put(local.seasons[0])
      await mergeSnapshot(incoming)
      const merged = await buildSnapshot()
      expect(merged.works).toEqual(common.works)
      expect(merged.logs).toEqual(common.logs)
      expect(merged.seasons).toHaveLength(1)
      expect(merged.seasons[0]).toMatchObject({ id: season.id, watchedEps: 5, progressAt: common.seasons[0].progressAt })
      results.push(merged.seasons[0].sourceLinks)
    }
    const expected = [{ key: 'bgm:312658', title: next.title, start: 4, end: 7 }]
    expect(results).toEqual([expected, expected])
  } finally {
    clock.mockRestore()
  }
})

it('旧快照的更新不算重新确认，明确重绑可压过解除并抗重放', async () => {
  await commitImport([row(bundle, 5)])
  const [season] = await db.seasons.toArray()
  await changeSourceLink(first, season.id)
  const common = await buildSnapshot()
  const { sourceLinkAt: _at, ...legacy } = common.seasons[0]
  await db.seasons.put(legacy)
  await changeSourceLink(first, season.id, true)
  const removed = await buildSnapshot()
  const old = { ...common, seasons: [{ ...legacy, updatedAt: removed.seasons[0].updatedAt + 10 }] }
  const unlinked = { ...removed, seasons: [{ ...removed.seasons[0], sourceLinks: undefined }] }
  for (const [local, incoming] of [[old, unlinked], [unlinked, old]]) {
    await db.seasons.put(local.seasons[0])
    await mergeSnapshot(incoming)
    expect((await db.seasons.get(season.id))?.sourceLinks).toEqual([])
  }

  await changeSourceLink(first, season.id)
  const rebound = await buildSnapshot()
  for (const [local, incoming] of [[unlinked, rebound], [rebound, unlinked]]) {
    await db.seasons.put(local.seasons[0])
    await mergeSnapshot(incoming)
    expect((await db.seasons.get(season.id))?.sourceLinks).toEqual(common.seasons[0].sourceLinks)
    expect((await mergeSnapshot(removed)).updatedSeasons).toBe(0)
  }
})

it('已有两个篇章时提交合集不允许从不同版本入口绕过', async () => {
  await commitImport([row(next, 2), row(first, 3)])
  expect(await db.works.count()).toBe(1)
  expect((await readLibrary()).index.match(bundle)?.kind).toBe('overlap')
  expect((await commitImport([{ ...row(bundle), separate: true }])).review).toHaveLength(1)
  expect(await db.seasons.count()).toBe(2)
})

it('详情缺失时不把可能的合集分篇当作新作，单条、整组和批量都保护', async () => {
  await commitImport([row(bundle, 5)])
  const missing = { ...next, episodes: [] }
  await expect(collectSearchItem(missing)).rejects.toThrow('资料不足')
  await expect(collectSeriesItems([missing])).rejects.toThrow('资料不足')
  expect((await commitImport([row(missing)])).review).toHaveLength(1)
  expect(await db.seasons.count()).toBe(1)
})

it('精确复导本地正片和 OVA 零网络请求，删除后恢复草稿重新判定', async () => {
  await commitImport([row(tv), row(ova)])
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const draft = { id: 'repeat', text: '', preferred: '', list: parseImportText(`${tv.title}\n${ova.title}`) }
  await replaceImportDraft(draft)
  const rows = await matchImportDraft({ draft, saved: [], signal: new AbortController().signal, inLibrary: () => false })
  expect(fetch).not.toHaveBeenCalled()
  expect(rows.map(r => r.status)).toEqual(['library', 'library'])
  expect((await loadImportDraft())?.rows).toHaveLength(2)
  await db.works.update((await db.works.toArray())[0].id, { deletedAt: Date.now() })
  expect(checkImportRow(rows[0], (await readLibrary()).index).status).toBe('review')
})

it('进度超过目标上限时不截断，也不伪造看完记录', async () => {
  expect((await commitImport([row(first, 5)])).review?.[0].reason).toContain('超过')
  expect(await db.works.count()).toBe(0)
  expect(await db.logs.count()).toBe(0)
})

it('腾讯专辑同 CID 的不同聚合编号在体检与检索中一致', async () => {
  const pageUrl = 'https://v.qq.com/x/cover/abcdefgh/episode.html'
  const {season} = await createWork({ title: '演示', source: 'iqiyi', sourceId: 111, pageUrl })
  expect(groupSameSeason([season, { ...season, id: 'other', sourceId: 222 }])).toHaveLength(1)
})

it.each([
  { ...next, totalEps: null, airedEps: null, episodes: [] },
  { ...next, title: '雾山五行·犀川幻紫林篇', episodes: [] },
  { ...next, title: '雾山五行犀川幻紫林篇', episodes: [] },
  { ...next, episodes: episodes('第1集', '第2集', '第3集', '第4集') },
])('缺少有效分集时拦截合集重复写入 $title / $totalEps', async part => {
  await commitImport([row(bundle, 2)])
  expect((await readLibrary()).index.match(part)?.kind).toBe('unverified')
  await expect(collectSearchItem(part, true)).rejects.toThrow('资料不足')
  expect(await db.seasons.count()).toBe(1)
})

it('独立篇名的系列信息在落库、重读和备份后仍能识别反向重叠', async () => {
  const part = { ...next, title: '犀川幻紫林', seriesTitle: '雾山五行' }
  await commitImport([row(part, 2)])
  const saved = parseSnapshot(await buildSnapshot())
  expect(saved.seasons[0].sourceSeriesTitle).toBe(bundle.title)
  expect((await readLibrary()).index.match(bundle)?.kind).toBe('overlap')
  expect((await commitImport([row(bundle)])).review).toHaveLength(1)
  expect(await db.works.count()).toBe(1)
  expect(await db.seasons.count()).toBe(1)
})

it('跨源挂载保留独立篇名', async () => {
  await commitImport([row({ ...first, source: 'bili', seasonId: 42 })])
  await commitImport([row({ ...next, title: '犀川幻紫林', seriesTitle: '雾山五行' })])
  expect(await db.works.count()).toBe(1)
  expect((await db.seasons.toArray()).find(s => s.sourceId === next.seasonId)?.label).toBe('犀川幻紫林')
})

it('记住分篇后原名复导零请求，缩短总集数不得破坏范围和记录', async () => {
  await commitImport([row(bundle, 6)])
  const id = (await db.seasons.toArray())[0].id
  await changeSourceLink(next, id)
  await expect(setTotalEps(id, 3)).rejects.toThrow('分篇范围')
  expect(await db.seasons.get(id)).toMatchObject({ totalEps: 7, watchedEps: 6, sourceLinks: [{ start: 4, end: 7 }] })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const draft = { id: 'linked', text: '', preferred: '', list: parseImportText(next.title) }
  await replaceImportDraft(draft)
  const rows = await matchImportDraft({ draft, saved: [], signal: new AbortController().signal, inLibrary: () => false })
  expect(fetch).not.toHaveBeenCalled()
  expect(rows[0]).toMatchObject({ status: 'library', reason: expect.stringContaining('4–7') })
})

it.each([true, false])('远端分篇仅按需补查详情，成功时确认覆盖，失败时保留核对（成功=%s）', async ok => {
  await commitImport([row(bundle, 6)])
  let details = 0
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url, 'http://localhost').pathname
    if (path === '/api/bgm/subject') {
      details++
      return { ok, json: async () => ({ ...next, ok }) }
    }
    const items = path === '/api/bgm/search' ? [{ ...next, episodes: undefined }] : []
    return { ok: true, json: async () => ({ ok: true, items }) }
  })
  const draft = { id: 'ranges', text: '', preferred: '', list: parseImportText(next.title) }
  await replaceImportDraft(draft)
  const rows = await matchImportDraft({ draft, saved: [], signal: new AbortController().signal, inLibrary: () => false })
  expect(details).toBe(1)
  expect(rows[0].status).toBe(ok ? 'library' : 'review')
  expect(rows[0].reason).toContain(ok ? '4–7' : '资料不足')
  expect((await loadImportDraft())?.rows[0].row.status).toBe(rows[0].status)
  expect(await db.seasons.count()).toBe(1)
})


it('同一批整组候选里合集和分篇互相重叠时不写入两份', async () => {
  await expect(collectSeriesItems([bundle, next])).rejects.toThrow('重叠')
  expect(await db.works.count()).toBe(0)
  expect(await db.seasons.count()).toBe(0)
})

it('设备同步留下同一来源的两份进度，不能随意选一份作准', async () => {
  await commitImport([row(tv, 3)])
  const original = (await db.seasons.toArray())[0]
  await db.seasons.add({ ...original, id: 'second-device', watchedEps: 4 })
  expect((await readLibrary()).index.match(tv)?.kind).toBe('ambiguous')
  expect((await commitImport([row(tv)])).review).toHaveLength(1)
  expect(await db.seasons.count()).toBe(2)
})

it('合并不能遗留指向自身的关联，也不能把已确认范围合进过短的条目', async () => {
  const { season } = await createWork({ title: '原版', totalEps: 3 })
  const target = { ...season, sourceLinks: [{ key: 'bgm:9', title: '同一条' }] }
  await db.seasons.put(target)
  const other = { ...season, id: 'other', source: 'bgm' as const, sourceId: 9 }
  await db.seasons.add(other)
  await absorbSeason(target, other, Date.now())
  const merged = (await db.seasons.get(target.id))!
  expect(merged.sourceLinks).toEqual([])
  const oversized = { ...other, totalEps: 7, sourceLinks: [{ key: 'bili:10', title: '分篇', start: 4, end: 7 }] }
  await db.seasons.add(oversized)
  await expect(absorbSeason(merged, oversized, Date.now())).rejects.toThrow('分篇范围')
  expect(await db.seasons.count()).toBe(2)
})

it('吸收重复季不复活已解除的键，也不迁移另一季的解除记录', async () => {
  const { season } = await createWork({ title: '原版', sourceId: 1, totalEps: 6 })
  const keep = { ...season, updatedAt: 20, sourceLinks: [], sourceLinkAt: { 'bgm:2': 20 } }
  const added = { key: 'bgm:3', title: '保留的关联' }
  const lose = { ...season, id: 'duplicate', updatedAt: 30,
    sourceLinks: [{ key: 'bgm:2', title: '陈旧关联' }, added],
    sourceLinkAt: { 'bgm:2': 10, 'bgm:3': 15, 'bgm:4': 30 } }
  await db.seasons.bulkPut([keep, lose])
  await absorbSeason(keep, lose, 40)
  expect(await db.seasons.get(keep.id)).toMatchObject({ sourceLinks: [added] })
  expect((await db.seasons.get(keep.id))?.sourceLinkAt).toEqual({ 'bgm:2': 20, 'bgm:3': 15 })
})

it.each(['', ' 第1集', ' EP02', ' 预告'])('篇名与编号后仍是占位符时，双向及同批都不能重复写入（%s）', async suffix => {
  const placeholder = { ...bundle, episodes: bundle.episodes.map(ep => ep.no <= 3 ? ep :
    { ...ep, title: ep.title.split(' ')[0] + suffix }) }
  for (const [a, b] of [[placeholder, next], [next, placeholder]]) {
    await commitImport([row(a, 2)])
    expect((await readLibrary()).index.match(b)?.kind).toBe('unverified')
    const result = await commitImport([row(b, 1)])
    expect(result.review?.[0].reason).toContain('资料不足')
    expect(await db.seasons.count()).toBe(1)
    expect(await db.logs.count()).toBe(1)
    await Promise.all(db.tables.map(table => table.clear()))
  }
  expect((await commitImport([row(placeholder), row(next)])).seasons).toBe(1)
})

it('单条已核实动画携带进度：拒绝越界、非整数及未核实资料，只在成功提交后回传新季', async () => {
  const candidate = { ...tv, airedEps: 5, detailsCheckedAt: 10 }
  const onCreated = vi.fn()
  await expect(collectSearchItem(tv, false, { watchedEps: 2, onCreated })).rejects.toThrow(/核对/)
  for (const watchedEps of [1.5, 6, -1, NaN]) {
    await expect(collectSearchItem(candidate, false, { watchedEps, onCreated })).rejects.toThrow()
  }
  expect(onCreated).not.toHaveBeenCalled()
  expect(await db.works.count()).toBe(0)
  expect(await collectSearchItem(candidate, false, { watchedEps: 5, onCreated })).toBe(true)
  const [season] = await db.seasons.toArray()
  expect(season).toMatchObject({ watchedEps: 5, status: 'watching' })
  expect(onCreated).toHaveBeenCalledWith(season.id)
  expect(await collectSearchItem(candidate, false, { watchedEps: 3, onCreated })).toBe(false)
  expect(onCreated).toHaveBeenCalledTimes(1)
  expect(await db.logs.toArray()).toMatchObject([{ seasonId: season.id, fromEp: 0, toEp: 5 }])
})
