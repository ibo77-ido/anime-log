import { db } from '@/db'
import { undoAssistantCollection } from '@/lib/assistantImport'
import { reverseMonthPlan } from '@/lib/assistantMonthPlan'
import { progressUndoConflict, receiptInUndoWindow, type AssistantReceipt } from '@/lib/assistantReceipt'
import { reverseRecords } from '@/lib/assistantTaskPlannerRecords'
import { reverseMetadata, reverseWatchDate } from '@/lib/assistantTargetEdits'
import { currentPlanMonth } from '@/lib/monthPlan'
import { undoLog } from '@/lib/progress'

export function undoLabel(receipt: AssistantReceipt, now = Date.now()) {
  if (!receiptInUndoWindow(receipt, now)) return
  const result = receipt.result
  if (result.monthPlan?.added.length && result.monthPlan.month === currentPlanMonth(now)) return `仅移出本次新增 ${result.monthPlan.added.length} 季`
  if (result.records?.length) return `撤销本次记录 ${result.records.length} 季${result.records.some(r => r.linked) ? '及联动' : ''}`
  if (result.progress) return `撤销记集${receipt.completion?.next?.startedVersion != null ? '及联动' : ''}`
  if (result.collection?.added.length) return `撤销收录 ${result.collection.added.length} 季`
  if (result.dateEdit) return '撤销日期更正'
  if (result.metadata) return '撤销资料编辑'
}

async function reverseLegacyProgress(receipt: AssistantReceipt) {
  const conflict = await progressUndoConflict(receipt)
  if (conflict) throw new Error(conflict)
  // 外层事务统一标记回执，不再由 undoLog 重复写入。
  return undoLog(receipt.result.progress!.logId, receipt.completion)
}

/** 不相信界面传来的可逆字段。先锁定所有涉及表，再按 ID 读取可信回执。 */
export function undoTaskReceipt(id: string) {
  return db.transaction('rw', [db.assistantReceipts, db.works, db.seasons, db.logs, db.graves, db.seasonTrash, db.monthPlans], async () => {
    const receipt = await db.assistantReceipts.get(id)
    if (receipt?.undoneAt) return receipt
    if (!receipt || !undoLabel(receipt)) throw new Error('回执已过保留期或不支持撤销，请到原页面核对。')
    const { result } = receipt
    if (result.monthPlan) await reverseMonthPlan(result.monthPlan, receipt.id)
    else if (result.records) await reverseRecords(result.records)
    else if (result.dateEdit) await reverseWatchDate(result.dateEdit)
    else if (result.metadata) await reverseMetadata(result.metadata)
    else {
      const ok = result.collection ? await undoAssistantCollection(receipt) : await reverseLegacyProgress(receipt)
      if (!ok) throw new Error('记录或相关条目已变化，未撤销。请到详情核对。')
    }
    await db.assistantReceipts.update(id, { undoneAt: Date.now(), pendingAt: null })
    return (await db.assistantReceipts.get(id))!
  })
}
