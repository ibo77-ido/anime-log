import type { BgmCalendarDay, BgmCard } from '@/lib/bgmDiscover'
import { primarySourceKey } from '@/lib/source'
import type { BiliItem, SeasonRow } from '@/types'

export function bangumiOwners(rows: SeasonRow[]) {
  const owners = new Map<string, SeasonRow | null>()
  for (const row of rows) {
    const primary = primarySourceKey(row.season)
    const keys = new Set(row.season.sourceLinks?.filter((link) => link.start === undefined && link.end === undefined).map((link) => link.key))
    if (primary) keys.add(primary)
    for (const key of keys) {
      if (!key.startsWith('bgm:')) continue
      owners.set(key, owners.has(key) ? null : row)
    }
  }
  return owners
}

export function popularAiring(days: BgmCalendarDay[]) {
  return days.flatMap(({ items }) => items)
    .filter((card) => (card.watching ?? 0) > 0)
    .sort((a, b) => (b.watching ?? 0) - (a.watching ?? 0) || a.id - b.id)[0]
}

export function popularAsItem(card: BgmCard): BiliItem {
  const platform = card.platform ?? null
  const type = /剧场版|劇場版|电影|movie/i.test(platform ?? '') ? 'movie' : /^ova$/i.test(platform ?? '') ? 'ova' : 'tv'
  return { title: card.title, source: 'bgm', seasonId: card.id, type, sourceTypeLabel: platform,
    cover: card.cover, totalEps: card.totalEps, airedEps: null, yearSeason: card.date, indexShow: '', styles: '' }
}

export function bangumiCandidate(card: BgmCard): BiliItem {
  return { ...popularAsItem(card), yearSeason: card.date?.slice(0, 4) ?? null, tags: card.tags }
}

export interface DrawPool {
  selected: string[]
  drawn: string[]
  last: string | null
  temporary: BgmCard[]
}

export const POOL_KEY = 'anime-log-watch-draw'

export function readDrawPool(): DrawPool {
  const empty = { selected: [], drawn: [], last: null, temporary: [] }
  try {
    const saved = JSON.parse(localStorage.getItem(POOL_KEY) ?? 'null')
    if (!saved) return empty
    const strings = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
    return {
      selected: strings(saved.selected), drawn: strings(saved.drawn), last: typeof saved.last === 'string' ? saved.last : null,
      temporary: Array.isArray(saved.temporary) ? saved.temporary.filter((card: Partial<BgmCard> | null) => Number.isSafeInteger(card?.id) && typeof card?.title === 'string') : [],
    }
  } catch {
    return empty
  }
}

export function nextDraw<T extends { aliases: string[] }>(cards: readonly T[], drawn: readonly string[], roll = Math.random()): T | undefined {
  const remaining = cards.filter((card) => !card.aliases.some((key) => drawn.includes(key)))
  return remaining[Math.floor(roll * remaining.length)]
}
