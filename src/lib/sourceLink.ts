import type { Season } from '@/types'

/** 同设备再次操作同一个键时，即使同毫秒或时钟回拨也要严格更新。 */
export function nextSourceLinkAt(season: Season, now: number, ...keys: string[]): number {
  return Math.max(now, season.updatedAt + 1, ...keys.map(key => (season.sourceLinkAt?.[key] ?? 0) + 1))
}
