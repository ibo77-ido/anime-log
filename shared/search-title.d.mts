export function literalTitle(title: string): string
export function searchTitleKey(title: string): string
export function titleMatchGrade(query: string, item: { title: string; searchAliases?: string[] }): number
export function catalogAliasMatches(query: string, item: { catalogAliases?: string[] }): boolean
export function matchesTitleSubtitle(query: string, title: string): boolean
export function matchesTitleCode(query: string, item: { title: string; catalogAliases?: string[] }): boolean
export function knownBilingualTitle(query: string, item: { title: string; catalogAliases?: string[] }): boolean
export function readCatalogAliases(infobox: unknown): string[]
export function oneTitleEdit(a: string, b: string): boolean
