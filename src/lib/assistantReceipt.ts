import type { CollectionUndo } from '@/lib/assistantImport'
import type { Table } from 'dexie'
import { db, uid } from '@/db'
import type { ApplyResult, ProgressCompletion } from '@/lib/progress'

export type AssistantWriteResult = { message: string; progress?: ApplyResult; collection?: CollectionUndo }
export type AssistantReceipt = {
  id: string
  savedAt: number
  result: AssistantWriteResult
  pendingAt?: number | null
  completion?: ProgressCompletion
  undoneAt?: number
}

const retryWindow = 15 * 60_000
const retention = 7 * 24 * 60 * 60_000

export function newAssistantCommand() {
  return { id: globalThis.crypto?.randomUUID?.() ?? uid('assistant_'), expiresAt: Date.now() + retryWindow }
}

export async function saveAssistantCommand(command: ReturnType<typeof newAssistantCommand>, tables: Table[], write: () => Promise<AssistantWriteResult>) {
  return db.transaction('rw', [...tables, db.assistantReceipts], async () => {
    const existing = await db.assistantReceipts.get(command.id)
    if (existing) return existing
    const savedAt = Date.now()
    if (savedAt >= command.expiresAt) throw new Error('操作预览已过期，请重新预览')
    const result = await write()
    const receipt: AssistantReceipt = { id: command.id, savedAt, result,
      pendingAt: result.progress?.atEnd ? Date.now() + 3000 : null }
    await db.assistantReceipts.add(receipt)
    await db.assistantReceipts.where('savedAt').below(savedAt - retention).delete()
    return receipt
  })
}

export function latestAssistantReceipt() {
  return db.assistantReceipts.orderBy('savedAt').last()
}

export function pendingAssistantReceipts() {
  return db.assistantReceipts.orderBy('pendingAt').toArray()
}
