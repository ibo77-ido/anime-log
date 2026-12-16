import { db } from '@/db'
import type { ImportRow, ParsedRow } from '@/lib/importer'

export interface ImportDraft {
  id: string
  text: string
  list: ParsedRow[] | null
  preferred: string
}

export interface SavedImportRow {
  key: number
  row: ImportRow
}

export type ImportDraftEntry = { key: 'draft'; draft: ImportDraft } | SavedImportRow

export async function loadImportDraft() {
  const entries = await db.importDraft.toArray()
  const header = entries.find((entry) => entry.key === 'draft')
  return header ? { draft: header.draft, rows: entries.filter((entry) => entry.key !== 'draft') } : null
}

export function replaceImportDraft(draft: ImportDraft) {
  return db.transaction('rw', db.importDraft, async () => {
    await db.importDraft.clear()
    await db.importDraft.put({ key: 'draft', draft })
  })
}

export function saveImportDraft(id: string, rows: SavedImportRow[], draft?: ImportDraft) {
  return db.transaction('rw', db.importDraft, async () => {
    const header = await db.importDraft.get('draft')
    if (header?.key !== 'draft' || header.draft.id !== id) return false
    // 只写有变化的行，避免大批次每匹配一条就重复保存全部候选。
    if (rows.length) await db.importDraft.bulkPut(rows)
    if (draft) await db.importDraft.put({ key: 'draft', draft })
    return true
  })
}

export function clearImportDraft(id: string) {
  return db.transaction('rw', db.importDraft, async () => {
    const header = await db.importDraft.get('draft')
    if (header?.key === 'draft' && header.draft.id === id) await db.importDraft.clear()
  })
}
