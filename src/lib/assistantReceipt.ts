import type { CollectionUndo } from '@/lib/assistantImport'
import type { Table } from 'dexie'
import type { ProgressLog } from '@/types'
import { db, uid } from '@/db'
import type { ApplyResult, ProgressCompletion } from '@/lib/progress'
import type { AssistantTask, DateEffect, MetadataEffect, MonthEffect, RecordEffect } from '@/lib/assistantTaskPlannerSnapshot'

export type AssistantWriteResult = {
  message: string
  progress?: ApplyResult
  progressLog?: ProgressLog
  collection?: CollectionUndo
  taskId?: string
  taskLine?: number
  skipped?: string[]
  monthPlan?: MonthEffect
  records?: RecordEffect[]
  dateEdit?: DateEffect
  metadata?: MetadataEffect
  handoff?: string
}
export type AssistantReceipt = {
  id: string
  savedAt: number
  result: AssistantWriteResult
  pendingAt?: number | null
  completion?: ProgressCompletion
  undoneAt?: number
  /** 私有检查点；不是写入回执，不参与最近操作或自动完结。 */
  task?: AssistantTask
}

const retryWindow = 15 * 60_000
export const receiptRetention = 7 * 24 * 60 * 60_000

export function receiptInUndoWindow(receipt: AssistantReceipt, now = Date.now()) {
  return !receipt.undoneAt && receipt.savedAt >= now - receiptRetention
}

/** 在撤销的同一读写事务内核对已落库的回执、原日志和实际联动的下一季。 */
export async function progressUndoConflict(receipt: AssistantReceipt) {
  const { progress, progressLog } = receipt.result
  const log = progress && await db.logs.get(progress.logId)
  const { completion } = receipt
  if (!progress || !log || log.seasonId !== progress.seasonId || log.toEp !== progress.to || log.fromEp !== progress.from ||
      (completion && completion.logId !== log.id) ||
      (progressLog ? JSON.stringify(progressLog) !== JSON.stringify(log) : log.updatedAt != null && log.updatedAt !== log.at)) {
    return '观看日志已变化，请到详情核对。'
  }
  if (completion?.next?.startedVersion != null) {
    const { next } = completion
    const current = await db.seasons.get(next.id)
    if (!current || current.workId !== completion.workId || current.status !== 'watching' ||
        (current.progressAt ?? current.updatedAt) !== next.startedVersion) return '联动的下一季已变化，请到详情核对。'
  }
}

export function pruneAssistantReceipts(now: number) {
  return db.assistantReceipts.where('savedAt').below(now - receiptRetention)
    .filter(r => !r.task || r.task.state === 'completed' || r.task.state === 'cancelled').delete()
}

export function readAssistantHistory() {
  const cutoff = Date.now() - receiptRetention
  return db.assistantReceipts.orderBy('savedAt').reverse().filter(r => r.savedAt >= cutoff ||
    r.task?.state === 'ready' || r.task?.state === 'paused').toArray()
}

export function newAssistantCommand(): { id: string; expiresAt: number } {
  return { id: globalThis.crypto?.randomUUID?.() ?? uid('assistant_'), expiresAt: Date.now() + retryWindow }
}

export async function saveAssistantCommand(command: ReturnType<typeof newAssistantCommand>, tables: Table[], write: () => Promise<AssistantWriteResult>) {
  return db.transaction('rw', [...tables, db.assistantReceipts], async () => {
    const existing = await db.assistantReceipts.get(command.id)
    if (existing) return existing
    const savedAt = Date.now()
    if (savedAt >= command.expiresAt) throw new Error('操作预览已过期，请重新预览')
    const result = await write()
    if (result.progress && tables.includes(db.logs)) result.progressLog = await db.logs.get(result.progress.logId)
    const receipt: AssistantReceipt = { id: command.id, savedAt, result,
      pendingAt: result.progress?.atEnd ? Date.now() + 3000 : null }
    await db.assistantReceipts.add(receipt)
    await pruneAssistantReceipts(savedAt)
    return receipt
  })
}

export function latestAssistantReceipt() {
  return db.assistantReceipts.where('savedAt').aboveOrEqual(Date.now() - receiptRetention)
    .reverse().filter(r => !r.task && !r.result.handoff).first()
}

export function pendingAssistantReceipts() {
  return db.assistantReceipts.orderBy('pendingAt').toArray()
}
