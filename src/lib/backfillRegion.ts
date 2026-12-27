import { db } from '@/db'
import { iqiyiPageUrl, sourceIdOf, sourceOf, tencentCidOf } from '@/lib/source'
import { searchSource } from '@/lib/query'
import { releaseYear } from '@/lib/searchScope'
import type { Region, Season, Work } from '@/types'
import { literalTitle } from '../../shared/search-title.mjs'

const BILI_GAP = 260
const BGM_BATCH = 60
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface RegionSuggestion {
  work: Work
  region: Region
  evidence: string
}

export interface BackfillResult {
  total: number
  filled: number
  suggestions: RegionSuggestion[]
  unknown: number
  skipped: number
  failed: number
  aborted: boolean
  byRegion: Record<Region, number>
}

/** 自动补全不抢「最近」排序，也不覆盖任何人工标注。 */
export async function saveAutoRegion(workId: string, region: Region): Promise<boolean> {
  return db.transaction('rw', db.works, async () => {
    const work = await db.works.get(workId)
    if (!work || work.deletedAt || work.origin || work.originManual) return false
    await db.works.update(workId, { origin: region, originAt: Date.now() })
    return true
  })
}

/** 只补产地，不借搜索结果换源。外站条目须完整同名且有相同年份或原名佐证。 */
async function findRegion(work: Work, signal: AbortSignal): Promise<Region | null> {
  const result = await searchSource('bgm', work.title, signal, { singleRequest: true })
  if (result.error) throw new Error(result.error)
  const title = literalTitle(work.title)
  const original = literalTitle(work.titleOriginal ?? '')
  const year = work.yearSeason?.match(/^\d{4}/)?.[0]
  const candidates = result.items.filter((item) => literalTitle(item.title) === title && item.type === work.type &&
    (!year || releaseYear(item) === year) &&
    (original && original !== title && item.originalTitle ? literalTitle(item.originalTitle) === original : !!year))
  return candidates.length === 1 ? candidates[0].region ?? null : null
}

