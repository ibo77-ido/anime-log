export type MediaKind = 'movie' | 'series' | 'variety' | 'documentary' | 'novel' | 'manga'
export type MediaSource = 'bgm' | 'iqiyi' | 'wikidata' | 'wikipedia' | 'weread' | 'wereadNovel' | 'openlibrary' | 'tvmaze'
export type MediaHit = {
  kind: MediaKind; source: MediaSource; sourceType: 'subject' | 'card' | 'item' | 'book' | 'work' | 'show'; reviewKind?: boolean; missingForm?: boolean; summary?: string; sourceId: string; title: string
  catalogRevision?: string
  year?: string; region?: string; author?: string; edition?: string; aliases?: string[]; originalTitle?: string
  pageUrl?: string; qidianId?: string; biliComicId?: string; qqComicId?: string; biliMediaId?: string; biliSeasonId?: string; platform?: string; level?: 'info' | 'work'
}
export type MediaResponse = { supplementFailed?: boolean; items: MediaHit[]; state: 'ok' | 'empty' | 'timeout' | 'blocked' | 'http' | 'invalid' | 'network' | 'unconfigured' }
export function bookSearchBase(kind: MediaKind, query: string): string
export function novelTitlePrefixes(kind: MediaKind, query: string): string[]
export function volumeIndexPrefixes(kind: MediaKind, query: string): string[]
export function mediaTitleKey(value: string): string
export const mediaKinds: MediaKind[]
export function bangumiBody(kind: MediaKind, query: string): {keyword: string; filter: {type: number[]; nsfw: boolean}}
export function hasEditionEvidence(hit: Pick<MediaHit, 'title' | 'originalTitle' | 'edition'>): boolean
export function mediaVersionConflict(hit: Pick<MediaHit, 'title' | 'originalTitle' | 'edition'>, query: string): string
export function mediaRef(item: MediaHit): string
export function rankMedia(items: MediaHit[], kind: MediaKind, query: string): MediaHit[]
export function mediaTerms(kind: MediaKind, query: string, local?: boolean): string[]
export function parseBangumiMedia(data: unknown, kind: MediaKind, query: string): MediaHit[]
export function parseIqiyiMedia(data: unknown, kind: MediaKind, query: string): MediaHit[]
export function requestMedia(kind: MediaKind, query: string, source: MediaSource | 'bgmMirror' | 'bgmBook' | 'bgmMirrorBook' | 'wikidataBili' | 'wikidataYear' | 'wikidataAuthor', signal: AbortSignal, request?: typeof fetch, agent?: string): Promise<MediaResponse>
