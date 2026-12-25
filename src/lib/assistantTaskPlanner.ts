import { db } from '@/db'
import { primarySourceKey } from '@/lib/source'
import { currentPlanMonth, migrateMonthPlans, monthPlanLabel } from '@/lib/monthPlan'
import { writeMonthPlan } from '@/lib/assistantMonthPlan'
import { newAssistantCommand, pruneAssistantReceipts, receiptRetention, saveAssistantCommand, type AssistantReceipt } from '@/lib/assistantReceipt'
import { parseRecordRequest } from '@/lib/assistantTaskPlannerParse'
import { previewRecord, writeRecords } from '@/lib/assistantTaskPlannerRecords'
import { readTarget, taskRef, taskTarget, type AssistantTask, type TaskLine } from '@/lib/assistantTaskPlannerSnapshot'
import { STATUS_LABEL, type SeasonRow } from '@/types'

export type { AssistantTask, TaskLine } from '@/lib/assistantTaskPlannerSnapshot'
const session = newAssistantCommand().id
const tables = [db.assistantReceipts, db.works, db.seasons, db.monthPlans, db.logs]

export function taskLabel(task: AssistantTask) {
  if (task.month) return `${monthPlanLabel(task.month)} · 加入月计划`
  return task.lines.some(line => line.intent?.backfill) ? '补记观看记录' : '批量记集'
}

export function taskNeedsReview(task: AssistantTask, now = Date.now()) {
  return task.session !== session || task.command.expiresAt <= now || task.state !== 'ready' ||
    (!!task.month && task.month !== currentPlanMonth(now))
}

async function previewLine(line: TaskLine, month?: string) {
  delete line.blocked
  delete line.target
  delete line.preview
  delete line.existing
  line.detail = ''
  if (!line.ref) {
    line.blocked = line.choices?.length ? '请指定作品和季度，不自动选择相似版本。' : '本次范围未找到该季度。'
  } else {
    const row = await readTarget(line.ref)
    if (!row) line.blocked = '季度已移出番库或来源变更，请重新选择。'
    else {
      line.target = taskTarget(row)
      if (month) {
        line.existing = !!await db.monthPlans.get([month, row.season.id])
        line.detail = `${STATUS_LABEL[row.season.status]} · ${line.existing ? '已有，保留原项' : '未加入 → 加入计划'}`
        if (!line.existing && !['wish', 'watching'].includes(row.season.status)) line.blocked = '已看完或弃番，不能加入。'
      } else if (line.intent) await previewRecord(line, row, line.intent)
    }
  }
  if (line.blocked || line.existing) line.selected = false
}

async function checkpoint(task: AssistantTask) {
  task.revision++
  const savedAt = Date.now()
  await db.assistantReceipts.put({ id: task.id, savedAt, task, result: { message: taskLabel(task) } })
  return task
}

async function createTask(lines: TaskLine[], month?: string, fromCollection?: string) {
  if (!lines.length) throw new Error('没有可核对的季度。')
  return db.transaction('rw', tables, async () => {
    const task: AssistantTask = { id: `task:${newAssistantCommand().id}`, createdAt: Date.now(), revision: 0,
      session, command: newAssistantCommand(), kind: month ? 'month' : 'record', month, fromCollection, state: 'ready', lines }
    for (const line of lines) await previewLine(line, month)
    if (lines.every(line => line.existing)) task.state = 'completed'
    await checkpoint(task)
    await pruneAssistantReceipts(task.createdAt)
    return task.id
  })
}

export async function planMonthTask(rows: SeasonRow[]): Promise<string> {
  if (typeof localStorage !== 'undefined') await migrateMonthPlans()
  const unique = new Map(rows.map(row => [row.season.id, taskRef(row)]))
  return createTask([...unique.values()].map(ref => ({ ref, label: ref.title, selected: true, detail: '' })), currentPlanMonth())
}