export async function backfillRegion(
  onProgress?: (done: number, total: number) => void,
  signal: AbortSignal = new AbortController().signal,
  mode: 'auto' | 'fill' | 'review' = 'auto',
): Promise<BackfillResult> {
  const review = mode === 'review'
  const works = (await db.works.toArray()).filter((w) => !w.deletedAt && !w.originManual && (mode !== 'auto' || !w.skipAutoLookup) && (review || !w.origin))
  const total = works.length
  const out: BackfillResult = {
    total, filled: 0, suggestions: [], unknown: 0, skipped: 0, failed: 0, aborted: false,
    byRegion: { cn: 0, jp: 0, other: 0 },
  }
  if (!total) return out

  const byWork = new Map<string, Season[]>(works.map(({ id }) => [id, []]))
  for (const season of await db.seasons.toArray()) byWork.get(season.workId)?.push(season)

  // 正片与剧场版/番外可能来自不同地区。只有没有正片的作品才按番外核对。
  for (const [id, seasons] of byWork) {
    const main = seasons.filter((s) => s.kind !== 'extra')
    if (main.length) byWork.set(id, main)
  }
  const bgmIds = [...new Set([...byWork.values()].flatMap((ss) => ss.flatMap((s) => {
    const id = sourceIdOf(s)
    return sourceOf(s) === 'bgm' && id != null ? [id] : []
  })))]
  const bgm = new Map<number, Region | null>()
  const failedBgm = new Set<number>()
  for (let i = 0; i < bgmIds.length && !signal.aborted; i += BGM_BATCH) {
    const batch = bgmIds.slice(i, i + BGM_BATCH)
    try {
      const r = await fetch(`/api/bgm/tags?ids=${batch.join(',')}`, { signal })
      const j = await r.json()
      if (!r.ok || !j?.ok) throw new Error('接口没返回 ok')
      for (const id of batch) bgm.set(id, j.regions?.[id] ?? null)
      for (const id of j.failed ?? []) failedBgm.add(id)
    } catch {
      for (const id of batch) failedBgm.add(id)
    }
  }

  const bili = new Map<number, Region | null>()
  const failedBili = new Set<number>()
  const loadBili = async (id: number) => {
    if (bili.has(id) || failedBili.has(id) || signal.aborted) return
    try {
      if (bili.size || failedBili.size) await sleep(BILI_GAP)
      const r = await fetch(`/api/bili/season?id=${id}`, { signal })
      const j = await r.json()
      if (!r.ok || !j?.ok || (j.seasonId != null && Number(j.seasonId) !== id)) throw new Error('条目核对失败')
      bili.set(id, j.region ?? null)
    } catch { failedBili.add(id) }
  }

  const external = new Map<string, Awaited<ReturnType<typeof searchSource>>>()
  let done = 0
  for (const work of works) {
    if (signal.aborted) break
    const seasons = byWork.get(work.id) ?? []
    let failed = false
    let queried = false
    const votes = new Set<Region>()
    const labels = new Set<string>()
    for (const season of seasons) {
      const source = sourceOf(season), id = sourceIdOf(season)
      if (signal.aborted || votes.size > 1) break
      if (id == null) continue
      if (source === 'iqiyi') {
        // 聚合来源也包含腾讯、优酷；只接有地区字段且能确认原专辑的平台。
        const cid = tencentCidOf(season.pageUrl)
        const platform = cid ? 'tencent' : iqiyiPageUrl(season.pageUrl) ? 'iqiyi' : null
        if (mode === 'auto' || !platform) continue
        queried = true
        const title = work.title
        try {
          const key = `${platform}:${title}`
          const result = external.get(key) ?? await searchSource(platform, title, signal, { singleRequest: true })
          external.set(key, result)
          if (result.error) failed = true
          for (const hit of result.items) {
            const sameAlbum = cid ? tencentCidOf(hit.pageUrl) === cid
              : hit.seasonId === id && iqiyiPageUrl(hit.pageUrl)
            if (!sameAlbum || !hit.region) continue
            labels.add(cid ? '腾讯视频' : '爱奇艺')
            votes.add(hit.region)
          }
        } catch { failed = true }
      } else {
        queried = true
        if (source === 'bili') await loadBili(id)
        const vote = (source === 'bili' ? bili : bgm).get(id)
        if ((source === 'bili' ? failedBili : failedBgm).has(id)) failed = true
        if (vote !== 'cn' && vote !== 'jp' && vote !== 'other') continue
        labels.add(source === 'bili' ? 'B 站' : 'Bangumi')
        votes.add(vote)
      }
    }
    const conflict = votes.size > 1
    let region: Region | null = votes.size === 1 ? [...votes][0] : null
    let evidence = `${[...labels].join(' / ')} 原条目`
    // 已绑定的 Bangumi 同条目优先，不拿另外一个同名条目替代它。
    const hasBgm = seasons.some((s) => sourceOf(s) === 'bgm' && sourceIdOf(s) != null)
    if (!region && !conflict && !hasBgm && mode !== 'auto' && !signal.aborted && (work.yearSeason || work.titleOriginal)) {
      queried = true
      try {
        region = await findRegion(work, signal)
        evidence = 'Bangumi 同名、类型及年份或原名核对'
      } catch { failed = true }
    }
    if (signal.aborted) break
    if (!conflict && (!review || !failed || !work.origin) && (region === 'cn' || region === 'jp' || region === 'other')) {
      if (review) {
        if (region !== work.origin) out.suggestions.push({ work, region, evidence })
      } else if (await saveAutoRegion(work.id, region)) {
        out.byRegion[region] += 1
        out.filled += 1
      }
    } else if (conflict) out.unknown += 1
    else if (failed) out.failed += 1
    else if (queried) out.unknown += 1
    else out.skipped += 1
    onProgress?.(++done, total)
  }
  out.aborted = signal.aborted
  return out
}
