import { db } from '@/db'
import { newAssistantCommand, saveAssistantCommand, type AssistantWriteResult } from '@/lib/assistantReceipt'
import { checkTarget, taskTarget, type MonthEffect, type TaskTarget } from '@/lib/assistantTaskPlannerSnapshot'
import type { Confirmation } from '@/lib/assistantRegistry'
import { addToMonthPlan, monthPlanLabel, removeFromMonthPlan, type MonthPlanEntry } from '@/lib/monthPlan'
import type { SeasonRow } from '@/types'

// 原生移出再加入会创建新条目，不继承这个只属于本次新增的标记。
type OwnedEntry = MonthPlanEntry & { assistantCommand?: string }

/** 由 saveAssistantCommand 包住原生事务、归属标记、回读和回执。 */
export async function writeMonthPlan(month: string, targets: TaskTarget[], commandId: string): Promise<AssistantWriteResult> {
  const unique = [...new Map(targets.map(target => [target.seasonId, target])).values()]
  if (!unique.length) throw new Error('请选择要加入的季度。')
  const keys = unique.map(({ seasonId }): [string, string] => [month, seasonId])
  const before = await db.monthPlans.bulkGet(keys)
  const added = unique.filter((_, i) => !before[i])
  const existing = unique.filter((_, i) => before[i])
  const actual = await addToMonthPlan(month, unique)
  for (const target of unique) await checkTarget(target)
  const entries: OwnedEntry[] = added.map(({ seasonId }) => ({ month, seasonId, assistantCommand: commandId }))
  if (entries.length) await db.monthPlans.bulkPut(entries)
  const after: (OwnedEntry | undefined)[] = await db.monthPlans.bulkGet(keys)
  if (actual.added !== added.length || after.some((entry, i) => !entry || (!before[i] && entry.assistantCommand !== commandId))) {
    throw new Error('月计划回读与预览不符，本次未提交。')
  }
  const message = `${monthPlanLabel(month)} · ${added.length ? `已加入 ${added.length} 季` : '所选季度已在计划中'}${added.length && existing.length ? `，${existing.length} 季已在计划中` : ''}`
  return { message, monthPlan: { month, added, existing } }
}

export async function reverseMonthPlan({ month, added }: MonthEffect, commandId: string) {
  if (!added.length) throw new Error('该回执没有新增项。')
  for (const target of added) {
    await checkTarget(target)
    const current: OwnedEntry | undefined = await db.monthPlans.get([month, target.seasonId])
    if (current?.assistantCommand !== commandId) throw new Error(`「${target.title}」计划已变化，请到月计划核对。`)
  }
  for (const { seasonId } of added) await removeFromMonthPlan(month, seasonId)
}

export function prepareMonthPlanConfirmation(month: string, rows: SeasonRow[]): Confirmation {
  const targets = [...new Map(rows.map(row => [row.season.id, taskTarget(row)])).values()]
  const command = newAssistantCommand()
  return {
    details: [...targets.map(target => target.title), '按北京时间的月份加入当前浏览器，已有项不重复加入；只可撤销本次新增。'],
    commit: () => saveAssistantCommand(command, [db.monthPlans, db.seasons, db.works], () => writeMonthPlan(month, targets, command.id)),
  }
}
