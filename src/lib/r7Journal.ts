import { db } from '@/db'
import type { Journal } from './r7'
import { checkedJournal, journalKeys, mergeJournal } from '../../shared/journal.mjs'

export const snapshotTables = () => [db.works, db.seasons, db.logs, db.graves, db.mediaShelf,
  db.relations, db.recordEvents, db.personalPlans, db.recordStates]

export async function readJournal(): Promise<Journal> {
  const [relations, recordEvents, personalPlans, recordStates] = await Promise.all([
    db.relations.toArray(), db.recordEvents.toArray(), db.personalPlans.toArray(), db.recordStates.toArray(),
  ])
  return checkedJournal({ relations, recordEvents, personalPlans, recordStates })
}

// 预览、恢复和设备同步使用同一套版本比较；调用方持有整个快照事务。
export async function applyJournal(incoming: Journal) {
  const current = await readJournal()
  const merged = mergeJournal(current, incoming)
  let count = 0
  for (const key of journalKeys) {
    const before = new Map<string, unknown>(current[key].map(row => [row.id, row]))
    const updates = merged[key].filter(row => row !== before.get(row.id))
    if (!updates.length) continue
    await db.table(key).bulkPut(updates)
    count += updates.length
  }
  return count
}
