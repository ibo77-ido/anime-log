import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db'
import { commitImport, type ImportPayload } from '@/lib/commitImport'
import { clearImportDraft, loadImportDraft, replaceImportDraft, saveImportDraft } from '@/lib/importDraft'
import { classify, parseImportText } from '@/lib/importer'
import type { BiliItem } from '@/types'

/**
 * 导入面板的番外回归。
 *
 * 用户报的是「番外没有自动合并进同一系列，比如沧元图」。
 * 成因有两处，都在导入链路：
 *   1. importer.groupBySeries 用 stripSeasonMark 算键，剥不掉结尾的「XX篇」，
 *      「沧元图 元初山番外篇」和「沧元图」被算成两个系列；
 *   2. commitImport 从来不写 kind，收进来的番外要么自成一派，要么变成「第 4 季」。
 * 这两处都得修，只修一处仍会在列表里散开。
 */

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  await db.importDraft.clear()
})

function item(title: string, id: number, extra = false): BiliItem {
  return {
    seasonId: id,
    title,
    cover: null,
    indexShow: '全 12 话',
    totalEps: 12,
    airedEps: 12,
    type: 'tv',
    styles: '',
    yearSeason: null,
    episodes: [],
    ...(extra ? { standalone: true } : {}),
  }
}

const row = (title: string, id: number, extra = false, watchedEps: number | null = null): ImportPayload => ({
  item: item(title, id, extra),
  watchedEps,
})

describe('导入时番外自动并回正片系列', () => {
  it('三季正片 + 两条番外收成一部作品，番外不占季号', async () => {
    const res = await commitImport([
      row('沧元图', 403607),
      row('沧元图 第二季', 458935),
      row('沧元图 第三季', 575244),
      row('沧元图 元初山番外篇', 516413, true),
      row('沧元图 东宁府番外篇', 469416, true),
    ])
    expect(res).toEqual({ works: 1, seasons: 5 })

    const works = await db.works.toArray()
    expect(works).toHaveLength(1)
    expect(works[0].title).toBe('沧元图')

    const seasons = (await db.seasons.orderBy('order').toArray()).sort((a, b) => a.order - b.order)
    expect(seasons.map((s) => s.kind ?? 'main')).toEqual([
      'main',
      'main',
      'main',
      'extra',
      'extra',
    ])
    // 番外显示自己的名字，不能叫「第 4 季」「第 5 季」
    expect(seasons.map((s) => s.label)).toEqual([
      '第 1 季',
      '第 2 季',
      '第 3 季',
      '元初山番外篇',
      '东宁府番外篇',
    ])
    expect(seasons.map((s) => s.order)).toEqual([1, 2, 3, 4, 5])
  })

  it('番外夹在正片中间提交，也会排到正片后面', async () => {
    await commitImport([
      row('沧元图', 403607),
      row('沧元图 元初山番外篇', 516413, true),
      row('沧元图 第二季', 458935),
    ])
    const seasons = (await db.seasons.toArray()).sort((a, b) => a.order - b.order)
    expect(seasons.map((s) => s.kind ?? 'main')).toEqual(['main', 'main', 'extra'])
    expect(seasons[2].label).toBe('元初山番外篇')
  })

  it('番外自己的进度跟着并进来，不被清零', async () => {
    await commitImport([
      row('沧元图', 403607, false, 12),
      row('沧元图 元初山番外篇', 516413, true, 3),
    ])
    const extra = (await db.seasons.toArray()).find((s) => s.kind === 'extra')
    expect(extra?.watchedEps).toBe(3)
    const logs = await db.logs.toArray()
    expect(logs.some((l) => l.seasonId === extra?.id && l.toEp === 3 && l.source === 'import')).toBe(true)
  })

  it('只有一条番外时也不会写成「第 1 季」', async () => {
    await commitImport([row('沧元图 元初山番外篇', 516413, true)])
    const season = (await db.seasons.toArray())[0]
    expect(season.kind).toBe('extra')
    expect(season.label).toBe('元初山番外篇')
  })

  it('不相关作品不会被 seriesKey 过度合并', async () => {
    const res = await commitImport([row('葬送的芙莉莲', 1), row('迷宫饭', 2)])
    expect(res.works).toBe(2)
  })

  it('已导入到最后一集的季度归入看完', async () => {
    await commitImport([row('完结番', 12, false, 12)])
    expect(await db.seasons.toArray()).toMatchObject([{ watchedEps: 12, status: 'done' }])
  })

  it('保留逐行指定的状态和集数，不覆盖已在库的条目', async () => {
    await commitImport([
      { ...row('第一部', 701), watchStatus: 'watching', watchedEps: 5 },
      { ...row('第二部', 702), watchStatus: 'wish', watchedEps: 7 },
      { ...row('第三部', 703, false, 3), watchStatus: 'done' },
      { ...row('第四部', 704), watchStatus: 'dropped' },
    ])
    await commitImport([{ ...row('第一部', 701), watchStatus: 'done' }])
    const seasons = await db.seasons.toArray()
    const bySource = new Map(seasons.map((s) => [s.sourceId, [s.status, s.watchedEps]]))
    expect(bySource.get(701)).toEqual(['watching', 5])
    expect(bySource.get(702)).toEqual(['wish', 0])
    expect(bySource.get(703)).toEqual(['done', 12])
    expect(bySource.get(704)).toEqual(['dropped', 0])
    expect((await db.logs.toArray()).map((log) => log.source)).toEqual(['import', 'import'])
  })

  it('提交中途失败时不会保留半套作品、季度和观看日志', async () => {
    const draft = { id: 'this-batch', text: '', list: parseImportText('第一部,3\n第二部'), preferred: '' }
    await replaceImportDraft(draft)
    const batch = [row('第一部', 1, false, 3), row('第二部', 2)]
    await expect(commitImport(batch, () => {
      throw new Error('中断导入')
    }, draft.id)).rejects.toThrow('中断导入')
    expect(await db.works.count()).toBe(0)
    expect(await db.seasons.count()).toBe(0)
    expect(await db.logs.count()).toBe(0)
    expect(await loadImportDraft()).toMatchObject({ draft })
    expect(await commitImport(batch, undefined, draft.id)).toEqual({ works: 2, seasons: 2 })
    expect(await loadImportDraft()).toBeNull()
  })
})

