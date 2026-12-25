import type { ActionCandidate, ActionDefinition } from './assistant-catalog.mjs'
import type { WorkTarget } from './assistant-contracts.mjs'

export const WATCH_DATE_CONTRACT: 'local-watch-v1'
export function negotiateWatchDateAction(call: ActionCandidate, peerContract?: unknown): ActionCandidate

export type CollectionEntry = { title: string; status: 'wish' | 'watching' | 'done' | 'dropped' | null; watched: number | null }
export const findWorks: ActionDefinition<{ works: { title: string }[] }, 'find_works'>
export const collectWorks: ActionDefinition<{ works: CollectionEntry[] }, 'collect_works'>
export type Feature = 'import' | 'manual_create' | 'library' | 'history' | 'stats' | 'doctor' | 'trash' | 'move_send' | 'move_receive' | 'backup' | 'export' | 'pair' | 'sync' | 'refresh' | 'settings' | 'shortcuts' | 'theme' | 'import_settings' | 'assistant_settings' | 'calendar' | 'month_plan' | 'draw' | 'draw_one' | 'popular' | 'discovery'
export type Editor = 'metadata' | 'history_date' | 'season_order' | 'split' | 'source' | 'refresh' | 'delete' | 'related' | 'calendar_follow'
export type BatchOperation = 'status' | 'progress' | 'total' | 'type' | 'region' | 'merge' | 'delete'
type Status = NonNullable<CollectionEntry['status']>
export type WorkEdit = WorkTarget & { operation: 'absolute_progress' | 'status' | 'resume' | 'total' | 'pin' | 'rename_season' | 'season_position' | 'remove_month_plan'; value: number | null; status: Status | null; text: string | null; date: string | null; seconds: number | null; pin: 'on' | 'off' | null }
export const inspectWork: ActionDefinition<WorkTarget & { operation: 'detail' | 'history' | 'related' }, 'inspect_work'>
export const editWork: ActionDefinition<WorkEdit, 'edit_work'>
export const openFeature: ActionDefinition<{ feature: Feature; date: string | null }, 'open_feature'>
export const openWorkEditor: ActionDefinition<WorkTarget & { editor: Editor }, 'open_work_editor'>
export const selectLibraryBatch: ActionDefinition<{ operation: BatchOperation; works: WorkTarget[]; status: Status | null; type: string | null; region: string | null }, 'select_library_batch'>
export const appSummary: ActionDefinition<{ section: 'viewing' | 'library' | 'sync'; month: string | null }, 'app_summary'>
export const manualEntry: ActionDefinition<{ title: string }, 'manual_entry'>
export type WorkflowSource = 'bili' | 'bgm' | 'iqiyi' | 'tencent' | 'youku'
export type DataFlow = 'export_json' | 'export_csv' | 'sync_now' | 'sync_setup' | 'pair_create' | 'pair_join' | 'bili_login' | 'refresh_all' | 'region_fill' | 'region_review'
export type AuditFlow = 'fix_all' | 'merge' | 'dupSeason' | 'twins' | 'dupes' | 'extras' | 'cross' | 'relink' | 'over' | 'doneShort' | 'seasonOrder' | 'badEpNo' | 'rescue'
export type QueueOp = 'calendar_add' | 'calendar_remove' | 'draw_add' | 'draw_remove' | 'draw_one' | 'draw_reset'
export type PreferenceEdit = { operation: 'theme' | 'source_order' | 'reset_source_order'; mode: 'light' | 'dark' | 'auto' | null; source: WorkflowSource | null; rank: number | null }
export const dataWorkflow: ActionDefinition<{ operation: DataFlow }, 'data_workflow'>
export const auditWorkflow: ActionDefinition<{ issue: AuditFlow }, 'audit_workflow'>
export const trashWorkflow: ActionDefinition<WorkTarget & { operation: 'restore' | 'purge'; scope: 'work' | 'season' | null }, 'trash_workflow'>
export const sourceWorkflow: ActionDefinition<WorkTarget & { operation: 'compare' | 'link' | 'switch'; source: WorkflowSource | null; keyword: string | null }, 'source_workflow'>
export const unlinkSource: ActionDefinition<WorkTarget & { source: WorkflowSource | null; linkTitle: string | null }, 'unlink_source'>
export const editWatchDate: ActionDefinition<WorkTarget & { previous: string | null; episode: number | null; next: string }, 'edit_watch_date'>
export const setPreference: ActionDefinition<PreferenceEdit, 'set_preference'>
export const manageQueue: ActionDefinition<{ operation: QueueOp; title: string | null; season: number | null }, 'manage_queue'>
export type ShortcutControl = 'watching' | 'wish' | 'library' | 'done' | 'dropped' | 'help' | 'search' | 'previous' | 'next' | 'open' | 'increment' | 'decrement' | 'pick' | 'selectAll' | 'reset'
export const shortcutWorkflow: ActionDefinition<{ control: ShortcutControl }, 'shortcut_workflow'>
export type MetadataEdit = WorkTarget & { field: 'title' | 'original' | 'aliases' | 'type' | 'origin'; value: string | null }
export const editMetadata: ActionDefinition<MetadataEdit, 'edit_metadata'>
export type BatchValue = { mode: 'status'; value: Status } | { mode: 'type'; value: 'tv' | 'movie' | 'ova' | 'short' | 'comic' | 'other' } | { mode: 'region'; value: 'cn' | 'jp' | 'other' | null } | { mode: 'progress' | 'total'; value: number }
export type BatchTargets = { operation: BatchOperation; works: WorkTarget[]; status: Status | null; type: string | null; region: string | null }
export const applyLibraryBatch: ActionDefinition<BatchTargets & { change: string | null; count: number | null }, 'apply_library_batch'>
export const filterLibrary: ActionDefinition<{ title: string | null; season: number | null; year: number | null; source: WorkflowSource | null; status: Status | null }, 'filter_library'>
export const appSequence: ActionDefinition<{ steps: ActionCandidate[] }, 'app_sequence'>
export const appActions: readonly ActionDefinition[]
export const externalAppActions: ReadonlySet<string>
export const localAppSequence: typeof appSequence
export function isExternalAppCall(call: ActionCandidate): boolean
