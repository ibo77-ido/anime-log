import { createContext } from 'react'
import type { SeasonRow } from '@/types'
import { primarySourceKey } from './source'

export type PageScope = {
  label: string
  ids: string[]
  kind: 'all' | 'list' | 'selection' | 'season' | 'calendar' | 'public' | 'native'
  date?: string
  candidates?: { id: number; title: string }[]
  filters?: string
}
export type ScopeSnapshot = PageScope & { at: number; versions: string[]; zone: string }
export type AssistantEntry = { scope?: PageScope; direct: boolean; modal: boolean }
export const AskContext = createContext<(scope: PageScope, modal: boolean) => void>(() => {})
export const rowVersion = ({work,season}:SeasonRow) => JSON.stringify([work.id, primarySourceKey(season),work.updatedAt,season.updatedAt,season.progressAt,season.resumeAt,season.airingWeekdayAt])
export function scopeRows(scope: PageScope, rows: SeasonRow[]) {
  const index = new Map(rows.filter(row => !row.work.deletedAt && row.season.workId === row.work.id).map(row => [row.season.id,row]))
  return Array.from(new Set(scope.ids)).flatMap(id => index.get(id) ?? [])
}
export function snapshotScope(scope: PageScope, rows: SeasonRow[]):ScopeSnapshot {
  const index = new Map(rows.map(row => [row.season.id,rowVersion(row)]))
  return { ...scope, at:Date.now(), zone:Intl.DateTimeFormat().resolvedOptions().timeZone, versions:scope.ids.map(id => index.get(id) ?? '') }
}
export function checkScope(scope: ScopeSnapshot, rows: SeasonRow[]) {
  const index = new Map(rows.map(row => [row.season.id,row]))
  return scope.ids.filter((id,i) => {
    const row = index.get(id)
    return !row || row.work.deletedAt || row.season.workId !== row.work.id || rowVersion(row) !== scope.versions[i]
  })
}
export function inPublicScope(scope:PageScope, rows:SeasonRow[]) {
  const ids = new Set(scope.candidates?.map(item => `bgm:${item.id}`))
  return rows.filter(({season}) => ids.has(primarySourceKey(season) ?? '') || season.sourceLinks?.some(link => link.start == null && link.end == null && ids.has(link.key)))
}
export function assistantLayout(width:number, page:string, detail:boolean, modal=false) {
  if (width <= 650) return 'phone'
  if (modal || width < (page === 'home' ? 940 : page === 'weekly' ? 1156 : 1116)) return 'drawer'
  if (page === 'home' && detail && width >= 1440) return 'triple'
  return 'dock'
}