async function collected(id: string) {
  const receipt = await db.assistantReceipts.get(id)
  if (!receipt?.result.collection?.added.length || receipt.undoneAt || !(receipt.savedAt >= Date.now() - receiptRetention)) {
    throw new Error('收录回执已撤销、过期或没有新增项，请从番库重新选择。')
  }
  return receipt.result.collection.added
}

/** 只跟随已提交的季度 ID，不能按标题重找，也不消费旧草案中的未选项。 */
export async function planCollectedMonth(receiptId: string): Promise<string> {
  if (typeof localStorage !== 'undefined') await migrateMonthPlans()
  return db.transaction('rw', tables, async () => {
    const added = await collected(receiptId)
    const lines = added.map(season => {
      const label = season.entryTitle ?? season.sourceTitle ?? season.label
      const ref = { seasonId: season.id, workId: season.workId, source: primarySourceKey(season), title: label }
      return { ref, label, selected: true, detail: '' }
    })
    return createTask(lines, currentPlanMonth(), receiptId)
  })
}

export async function planRecordTask(text: string, rows: SeasonRow[]): Promise<string | null> {
  const lines = parseRecordRequest(text, rows)
  return lines ? createTask(lines) : null
}

export function recordHandoff(label: string): void {
  const handoff = label.trim().slice(0, 200)
  if (!handoff) return
  void saveAssistantCommand(newAssistantCommand(), [], async () => ({ handoff, message: `${handoff} · 已交由原页面，结果由你核对。` }))
    .catch(() => console.warn('原页面交接记录未保存，请检查本机存储。'))
}

export async function readTask(id: string) {
  return (await db.assistantReceipts.get(id))?.task
}

async function unchanged(snapshot: AssistantTask) {
  const task = await readTask(snapshot.id)
  if (!task || task.revision !== snapshot.revision || task.command.id !== snapshot.command.id) {
    throw new Error('任务已在其他窗口更新，请核对最新预览。')
  }
  return task
}

export type TaskEdit = { action: 'pause' | 'cancel' | 'refresh' }
  | { action: 'select'; index: number; selected: boolean }
  | { action: 'choose'; index: number; seasonId: string }
  | { action: 'date'; index: number; date: string }

/** 只接受检查点中的引用；UI 不能传入自造目标、前后值或命令过期时间。 */
export function editTask(snapshot: AssistantTask, edit: TaskEdit) {
  return db.transaction('rw', tables, async () => {
    const task = await unchanged(snapshot)
    if (task.state === 'completed') throw new Error('任务已经结束。')
    if (edit.action === 'cancel' || edit.action === 'pause') {
      task.state = edit.action === 'pause' ? 'paused' : 'cancelled'
      task.reason = edit.action === 'pause' ? '已暂停，继续前请重新核对。' : '已取消剩余步骤，此前写入保留。'
    } else if (edit.action === 'refresh') {
      task.session = session
      task.state = 'ready'
      task.reason = undefined
      task.command = newAssistantCommand()
      if (task.month) task.month = currentPlanMonth()
      for (const line of task.lines) {
        if (line.receiptId) continue
        await previewLine(line, task.month)
      }
      if (task.lines.every(line => line.receiptId || line.existing)) task.state = 'completed'
    } else if ('index' in edit) {
      if (taskNeedsReview(task)) throw new Error('预览已失效，请重新核对。')
      const line = task.lines[edit.index]
      if (!line || line.receiptId) throw new Error('该行已处理或不存在。')
      if (edit.action === 'select') {
        if (line.blocked || line.existing) throw new Error('请先核对此行。')
        line.selected = edit.selected
      } else {
        if (edit.action === 'choose') {
          line.ref = line.choices?.find(choice => choice.seasonId === edit.seasonId)
          if (!line.ref) throw new Error('请选择原范围中的季度。')
        } else if (line.intent) line.intent = { ...line.intent, date: edit.date, backfill: true }
        line.selected = true
        await previewLine(line, task.month)
      }
      task.command.id = newAssistantCommand().id
    }
    return checkpoint(task)
  })
}

