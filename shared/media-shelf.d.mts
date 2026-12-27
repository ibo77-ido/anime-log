import type { MediaKind } from './media-discovery.mjs'
import type { Destination } from '../src/lib/mediaLaunch'
import type { Position, ShelfRecord } from '../src/lib/mediaShelf'
export function bookmarkUrl(input: string): URL | null
export function officialUrl(item: Destination): string | null
export function blankPosition(kind: MediaKind): Position
export function checkedPosition(kind: MediaKind, p: Position): Position
export function checkedRecord(row: ShelfRecord): ShelfRecord
export function checkedShelf(value: unknown): ShelfRecord[]
export function mergeShelfRecord(local: ShelfRecord, incoming: ShelfRecord): ShelfRecord
export function projectShelf(current: ShelfRecord[], incoming: ShelfRecord[]): ShelfRecord[]
export function workSites(kind: MediaKind): Record<string, string>
export function userWorkLink(kind: MediaKind, input: string): (Destination & {origin: 'user'}) | null
