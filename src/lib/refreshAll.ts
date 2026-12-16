import { db } from '@/db'
import { saveAutoRegion } from '@/lib/backfillRegion'
import { detailPath, sourceIdOf, sourceOf } from '@/lib/source'
import type { Region, Season } from '@/types'

/**
 * 全库刷新资料，顺带归类。
 *
 * 和 `backfillRegion` 的区别：那个只补产地（只写一个字段，最安全）；
 * 这个会把每一季的封面、集数、已播也从数据源重新对一遍。
 *
 * 刻意**不碰**的东西：
 *   - 季名（`label`）——自动按位置改名会造出数据源里没有的「第 4 季」
 *   - 手动设过的总集数（`totalEpsManual`）
 *   - 分集表——那是 `refreshSeasonEpisodes` 的活，它还要顺带平移观看日志，
 *     放进批量里一旦中途失败，一半季平移了一半没平移，很难收拾
 */
const BILI_GAP = 260
const BGM_PARALLEL = 4

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface RefreshAllResult {
  seasons: number
  refreshed: number
  failed: number
  skipped: number
  regionFilled: number
  byRegion: Record<'cn' | 'jp' | 'other', number>
  aborted: boolean
}

export async function refreshAllData(
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<RefreshAllResult> {
  const works = (await db.works.toArray()).filter((w) => !w.deletedAt)
  const workIds = new Set(works.map((w) => w.id))
  const seasons = (await db.seasons.toArray()).filter((s) => workIds.has(s.workId))
  const out: RefreshAllResult = {
    seasons: seasons.length,
    refreshed: 0,
    failed: 0,
    skipped: 0,
    regionFilled: 0,
    byRegion: { cn: 0, jp: 0, other: 0 },
    aborted: false,
  }
  const total = seasons.length
  let done = 0
  const tick = () => {
    done += 1
    onProgress?.(done, total)
  }
  if (!total) return out

  const withMain = new Set(seasons.filter((s) => s.kind !== 'extra').map((s) => s.workId))
  const regionBySeason = new Map<string, Region>()
  const regionEligible = (s: Season) => s.kind !== 'extra' || !withMain.has(s.workId)
  const recordRegion = (s: Season, region: unknown) => {
    if (regionEligible(s) && (region === 'jp' || region === 'cn' || region === 'other')) regionBySeason.set(s.id, region)
  }

  const refreshOne = async (s: Season) => {
    const src = sourceOf(s)
    if (src === 'iqiyi') {
      // 聚合条目没有可复用的详情接口，产地和集数都查不了
      out.skipped += 1
      tick()
      return
    }
    if (sourceIdOf(s) == null) {
      out.skipped += 1
      tick()
      return
    }
    const path = detailPath(s)
    if (!path) {
      out.skipped += 1
      tick()
      return
    }
    try {
      const res = await fetch(path, { signal })
      const j = await res.json().catch(() => null)
      if (!res.ok || !j?.ok || (j.seasonId != null && j.seasonId !== sourceIdOf(s))) throw new Error('条目核对失败')
      const now = Date.now()
      const patch: Partial<Season> = { syncedAt: now }
      if (typeof j.cover === 'string' && j.cover) patch.coverUrl = j.cover
      if (typeof j.airedEps === 'number') patch.airedEps = j.airedEps
      // 手动定过的总集数不动
      if (!s.totalEpsManual && typeof j.totalEps === 'number' && j.totalEps > 0) patch.totalEps = j.totalEps
      await db.seasons.update(s.id, patch)
      out.refreshed += 1
      recordRegion(s, j.region)
    } catch {
      out.failed += 1
    }
    tick()
  }

  // Bangumi 的季可以并行几条；B 站要压着来，查太快会风控
  const bili = seasons.filter((s) => sourceOf(s) === 'bili')
  const bgm = seasons.filter((s) => sourceOf(s) === 'bgm')
  const other = seasons.filter((s) => sourceOf(s) === 'iqiyi')

  // 外站聚合没有可复用的详情接口，直接记「跳过」
  for (let i = 0; i < other.length; i += 1) {
    out.skipped += 1
    tick()
  }

  for (let i = 0; i < bgm.length; i += BGM_PARALLEL) {
    if (signal?.aborted) { out.aborted = true; break }
    await Promise.all(bgm.slice(i, i + BGM_PARALLEL).map(refreshOne))
  }

  if (!out.aborted) {
    for (const s of bili) {
      if (signal?.aborted) { out.aborted = true; break }
      await refreshOne(s)
      if (bili.length > 1) await sleep(BILI_GAP)
    }
  }

  // Bangumi 详情缺产地时，再按原条目批量查询标签。
  if (signal?.aborted) return { ...out, aborted: true }
  const unlabelled = new Set(works.filter((w) => !w.origin && !w.originManual).map((w) => w.id))
  const pending = new Map<number, Season[]>()
  for (const s of bgm) {
    if (!regionEligible(s) || !unlabelled.has(s.workId) || regionBySeason.has(s.id)) continue
    const id = sourceIdOf(s)
    if (id == null) continue
    const matching = pending.get(id) ?? []
    matching.push(s)
    pending.set(id, matching)
  }
  const ids = [...pending.keys()]
  for (let i = 0; i < ids.length; i += 60) {
    if (signal?.aborted) { out.aborted = true; break }
    const batch = ids.slice(i, i + 60)
    try {
      const r = await fetch(`/api/bgm/tags?ids=${batch.join(',')}`, { signal })
      const j = await r.json()
      if (!j?.ok) throw new Error('bad response')
      for (const id of batch) {
        for (const s of pending.get(id) ?? []) recordRegion(s, j.regions?.[id])
      }
    } catch {
      out.failed += batch.length
    }
  }

  if (signal?.aborted) return { ...out, aborted: true }
  const votesByWork = new Map<string, Set<Region>>()
  for (const s of seasons) {
    const vote = regionBySeason.get(s.id)
    if (!vote) continue
    const votes = votesByWork.get(s.workId) ?? new Set<Region>()
    votes.add(vote)
    votesByWork.set(s.workId, votes)
  }
  for (const work of works) {
    const votes = votesByWork.get(work.id)
    if (votes?.size !== 1 || work.originManual) continue
    const [region] = votes
    if (work.origin === region) out.byRegion[region] += 1
    else if (await saveAutoRegion(work.id, region)) {
      out.byRegion[region] += 1
      out.regionFilled += 1
    }
  }
  return out
}
