import { db } from '@/db'
import { keepKnownEpisodes } from '@/lib/enrich'
import { searchFallback } from '@/lib/query'
import { detailPath, externalPage, sameSourceItem, sourceIdOf } from '@/lib/source'
import type { EpisodeMeta, Region, Season } from '@/types'

type Detail = {
  ok?: boolean
  seasonId?: number
  cover?: string | null
  sourceTypeLabel?: string | null
  episodes?: EpisodeMeta[]
  totalEps?: number | null
  airedEps?: number | null
  finished?: boolean
  region?: Region | null
}

export function canRefreshLinkedSeason(s: Season, title?: string): boolean {
  return sourceIdOf(s) != null && (detailPath(s) != null || (s.source === 'iqiyi' && !!title?.trim()))
}

export function shouldPollSeasonDetails(s: Season, title?: string): boolean {
  return s.status === 'watching' && canRefreshLinkedSeason(s, title) && needsSeasonDetails(s)
}

export async function refreshLinkedSeason(s: Season, workTitle?: string, signal?: AbortSignal): Promise<{
  aired: number | null; hasEpisodes: boolean; region?: Region | null
} | null> {
  const id = sourceIdOf(s)
  if (id == null) return null
  let pageUrl = s.pageUrl
  let path = detailPath(s)
  try {
    if (!path && s.source === 'iqiyi' && workTitle) {
      const { items } = await searchFallback('/api/iqiyi/search', workTitle, signal)
      const found = items.find((it) => sameSourceItem(s, it) && externalPage(it.pageUrl))
      pageUrl = found?.pageUrl
      path = found ? detailPath({ ...s, pageUrl }) : null
    }
    if (!path) return null
    if (path.startsWith('/api/iqiyi/show?') && workTitle) path += `&kw=${encodeURIComponent(workTitle)}`
    const timeout = AbortSignal.timeout(18000)
    const response = await fetch(path, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    if (!response.ok) return null
    const json: Detail = await response.json()
    signal?.throwIfAborted()
    if (!json?.ok || (json.seasonId != null && json.seasonId !== id) ||
        (s.source === 'iqiyi' && !Array.isArray(json.episodes))) return null

    return await db.transaction('rw', db.seasons, async () => {
      const current = await db.seasons.get(s.id)
      if (!current || !sameSourceItem(current, { source: s.source, seasonId: id }) || current.pageUrl !== s.pageUrl) return null
      const total = json.totalEps ?? null
      const adopt = current.totalEpsManual === false || (current.totalEpsManual == null && current.totalEps == null)
      const patch: Partial<Season> = {
        airedEps: json.airedEps ?? current.airedEps ?? null,
        episodes: keepKnownEpisodes(current.episodes, json.episodes),
        coverUrl: json.cover ?? current.coverUrl ?? null,
        pageUrl: pageUrl ?? current.pageUrl,
        sourceTypeLabel: json.sourceTypeLabel ?? current.sourceTypeLabel,
        sourceTotalEps: json.totalEps === undefined ? current.sourceTotalEps : total,
      }
      if (adopt && total != null && total >= current.watchedEps && !current.sourceLinks?.some(link => (link.end ?? 0) > total)) {
        patch.totalEps = total
        patch.totalEpsManual = false
      } else if (adopt && total == null && (json.finished === false || (s.source === 'iqiyi' && json.totalEps !== undefined))) {
        patch.totalEps = null
      }
      const now = Date.now()
      if (Object.entries(patch).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(current[k as keyof Season]))) {
        patch.updatedAt = now
        patch.progressAt = current.progressAt ?? current.updatedAt
      }
      await db.seasons.update(s.id, { ...patch, syncedAt: now })
      return { aired: patch.airedEps ?? null, hasEpisodes: !!json.episodes?.length, region: json.region }
    })
  } catch {
    return null
  }
}

/**
 * 该不该向数据源重新问一次这一季的资料。
 *
 * 在追的季更新得快：10 分钟就算旧了，打开详情、后台轮询才有机会把
 * 「已更新 50 集」推到 51。已完结/弃番没有新集，6 小时一次足够。
 */
export function needsSeasonDetails(s: Season): boolean {
  if (sourceIdOf(s) == null) return false
  const ttl = s.status === 'watching' ? 10 * 60_000 : 6 * 3600_000
  return !s.syncedAt || Date.now() - s.syncedAt >= ttl
}

export async function adoptSourceTotal(seasonId: string): Promise<number | null> {
  return db.transaction('rw', db.seasons, async () => {
    const s = await db.seasons.get(seasonId)
    const total = s?.sourceTotalEps
    if (!s || total == null || total < s.watchedEps || s.sourceLinks?.some(link => (link.end ?? 0) > total)) return null
    await db.seasons.update(seasonId, {
      totalEps: total, totalEpsManual: false, updatedAt: Date.now(), progressAt: s.progressAt ?? s.updatedAt,
    })
    return total
  })
}
