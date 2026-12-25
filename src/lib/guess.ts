import type { MediaType } from '@/types'
import { normalizeTitle, solidChars } from '@/lib/text'

export interface GuessResult {
  totalEps: number | null
  type: MediaType
  /** 是否是猜的（false 表示从名字里明确读出来的） */
  guessed: boolean
}

const MOVIE_RE = /剧场版|电影|劇場版|the movie/i
const OVA_RE = /\bOVA\b|\bOAD\b|番外篇/i
const SHORT_RE = /泡面番|短篇|迷你动画/i

export { readSeasonNo } from '@/lib/searchScope'

/**
 * 剥掉季数标记，用于多季归组。
 * 收尾的「去标点」交给 text.ts 的 solidChars——
 * 这里原来又抄了一张标点表，漏掉的符号（比如 × 、／）会让同系列的两季分到不同组。
 */
export function stripSeasonMark(title: string): string {
  const stripped = normalizeTitle(title)
    .replace(/第\s*[一二三四五六七八九十\d]+\s*[季期部]/g, ' ')
    .replace(/season\s*\d+/gi, ' ')
    .replace(/\bS\d+\b/gi, ' ')
    .replace(/剧场版|劇場版|电影版/g, ' ')
    .replace(/\b(OVA|OAD)\b/gi, ' ')
  return solidChars(stripped)
}

/**
 * 猜总集数。优先级：
 * 1. 名字里明确是剧场版 → 1
 * 2. 名字里是 OVA/OAD → 2
 * 3. 泡面番 → 12
 * 4. 兜底 12
 */
export function guessMeta(title: string): GuessResult {
  if (MOVIE_RE.test(title)) return { totalEps: 1, type: 'movie', guessed: true }
  if (OVA_RE.test(title)) return { totalEps: 2, type: 'ova', guessed: true }
  if (SHORT_RE.test(title)) return { totalEps: 12, type: 'short', guessed: true }
  return { totalEps: 12, type: 'tv', guessed: true }
}
