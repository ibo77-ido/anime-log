import { db } from '@/db'
import { draftRecord, saveRecord } from './mediaStore'
import { checkedRecord, removed, type ShelfRecord } from './mediaShelf'
import { intents, releases } from './crossLibrary'
import type { RecordState } from './r7'

export type StateChange = { row: ShelfRecord; previous?: RecordState }
export async function setRecordStates(targets: StateChange[], patch: Partial<Pick<RecordState, 'intent' | 'release'>>) {
  const states = db.recordStates
  if (!targets.length || new Set(targets.map(t => t.row.id)).size !== targets.length) throw new Error('请重新选择版本')
  await db.transaction('rw', db.mediaShelf, states, async () => {
    const ids = targets.map(t => t.row.id)
    const existing = await states.bulkGet(ids)
    const rows = await db.mediaShelf.bulkGet(ids)
    const changes = targets.map(({ row, previous }, i) => {
      const current = existing[i], saved = rows[i]
      if (!saved || removed(saved) || saved.kind !== row.kind || saved.edition !== row.edition ||
        saved.title !== row.title || saved.author !== row.author || saved.year !== row.year ||
        saved.sourceRef !== row.sourceRef || saved.restoredAt !== row.restoredAt ||
        current?.id !== previous?.id || current?.updatedAt !== previous?.updatedAt ||
        current?.intent !== previous?.intent || current?.release !== previous?.release) {
        throw new Error('收藏或版本已变化，请重新核对后再试。')
      }
      const intent = patch.intent ?? current?.intent ?? 'none'
      const release = patch.release ?? current?.release ?? 'unknown'
      if (!Object.hasOwn(intents, intent) || !Object.hasOwn(releases, release)) throw new Error('无效的收藏状态')
      return { id: row.id, intent, release, updatedAt: Math.max(Date.now(), (current?.updatedAt ?? 0) + 1) }
    })
    await states.bulkPut(changes)
  })
}

export function otherEditions(row: ShelfRecord, rows: ShelfRecord[]) {
  if (!row.sourceRef) return []
  return rows.filter(r => r.id !== row.id && r.kind === row.kind && r.sourceRef === row.sourceRef && !removed(r))
}

export async function createEdition(row: ShelfRecord, name: string) {
  const edition = name.trim()
  if (!edition || !row.sourceRef) throw new Error('请核对来源并填写不同的版本名。')
  return db.transaction('rw', db.mediaShelf, async () => {
    const current = await db.mediaShelf.get(row.id)
    if (!current || removed(current) || JSON.stringify(checkedRecord(current)) !== JSON.stringify(checkedRecord(row))) {
      throw new Error('原版本已变化，请重新打开核对。')
    }
    // 只保留公开身份与标题，不把版本专属的入口、日期、译者、位置或状态复制过去。
    return saveRecord({ ...draftRecord(row.kind, row.title), sourceRef: row.sourceRef, edition })
  })
}
