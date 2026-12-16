import type { ActionDefinition } from './assistant-catalog.mjs'
import type { ScheduleArgs } from './assistant-contracts.mjs'
export type ResearchFact = { title: string; detail: string; url?: string; subject?: number; episode?: number; receipt?: string }
export type DialogueEvidence = ResearchFact & { id: string; tool: string }
export type DialogueTurn = { question: string; answer: string; private: boolean; userTitles?: string[] }
export type ToolObservation = {
  tool: string; scope: 'public' | 'private'; note?: string; lookup?: string; facts: Omit<DialogueEvidence, 'tool'>[]
}
export const catalogTool: ActionDefinition<{ keyword: string }, 'catalog'>
export const browseTool: ActionDefinition<{ tags: string }, 'browse'>
export const directoryIds: ReadonlySet<string>
export const episodesTool: ActionDefinition<{ subject: number; offset: number; clues: string | null }, 'episodes'>
export const webTool: ActionDefinition<{ query: string }, 'web'>
export const libraryTool: ActionDefinition<{ title: string | null; status: 'wish' | 'watching' | 'done' | 'dropped' | null; view: 'titles' | 'progress' }, 'library'>
export function directoryRefs(input: string): string[]
export const compareLibraryTool: ActionDefinition<{ sources: string; status: 'wish' | 'watching' | 'done' | 'dropped' | null }, 'compare_library'>
export const monthTool: ActionDefinition<Record<string, never>, 'month_plan'>
export const airingTool: ActionDefinition<ScheduleArgs, 'airing'>
export const researchTools: readonly Pick<ActionDefinition, 'id' | 'effect' | 'description' | 'examples'>[]
export const localTools: readonly Pick<ActionDefinition, 'id' | 'effect' | 'description' | 'examples'>[]
export const maxDialogueTools: number
