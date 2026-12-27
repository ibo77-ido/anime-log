import { db } from '@/db'
import { assistantSeasonTitle } from '@/lib/assistant'
import { monthPlanTarget } from '@/lib/monthPlan'
import type { ProgressCompletion } from '@/lib/progress'
import type { ProgressLog, Season, SeasonRow, Work } from '@/types'

// 只保存核对所需的标识与版本，不把封面、分集表或整份番库放进检查点。
export type TaskRef = ReturnType<typeof monthPlanTarget> & { title: string }
export type TaskTarget = TaskRef & { version: string }
export function taskRef(row: SeasonRow): TaskRef {
  return { ...monthPlanTarget(row), title: assistantSeasonTitle(row) }
}

export function taskTarget({ season: s, work: w }: SeasonRow): TaskTarget {
  return { ...taskRef({ season: s, work: w, multi: true }), version: JSON.stringify([
    w.createdAt, w.updatedAt, w.restoredAt, w.title, w.type, s.updatedAt, s.restoredAt, s.progressAt,
    s.label, s.order, s.kind, s.sourceTypeLabel, s.totalEps, s.airedEps, s.watchedEps, s.status,
    s.prevStatus, s.startedAt, s.lastWatchedAt, s.finishedAt, s.resumeAt, s.resume, s.sourceLinkAt,
  ]) }
}

export function sameTarget(a: TaskTarget, b: TaskTarget) {
  return a.seasonId === b.seasonId && a.workId === b.workId && a.source === b.source && a.version === b.version
}

export async function readTarget(ref: TaskRef): Promise<SeasonRow | undefined> {
  const [season, work] = await Promise.all([db.seasons.get(ref.seasonId), db.works.get(ref.workId)])
  if (!season || !work || work.deletedAt != null || season.workId !== work.id) return
  const row = { season, work, multi: true }
  if (monthPlanTarget(row).source === ref.source) return row
}

export async function checkTarget(ref: TaskTarget) {
  const row = await readTarget(ref)
  if (!row || !sameTarget(taskTarget(row), ref)) throw new Error(`「${ref.title}」已变化，请重新核对。`)
  return row
}

export type RecordIntent = {
  mode: 'delta' | 'absolute' | 'finish'
  value?: number
  date: string
  backfill: boolean
}

export type RecordPreview = {
  from: number
  to: number
  complete: boolean
  next?: TaskTarget
  existing: string[]
  evidence: string
  at: number
}

export type TaskLine = {
  label: string
  ref?: TaskRef
  choices?: TaskRef[]
  intent?: RecordIntent
  target?: TaskTarget
  preview?: RecordPreview
  selected: boolean
  detail: string
  blocked?: string
  existing?: boolean
  receiptId?: string
  skipped?: boolean
}

export type AssistantTask = {
  id: string
  kind: 'month' | 'record'
  fromCollection?: string
  createdAt: number
  revision: number
  state: 'ready' | 'paused' | 'cancelled' | 'completed'
  reason?: string
  month?: string
  session: string
  command: { id: string; expiresAt: number }
  lines: TaskLine[]
}

export type ProgressBefore = Pick<Season, 'watchedEps' | 'status' | 'prevStatus' | 'startedAt' | 'lastWatchedAt' | 'finishedAt' | 'resume'>
export type RecordEffect = {
  target: TaskTarget
  before: ProgressBefore
  log?: ProgressLog
  completion?: ProgressCompletion
  linked?: { target: TaskTarget; before: ProgressBefore }
  message: string
}
export type MonthEffect = { month: string; added: TaskTarget[]; existing: TaskRef[] }
export type DateEffect = { target: TaskTarget; before: ProgressLog; after: ProgressLog }
export type MetadataEffect = { before: Work; after: Work }
