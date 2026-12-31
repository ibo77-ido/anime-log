import type { MediaKind } from '../../shared/media-discovery.mjs'
import type { Position, ShelfRecord } from './mediaShelf'
import type { BiliItem, SeasonRow } from '@/types'

export type Area = 'home' | 'discover' | 'weekly' | 'trail'
export type Category = 'all' | 'anime' | 'screen' | 'novel' | 'manga'
export const categories = { all: '全部', anime: '动画', screen: '影视', novel: '小说', manga: '漫画' } as const
export function categoryOf(kind: MediaKind | 'anime'): Exclude<Category, 'all'> {
  return kind === 'anime' || kind === 'novel' || kind === 'manga' ? kind : 'screen'
}
export type LocalKey = `season:${string}` | `record:${string}` | `work:${string}`
export type NodeKey = LocalKey | `bgm:${number}`
export interface WorkNode {
  id: NodeKey; title: string; edition: string; media: string; year: string; cover?: string
  category: Exclude<Category, 'all'> | 'book'; bgmId?: number; position: string; touchedAt?: number
  collected: boolean; started: boolean; done: boolean; level: 'season' | 'record' | 'work' | 'external'
}
export type EdgeKind = 'sequel' | 'adaptation' | 'part' | 'edition' | 'side' | 'prequel' | 'recap' | 'remake' | 'personal'
export type EdgeStatus = 'confirmed' | 'candidate' | 'conflict' | 'expired' | 'ignored'
export interface Edge {
  id: string; from: NodeKey; to: NodeKey; kind: EdgeKind; status: EdgeStatus
  source: 'user' | 'library' | 'bgm'; evidence: string; updatedAt: number; expiresAt?: number
  scope?: string; deletedAt?: number
}
export interface Network { nodes: WorkNode[]; edges: Edge[]; notice?: string }
export type Lens = 'all' | 'order' | 'adaptations' | 'timeline' | 'trail'
export interface GraphProps extends Network {
  root: LocalKey; onClose: () => void; onOpen: (id: LocalKey) => void; onDiscover: (query: string, category: Category) => void
  onSave: (edge: Edge) => Promise<void>; onLookup: (id: number, signal: AbortSignal) => Promise<string>
}
export interface LibraryProps {
  onScope?: (keys: LocalKey[]) => void
  rows: SeasonRow[]; shelf: ShelfRecord[]; category: Category; onOpen: (id: LocalKey) => void
  onDiscover: (query: string, category: Category) => void; onAdd: (kind: MediaKind, query: string) => void
  onBump: (seasonId: string) => void
}
export interface RecordToolsProps { row: ShelfRecord; onOpen: (id: LocalKey) => void; onGraph: (id: LocalKey) => void; onPlan: (id: LocalKey) => void; onAsk: (id: LocalKey) => void }
export interface DiscoveryProps {
  request?: number
  category: Category; query: string; rows: SeasonRow[]; shelf: ShelfRecord[]; mediaLab: boolean
  onOpen: (id: LocalKey) => void; onBangumi: () => void; onAnime: (query: string) => void
  onPlan: (id: LocalKey) => void; onCollect: (item: BiliItem, onCreated: (id: string) => void) => void
  onSearch: (kind: MediaKind, query: string) => void; onCategory: (category: Category) => void
}
export interface RecordEvent {
  id: string; recordId: string; before: Position; after: Position; occurredAt: number; recordedAt?: number; updatedAt: number; undoOf?: string; deletedAt?: number
}
export interface PersonalPlan { id: string; target: LocalKey; day: string; updatedAt: number; deletedAt?: number }
export interface RecordState {
  id: string
  intent: 'none' | 'wish' | 'doing' | 'done' | 'hold' | 'drop'
  release: 'unknown' | 'upcoming' | 'ongoing' | 'finished'
  updatedAt: number
}
export interface Journal {
  relations: Edge[]
  recordEvents: RecordEvent[]
  recordStates: RecordState[]
  personalPlans: PersonalPlan[]
}
