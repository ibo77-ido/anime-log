import { itemKey, usedMinutes, type PlannerDraft } from './assistantPlanner'
import { plannerKinds, plannerPriorities } from './assistantPlannerData'
import { validPlannerDate } from './assistantPlannerRequest'

const key = 'anime-log-assistant-planner-v1'
const minutes = (n: number) => Number.isInteger(n) && n >= 1 && n <= 1440
const positiveInt = (n: number) => Number.isSafeInteger(n) && n >= 0

// 存储区只保存本机的日期、规则和引用，不保存对话、标题、整行数据或日志。
function validDraft({ days, rules }: PlannerDraft) {
  const seen = new Set<string>()
  return Array.isArray(days) && days.length > 0 && days.length <= 366 &&
    Object.hasOwn(plannerPriorities, rules.priority) && [null, 'cn', 'jp', 'other'].includes(rules.origin) &&
    typeof rules.onlyPlan === 'boolean' && positiveInt(rules.rotation) && (rules.maxTotal == null || positiveInt(rules.maxTotal)) &&
    Array.isArray(rules.excluded) && rules.excluded.every(id => typeof id === 'string') &&
    Array.isArray(rules.omitted) && rules.omitted.every(kind => Object.hasOwn(plannerKinds, kind)) &&
    Object.values(rules.bySeason).every(minutes) && Object.values(rules.estimates).every(minutes) &&
    days.every((day, i) => validPlannerDate(day.date) && (!i || days[i - 1].date < day.date) &&
      (day.budget === null || day.budget === 0 || minutes(day.budget)) && (day.limit === null || positiveInt(day.limit)) &&
      typeof day.locked === 'boolean' && typeof day.rest === 'boolean' && Array.isArray(day.items) &&
      day.items.length <= (day.rest ? 0 : day.limit ?? Infinity) && usedMinutes(day) <= (day.budget ?? 0) && day.items.every(item => {
        if (seen.has(itemKey(item))) return false
        seen.add(itemKey(item))
        return typeof item.seasonId === 'string' && typeof item.workId === 'string' && (item.source === null || typeof item.source === 'string') &&
          minutes(item.minutes) && positiveInt(item.no) && item.no > 0 && Object.hasOwn(plannerKinds, item.kind) &&
          typeof item.estimated === 'boolean' && typeof item.reason === 'string'
      }))
}

export function readPlannerDraft(storage: Pick<Storage, 'getItem'> = localStorage) {
  const raw = storage.getItem(key)
  let draft: PlannerDraft | null = null
  if (raw) {
    try {
      const result = JSON.parse(raw)
      if (validDraft(result)) draft = result
    } catch { /* 损坏草稿不参与排片，也不自行覆盖 */ }
  }
  return { draft, raw }
}

export function savePlannerDraft(draft: PlannerDraft | null, expected: string | null, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage) {
  if (storage.getItem(key) !== expected) throw new Error('本机草稿已变化，请重新预览后再确认。')
  if (!draft) storage.removeItem(key)
  else {
    if (!validDraft(draft)) throw new Error('当前日期或集数有冲突，请核对后再保存。')
    storage.setItem(key, JSON.stringify(draft))
  }
}
