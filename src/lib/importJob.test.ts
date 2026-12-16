import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db'
import { loadImportDraft, replaceImportDraft, saveImportDraft } from '@/lib/importDraft'
import { planImport, trimDraft } from '@/lib/importJob'
import type { ImportDraft } from '@/lib/importDraft'
import type { ImportRow } from '@/lib/importer'
import type { BiliItem } from '@/types'

/**
 * 后台自动导入的口径。
 *
 * 面板里点「导入 N 部」和后台自动跑完，选中的必须是同一批行：
 * 只有「有选中条目、且没被用户点掉」的才写库；已在库的既不写、也不算「没对上」。
 * 这里守的就是这条——它一旦跑偏，后台会悄悄少收或多收。
 */

function item(title: string, id: number): BiliItem {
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
  }
}

function row(input: string, patch: Partial<ImportRow> = {}): ImportRow {
  return {
    input,
    status: 'auto',
    picked: item(input, 1),
    candidates: [],
    watchedEps: null,
    excluded: false,
    ...patch,
  }
}

const draft = (list: ImportDraft['list']): ImportDraft => ({
  id: 'import_test',
  text: '',
  list,
  preferred: '',
})

beforeEach(async () => {
  await db.importDraft.clear()
})

describe('后台导入：哪些行进写入名单', () => {
  it('已选中且没被点掉的行才写', () => {
    const rows = [
      row('芙莉莲'),
      row('孤独摇滚', { excluded: true }),
      row('命运石之门', { status: 'notfound', picked: null }),
      row('沧元图', { status: 'library', picked: null }),
    ]
    const { selected, already, leftover } = planImport(rows)
    expect(selected.map((r) => r.input)).toEqual(['芙莉莲'])
    expect(already).toBe(1)
    // 用户点掉的也算「没写进去」，但它不是「需要人处理」—— 已经在界面上表达过意愿了
    expect(leftover).toBe(2)
  })

  it('弱候选（manual）不会被自动收录', () => {
    const rows = [row('某个重名番', { status: 'review', manual: true, picked: null, candidates: [] })]
    const { selected, leftover } = planImport(rows)
    expect(selected).toHaveLength(0)
    expect(leftover).toBe(1)
  })
})

describe('后台导入：草稿只留没处理的行', () => {
  it('写进去的行从草稿里消失，剩下的重排 key', async () => {
    const list = [
      { raw: '芙莉莲', title: '芙莉莲', watchedEps: 3 },
      { raw: '孤独摇滚', title: '孤独摇滚', watchedEps: null },
      { raw: '查无此番', title: '查无此番', watchedEps: null },
    ]
    const current = draft(list)
    await replaceImportDraft(current)
    await saveImportDraft(current.id, [
      { key: 0, row: row('芙莉莲') },
      { key: 1, row: row('孤独摇滚') },
      { key: 2, row: row('查无此番', { status: 'notfound', picked: null }) },
    ])

    const rows = [
      row('芙莉莲'),
      row('孤独摇滚'),
      row('查无此番', { status: 'notfound', picked: null }),
    ]
    await trimDraft(current, rows, [2])

    const saved = await loadImportDraft()
    expect(saved?.draft.list?.map((r) => r.title)).toEqual(['查无此番'])
    expect(saved?.rows.map(({ key, row }) => [key, row.input])).toEqual([[0, '查无此番']])
  })

  it('一行都没剩下就把草稿清掉，下次打开是干净的', async () => {
    const current = draft([{ raw: '芙莉莲', title: '芙莉莲', watchedEps: null }])
    await replaceImportDraft(current)
    await saveImportDraft(current.id, [{ key: 0, row: row('芙莉莲') }])

    await trimDraft(current, [row('芙莉莲')], [])
    expect(await loadImportDraft()).toBeNull()
  })
})
