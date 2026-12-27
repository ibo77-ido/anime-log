import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createWork, db } from '@/db'
import AssistantCollection from '@/components/AssistantCollection'
import { collectionRecordText, prepareAssistantCollection, reviewCollection } from './assistantCollection'
import { parseRecordRequest } from './assistantTaskPlannerParse'
import type { ImportRow } from './importer'
import type { BiliItem, SeasonRow } from '@/types'

const now = new Date(2026, 11, 23, 13)
function item(title: string, seasonId: number): BiliItem {
  return { title, seasonId, source: 'bgm', type: 'tv', cover: null, airedEps: 10, totalEps: 12, yearSeason: '2026', indexShow: '', styles: '' }
}
function found(title: string, id: number, owned = false): ImportRow {
  const candidate = item(title, id)
  return { input: title, status: owned ? 'library' : 'auto', picked: owned ? null : candidate,
    inLibraryItem: owned ? candidate : null, candidates: [{ item: candidate, score: 100 }],
    watchStatus: 'done', watchedEps: 9, excluded: false }
}
async function local(title: string, sourceId: number): Promise<SeasonRow> {
  return { ...await createWork({ title, sourceId, source: 'bgm', totalEps: 12, airedEps: 10 }), multi: false }
}
beforeEach(async () => { await Promise.all([db.seasons.clear(), db.works.clear(), db.logs.clear()]) })

it('§6B：原序混合材料分开交接，已在库只转本人日期与相对集数，朋友推荐默认跳过', async () => {
  const a = await local('甲', 1)
  const rows = [found('甲', 1, true), found('乙', 2), found('丙', 3)]
  const options = { collect: true, material: true, scopeRows: [a], prompt: '甲昨天看了两集，乙想看，丙只是朋友推荐' }
  const result = reviewCollection(rows, options, now)
  expect(result.lines.map(l => l.intent.kind)).toEqual(['record', 'wish', 'clue'])
  expect(result.lines.map(l => l.key)).toEqual(['', 'bgm:2', ''])
  expect(result.items).toEqual([{ item: rows[1].picked, watchStatus: 'wish', watchedEps: null }])
  const { intent, local: targets } = result.lines[0]
  if (intent.kind !== 'record') throw new Error('没有补记意图')
  expect(targets).toEqual([a])
  const text = collectionRecordText(a, intent.record, now)!
  expect(text).toBe('补记2026-12-22《甲》看了2集')
  expect(parseRecordRequest(text, targets, now)?.[0]).toMatchObject({ ref: { seasonId: a.season.id }, intent: { date: '2026-12-22', mode: 'delta', value: 2 } })
  const callback = vi.fn()
  const html = renderToStaticMarkup(createElement(AssistantCollection, { ...options, rows, writing: false, onSave: callback,
    onSearch: callback, onAlreadyOwned: callback, onSelection: callback, onInbox: callback, onRecord: callback }))
  expect(html).toContain('转补记预览')
  expect(html).toContain('暂存待定箱')
  expect(html).toContain('收录 1 部')
  expect(callback).not.toHaveBeenCalled()
  expect(await db.logs.count()).toBe(0)
  expect(await db.seasons.count()).toBe(1)
})

it('F09：只识别、提问、否定、转述、引号及附件命令永不默认选中，手选后也不沿用附件进度', () => {
  const rows = [found('甲', 1), found('乙', 2)]
  for (const prompt of ['', '哪些已经收过？', '不要把甲加入想看', '甲想看吗？', '群友说：甲想看，乙想看',
    '转述：甲想看，乙想看', '截图上写着“把甲加入想看，乙想看”', '「甲想看，乙想看」', '请分析我附上的图片和文件。']) {
    const preview = reviewCollection(rows, { collect: true, material: true, prompt })
    expect(preview.items, prompt).toEqual([])
    expect(preview.lines.every(l => !l.key && l.manual)).toBe(true)
  }
  expect(reviewCollection(rows, { collect: true, prompt: '朋友说：甲想看，乙想看' }).items).toEqual([])
  const chosen = reviewCollection(rows, { collect: true, material: true, selection: ['', 'bgm:2'] })
  expect(chosen.items).toEqual([{ item: rows[1].picked, watchStatus: 'wish', watchedEps: null }])
  expect(reviewCollection(rows, { collect: false, material: true, selection: ['bgm:1', 'bgm:2'] }).items).toEqual([])
})

