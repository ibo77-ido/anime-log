import type { ActionDefinition } from './assistant-catalog.mjs'

export type WorkTarget = { title: string; season: number | null }
export type ProgressArgs = WorkTarget & { delta: number }
export type ScheduleSettingArgs = WorkTarget & { weekday: number | null }
export type ScheduleArgs = Omit<WorkTarget, 'title'> & {
  title: string | null
  weekday: number | null
  when: 'today' | 'tomorrow' | 'week' | null
  scope: 'mine' | 'platform'
}
export const search: ActionDefinition<WorkTarget, 'search'>
export const progress: ActionDefinition<ProgressArgs, 'progress'>
export const schedule: ActionDefinition<ScheduleArgs, 'schedule'>
export const setSchedule: ActionDefinition<ScheduleSettingArgs, 'setSchedule'>
export const recommend: ActionDefinition<Record<string, never>, 'recommend'>
export const unknown: ActionDefinition<Record<string, never>, 'unknown'>
export type WatchArrangementArgs = {
  weekday: number | null
  when: 'today' | 'tomorrow' | null
  minutes: number | null
  priority: 'monthPlan' | 'updates'
}
export const watchArrangement: ActionDefinition<WatchArrangementArgs, 'watchArrangement'>
export const readMonthPlan: ActionDefinition<Record<string, never>, 'readMonthPlan'>
export const addMonthPlan: ActionDefinition<WorkTarget, 'addMonthPlan'>
export const definitions: readonly (typeof search | typeof progress | typeof schedule | typeof setSchedule | typeof recommend | typeof watchArrangement | typeof readMonthPlan | typeof addMonthPlan | typeof unknown)[]