describe('导入草稿', () => {
  it('恢复粘贴内容、乱序完成的条目和用户选择', async () => {
    const text = '迷宫饭,8\n孤独摇滚,3\n冰菓,5'
    const paste = { id: 'unsent', text, list: null, preferred: '' }
    await replaceImportDraft(paste)
    const savedText = await loadImportDraft()
    expect(savedText?.draft.text).toBe(text)

    const draft = { ...paste, id: 'searching', text: '', list: parseImportText(text) }
    await replaceImportDraft(draft)
    const match = classify('冰菓', [item('冰菓', 11), { ...item('冰菓', 22), source: 'bgm' }], 5)
    expect(await saveImportDraft(draft.id, [{ key: 2, row: match }])).toBe(true)
    expect((await loadImportDraft())?.rows.map(({ key }) => key)).toEqual([2])

    const updated = { ...match, picked: match.candidates[1].item, excluded: true, watchStatus: 'done' as const }
    await saveImportDraft(draft.id, [{ key: 0, row: classify('迷宫饭', [item('迷宫饭', 31)], 8) }])
    await saveImportDraft(draft.id, [{ key: 2, row: updated }], { ...draft, preferred: 'bgm' })
    const restored = await loadImportDraft()
    expect(restored?.draft.preferred).toBe('bgm')
    expect(restored?.rows.map(({ key }) => key)).toEqual([0, 2])
    const restoredRow = restored?.rows[1].row
    expect(restoredRow).toEqual(updated)
    expect(restoredRow?.picked).toBe(restoredRow?.candidates[1].item)
  })

  it('旧批次的迟到结果和清除请求不会改动新草稿', async () => {
    const draft = { id: 'old', text: '旧番名', list: null, preferred: '' }
    const next = { ...draft, id: 'new', text: '新番名' }
    await replaceImportDraft(draft)
    await replaceImportDraft(next)
    expect(await saveImportDraft(draft.id, [{ key: 0, row: classify('旧番名', [], null) }], draft)).toBe(false)
    await clearImportDraft(draft.id)
    expect(await loadImportDraft()).toEqual({ draft: next, rows: [] })
  })
})

it('单条导入保留来源的原名，供后续核对产地', async () => {
  const input = row('作品译名', 601)
  await commitImport([{ ...input, item: { ...input.item, originalTitle: '作品原名' } }])
  expect(await db.works.toArray()).toMatchObject([{ title: '作品译名', titleOriginal: '作品原名' }])
})

it('助手拦截会被业务规则改写的冲突，批量保留真实收录回执且可撤销', async () => {
  const { assistantImportConflict, mergeImportField, saveAssistantCollection, undoAssistantCollection } = await import('@/lib/assistantImport')
  await db.assistantReceipts.clear()
  await db.monthPlans.clear()
  const one = row('事务收录测试', 4101, false, 5)
  const two = row('另一部测试作品', 4102, false, 12)
  for (const watchStatus of ['wish', 'dropped', 'done'] as const) {
    expect(assistantImportConflict({ ...one, watchStatus })).toBeTruthy()
    await expect(saveAssistantCollection([two, { ...one, watchStatus }])).rejects.toThrow()
    expect(await db.seasons.count()).toBe(0)
  }
  expect(mergeImportField(5, null)).toEqual({ value: 5, conflict: false })
  expect(mergeImportField(null, 'watching')).toEqual({ value: 'watching', conflict: false })
  expect(mergeImportField('watching', 'done')).toMatchObject({ conflict: true })
  const { newAssistantCommand } = await import('@/lib/assistantReceipt')
  const command = newAssistantCommand()
  const items = [{ ...one, watchStatus: 'watching' as const }, { ...two, watchStatus: 'done' as const }]
  const saved = await saveAssistantCollection(items, command)
  expect(saved.result.message).toMatch(/已收录 2 个条目[\s\S]*已看 5 集[\s\S]*已看 12 集/)
  expect((await saveAssistantCollection(items, command)).id).toBe(saved.id)
  expect(await undoAssistantCollection(saved)).toBe(true)
  expect((await db.works.toArray()).every(work => work.deletedAt)).toBe(true)
  expect(await undoAssistantCollection(saved)).toBe(false)
})

it('条目在收录后被他处修改，拒绝误撤销', async () => {
  const { saveAssistantCollection, undoAssistantCollection } = await import('@/lib/assistantImport')
  const saved = await saveAssistantCollection([row('撤销并发验收', 4130)])
  const season = saved.result.collection!.added[0]
  await db.seasons.update(season.id, { label: '后来修改' })
  expect(await undoAssistantCollection(saved)).toBe(false)
  expect((await db.works.get(season.workId))?.deletedAt).toBeNull()
})
