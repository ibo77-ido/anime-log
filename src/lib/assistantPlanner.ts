import { defaultRules, estimateFor, plannerPool, type PlannerCandidate, type PlannerKind, type PlannerLibrary, type PlannerRules } from './assistantPlannerData'
import { plannerRequest } from './assistantPlannerRequest'

export { isPlannerRequest, wantsCapacity } from './assistantPlannerRequest'

export interface PlannerItem {
  seasonId: string
  workId: string
  source: string | null
  kind: PlannerKind
  no: number
  minutes: number
  estimated: boolean
  reason: string
}
export interface PlannerDay {
  date: string
  budget: number | null
  limit: number | null
  rest: boolean
  locked: boolean
  items: PlannerItem[]
}
export interface PlannerDraft { days: PlannerDay[]; rules: PlannerRules }

export const usedMinutes = (day: PlannerDay) => day.items.reduce((sum, item) => sum + item.minutes, 0)
export const itemKey = (item: PlannerItem) => `${item.seasonId}:${item.no}`

function reason(c: PlannerCandidate, rules: PlannerRules) {
  if (rules.priority === 'month' && c.inPlan) return '本月计划'
  if (rules.priority === 'updates' && c.today) return '今日已更新'
  if (rules.priority === 'finish' && c.last === c.row.season.totalEps) return '本季已播完'
  if (rules.priority === 'latest') return '按已播进度衔接'
  if (rules.priority === 'variety') return '轮换季度'
  if (rules.origin && c.row.work.origin === rules.origin) return '产地偏好'
  return c.row.season.status === 'wish' ? '想看 · 已播' : '接着在追进度'
}

function allocate(days: PlannerDay[], editable: Set<string>, rules: PlannerRules, library: PlannerLibrary) {
  const pool = plannerPool(library, rules)
  const cursors = new Map(pool.map(c => [c.id, c.first]))
  // 不跨过后面已固定的集号。先走过固定日，再接着排，避免同一集出现两次或顺序倒置。
  const reserved = new Set(days.flatMap(d => d.items.map(itemKey)))
  let turn = 0
  for (const day of days) {
    for (const item of day.items) cursors.set(item.seasonId, Math.max(item.no + 1, cursors.get(item.seasonId) ?? 1))
    if (!editable.has(day.date) || day.rest || !day.budget || day.date < library.today) continue
    let free = day.budget - usedMinutes(day)
    while (free > 0 && day.items.length < (day.limit ?? Infinity)) {
      let pick: PlannerItem | undefined
      for (let i = 0; i < pool.length; i++) {
        const index = (turn + i) % pool.length
        const c = pool[index]
        const no = cursors.get(c.id)!
        if (no > c.last || reserved.has(`${c.id}:${no}`)) continue
        const actual = c.durations.get(no)
        const minutes = actual ?? estimateFor(c, rules)
        if (!minutes || minutes > free) continue
        pick = { seasonId: c.id, workId: c.row.work.id, source: c.source, kind: c.kind, no, minutes,
          estimated: !actual, reason: reason(c, rules) }
        cursors.set(c.id, no + 1)
        if (rules.priority === 'variety') turn = index + 1
        break
      }
      if (!pick) break
      day.items.push(pick)
      free -= pick.minutes
    }
  }
  return { days, rules }
}

/** 不监听数据变化重排。由组件在收到明确新条件或重排指令时调用。 */
export function revisePlanner(previous: PlannerDraft | null, text: string, library: PlannerLibrary, preferences: string[] = []) {
  const old = new Map(previous?.days.map(day => [day.date, day]))
  const edit = plannerRequest(text, [...old.keys()], previous?.rules ?? defaultRules(), library, preferences)
  const editable = new Set<string>()
  const dates = new Set(edit.dates)
  for (const day of old.values()) if (day.locked) dates.add(day.date)
  const budgets = new Set(previous?.days.map(d => d.budget))
  const commonBudget = budgets.size === 1 ? [...budgets][0] : null
  const days = [...dates].sort().map(date => {
    const before = old.get(date)
    const patch = edit.patches.get(date)
    if (before && (!edit.affected.has(date) || (before.locked && patch?.locked !== false) || date < library.today)) return before
    const day: PlannerDay = { date, budget: commonBudget, limit: null, rest: false, locked: false, items: [], ...before, ...patch }
    if (before && patch?.locked && Object.keys(patch).length === 1) return day
    if (before && !edit.replan && !edit.rulesChanged && edit.sameRange) {
      if (patch?.locked != null && Object.keys(patch).length === 1) return day
      // “周五只留一集”保留周五原来的第一集，不把周三刚空出来的一集挪过去。
      if (day.rest || ((day.budget ?? 0) <= (before.budget ?? 0) && (day.limit ?? Infinity) <= (before.limit ?? Infinity) && !before.rest)) {
        let free = day.rest ? 0 : day.budget ?? 0
        day.items = before.items.slice(0, day.limit ?? before.items.length).filter(item => (free -= item.minutes) >= 0)
        return day
      }
    }
    day.items = []
    editable.add(date)
    return day
  })
  return allocate(days, editable, edit.rules, library)
}

export function changePlannerRules(draft: PlannerDraft, rules: PlannerRules, library: PlannerLibrary) {
  const editable = new Set<string>()
  const days = draft.days.map(day => {
    if (day.locked || day.date < library.today) return day
    editable.add(day.date)
    return { ...day, items: [] }
  })
  return allocate(days, editable, rules, library)
}

export function plannerDiff(before: PlannerDraft | null, after: PlannerDraft) {
  const prior = new Map(before?.days.map(d => [d.date, d]))
  const next = new Map(after.days.map(d => [d.date, d]))
  const changes = [...new Set([...prior.keys(), ...next.keys()])].sort().flatMap(date => {
    const from = prior.get(date), to = next.get(date)
    return JSON.stringify(from) === JSON.stringify(to) ? [] : [{ date, from, to }]
  })
  return { changes, rulesChanged: JSON.stringify(before?.rules) !== JSON.stringify(after.rules) }
}
