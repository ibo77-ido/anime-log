import { db } from '@/db'
import { assistantTitle } from '@/lib/assistant'
import { newAssistantCommand, saveAssistantCommand } from '@/lib/assistantReceipt'
import type { Confirmation } from '@/lib/assistantRegistry'
import { addToMonthPlan, monthPlanLabel, monthPlanTarget } from '@/lib/monthPlan'
import type { SeasonRow } from '@/types'

export function prepareMonthPlanConfirmation(month: string, rows: SeasonRow[]): Confirmation {
  const targets = rows.map(monthPlanTarget)
  const command = newAssistantCommand()
  const label = monthPlanLabel(month)
  return {
    details: [...rows.map(assistantTitle), '按季度加入，计划保存在当前浏览器。'],
    commit: () => saveAssistantCommand(command, [db.monthPlans, db.seasons, db.works], async () => {
      const { added, existing } = await addToMonthPlan(month, targets)
      return { message: `${label} · ${added ? `已加入 ${added} 季` : '所选季度已在计划中'}${added && existing ? `，${existing} 季已在计划中` : ''}` }
    }),
  }
}