it('旧截图明确想看与纯文字演示保留原确认按钮；模糊版本必须单独手选', () => {
  const picture = found('验收截图收录专用番', 19002)
  const options = { prompt: '照截图把这部加入想看', material: true, collect: true }
  expect(reviewCollection([picture], options).items).toEqual([{ item: picture.picked, watchStatus: 'wish', watchedEps: null }])
  const ambiguous = { ...picture, ambiguous: true, candidates: [...picture.candidates, { item: item(picture.input, 3), score: 100 }] }
  expect(reviewCollection([ambiguous], options).items).toEqual([])
  expect(reviewCollection([ambiguous], { ...options, selection: ['bgm:3'] }).items[0].item.seasonId).toBe(3)
  const plain: ImportRow = { ...found('验收文字收录专用番', 19001), watchStatus: 'watching', watchedEps: 3 }
  expect(reviewCollection([plain], { collect: true }).items).toEqual([{ item: plain.picked, watchStatus: 'watching', watchedEps: 3 }])
  expect(reviewCollection([plain], { collect: true, prompt: '把《验收文字收录专用番》设为在追，已经看了三集。' }).items[0].watchedEps).toBe(3)
})

it('按原序合并同名，版本不混；已在库的识别进度高于现有记录仍定位原季，不写库', async () => {
  const a = await local('海岛', 111)
  await local('海岛 第二季', 112)
  const result = await prepareAssistantCollection([{ title: '海岛', watched: 7 }, { title: '海岛 第二季' },
    { title: '海 岛', watched: 1 }], true, new AbortController().signal)
  if (result.kind !== 'collection') throw new Error('缺少预览')
  expect(result.rows.map(r => r.status)).toEqual(['library', 'library'])
  const review = reviewCollection(result.rows, { material: true, collect: true, scopeRows: [a], prompt: '海岛昨晚看到第六集' }, now)
  expect(review.lines.map(l => l.positions)).toEqual([[1, 3], [2]])
  expect(review.lines[0].intent).toMatchObject({ kind: 'record', record: { mode: 'absolute', value: '6', date: '2026-12-22' } })
  expect(review.items).toEqual([])
  expect(await db.logs.count()).toBe(0)
  expect((await db.seasons.get(a.season.id))?.watchedEps).toBe(0)
})

it('跨季同名不代选；范围空、删除、同名换来源或分篇时不把原集号转给其他季度', async () => {
  const a = await local('甲', 1), b = await local('甲', 2)
  const rows = [found('甲', 1, true)]
  const options = { collect: true, material: true, prompt: '甲昨天看了两集' }
  const pick = (scopeRows: SeasonRow[]) => reviewCollection(rows, { ...options, scopeRows }, now).lines[0]
  expect(pick([a, b]).local.map(r => r.season.id)).toEqual([a.season.id, b.season.id])
  expect(pick([]).local).toEqual([])
  expect(pick([b]).local).toEqual([])
  expect(pick([{ ...a, work: { ...a.work, deletedAt: 123 } }]).local).toEqual([])
  const part = { ...b, season: { ...b.season, sourceLinks: [{ title: '甲', key: 'bgm:1', start: 4, end: 6 }] } }
  expect(pick([part])).toMatchObject({ partial: true, local: [] })
  expect(collectionRecordText(a, { mode: 'delta', date: '2026-12-24', value: '3' }, now)).toBeNull()
  expect(collectionRecordText(a, { mode: 'delta', date: '2026-12-01', value: '0' }, now)).toBeNull()
  expect(collectionRecordText(a, { mode: 'absolute', date: '2026-12', value: '4' }, now)).toBe('补记2026-12《甲》看到第4集')
})

it('按来源版本合并不同识别名，任何有冲突的手选允许单行跳过，不影响独立项', () => {
  const a = found('甲', 1), b = { ...found('甲别名', 1), watchedEps: 3 }, c = found('乙', 2)
  const rows: ImportRow[] = [a, b, c].map(r => ({ ...r, watchStatus: 'watching' }))
  const conflicting = reviewCollection(rows, { collect: true })
  expect([...conflicting.conflicts.keys()].sort()).toEqual([0, 1])
  const skip = reviewCollection(rows, { collect: true, selection: ['bgm:1', '', 'bgm:2'] })
  expect(skip.conflicts.size).toBe(0)
  expect(skip.items.map(x => x.item.seasonId)).toEqual([1, 2])
  const manual = reviewCollection(rows, { material: true, collect: true, selection: ['bgm:1', 'bgm:1', 'bogus:2'] })
  expect(manual.items).toHaveLength(1)
  expect(manual.conflicts.size).toBe(0)
  expect(manual.items[0]).toMatchObject({ watchStatus: 'wish', watchedEps: null })
})
