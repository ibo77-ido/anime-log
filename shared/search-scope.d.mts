export interface SearchScope {
  season: number | null
  part: string | null
  base: string
}

export function readSeasonNo(title: string): number | null
export function seasonQuery(title: string): string
export function withoutSearchScope(title: string): string
export function searchScope(title: string): SearchScope
export function searchItemScope(item: { title: string; originalTitle?: string; catalogAliases?: readonly string[] }): SearchScope
export function scopeRelation(query: SearchScope, candidate: SearchScope): 'conflict' | 'confirmed' | 'unknown'
export function sameSearchScope(query: SearchScope, candidate: SearchScope): boolean
export function isUnrequestedPart(query: SearchScope, candidate: SearchScope): boolean
export function matchesScopedTitle(query: SearchScope, candidate: SearchScope, aliases?: readonly string[], originalTitle?: string): boolean