/** 同一确认的命令 ID 跨标签页、重试保持一致；回执存在时不再消费草案。 */
export async function commitTask(snapshot: AssistantTask, only?: number): Promise<AssistantReceipt> {
  try {
    return await db.transaction('rw', tables, async () => {
      const previous = await db.assistantReceipts.get(snapshot.command.id)
      if (previous?.result.taskId === snapshot.id) {
        if (previous.result.taskLine !== only) throw new Error('该版预览已有其他行提交，请核对最新状态。')
        return previous
      }
      const task = await unchanged(snapshot)
      if (taskNeedsReview(task)) throw new Error('预览已过期或任务暂停，请重新核对。')
      if (task.fromCollection) await collected(task.fromCollection)
      const selected = task.lines.filter((line, i) => (only === undefined || only === i) && line.selected && !line.receiptId)
      if (!selected.length || selected.some(line => !line.target || line.blocked || line.existing)) throw new Error('请勾选可以执行的行。')
      if (task.kind === 'record' && selected.some(line => task.lines.some(previous => previous.receiptId &&
          previous.ref?.seasonId === line.ref?.seasonId && previous.intent?.date === line.intent?.date))) {
        throw new Error('同一季度、同一日期已在此任务中提交。请核对已有日志，避免重复记集。')
      }
      const receipt = await saveAssistantCommand(task.command, tables.slice(1), async () => {
        const skipped = only == null ? task.lines.filter(line => !line.receiptId && !line.selected && !line.existing)
          .map(line => (line.target?.title ?? line.label) + ' · ' + (line.blocked ?? '未选择')) : []
        if (task.month) {
          const result = await writeMonthPlan(task.month, selected.map(line => line.target!), task.command.id)
          if (only == null && result.monthPlan) {
            const existing = task.lines.filter(line => line.existing && !line.receiptId && line.target)
            for (const line of existing) {
              if (!await db.monthPlans.get([task.month, line.target!.seasonId])) throw new Error('已有计划发生变化，请重新核对。')
              result.monthPlan.existing.push(line.target!)
            }
            if (existing.length) result.message = monthPlanLabel(task.month) + ' · 新增 ' + result.monthPlan.added.length + ' 季，已有 ' + result.monthPlan.existing.length + ' 季'
          }
          return { ...result, taskId: task.id, taskLine: only, skipped }
        }
        const records = await writeRecords(selected)
        return { taskId: task.id, taskLine: only, skipped, message: `已记录 ${records.length} 季\n${records.map(record => record.message).join('\n')}`, records }
      })
      for (const line of selected) {
        line.receiptId = receipt.id
        line.selected = false
        if (receipt.result.monthPlan?.existing.some(t => t.seasonId === line.target!.seasonId)) {
          line.existing = true
          line.detail = '已有，未重复加入'
        }
      }
      if (only === undefined || task.lines.every(line => line.receiptId || line.existing)) {
        task.state = 'completed'
        for (const line of task.lines) if (!line.receiptId && !line.existing) line.skipped = true
      } else {
        task.command.id = newAssistantCommand().id
        // 联动或作品版本可能被本次写入推进，后续确认必须先看到新值。
        for (const line of task.lines) if (!line.receiptId && line.ref && selected.some(s => s.ref?.workId === line.ref?.workId)) {
          await previewLine(line, task.month)
        }
      }
      await checkpoint(task)
      return receipt
    })
  } catch (error) {
    // 可能是事务成功后响应丢失。只暂停仍是原版本的草案，不覆盖其他窗口的新选择。
    const saved = await db.assistantReceipts.get(snapshot.command.id)
    if (saved?.result.taskId === snapshot.id && saved.result.taskLine === only) return saved
    await db.transaction('rw', db.assistantReceipts, async () => {
      const current = await readTask(snapshot.id)
      if (current?.state !== 'ready' || current.session !== session || current.revision !== snapshot.revision) return
      current.state = 'paused'
      current.reason = error instanceof Error ? error.message : '未提交，请重新核对。'
      await checkpoint(current)
    }).catch(() => { /* 配额不足时保留原检查点 */ })
    throw error
  }
}
