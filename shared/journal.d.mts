import type { Journal } from '../src/lib/r7'
export const journalKeys: readonly (keyof Journal)[]
export function checkedJournal(input: unknown): Journal
export function mergeJournal(current: Journal | undefined, incoming: Journal): Journal
export function hasJournal(value?: Journal): boolean
export function validJournalVersion(snapshot: unknown): boolean
