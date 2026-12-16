import { db, updateWorkInfo } from '@/db'
import { applyProgress, markDone, setSeasonStatus, setTotalEps } from '@/lib/progress'
import { epCeiling, finishTarget, seasonProgressType } from '@/lib/runstate'
import type { MediaType, Region, Status } from '@/types'

/**
 * 批量操作全部走单条的那个入口函数，不另写一套写入逻辑。
 * 代价是多几次事务，换来的是「批量改」和「单条改」语义永远一致——
 * 比如改总集数会顺手把进度钳住、把状态转成「看完」，批量时也一样。
 */

export async function batchSetStatus(seasonIds: string[], status: Status): Promise<number> {
  let changed = 0
  for (const id of seasonIds) {
    const s = await db.seasons.get(id)
    if (!s) continue
    if (s.status === status) {
      if (status !== 'done') continue
      const type = (await db.works.get(s.workId))?.type ?? 'tv'
      if ((finishTarget(s, type) ?? 0) <= s.watchedEps) continue
    }
    await setSeasonStatus(id, status)
    changed += 1
  }
  return changed
}

export interface BatchProgressResult {
  changed: number
  /** 被各自上限封顶的季数，用来提示「有几条其实到不了这个数」 */
  clamped: number
}

export async function batchSetProgress(
  seasonIds: string[],
  toEp: number
): Promise<BatchProgressResult> {
  // 一次性取出来判断「会不会被封顶」，别在循环里一条一条读
  const rows = await db.seasons.bulkGet(seasonIds)
  const works = await db.works.bulkGet(rows.map((s) => s?.workId ?? ''))
  let changed = 0
  let clamped = 0
  for (const [i, s] of rows.entries()) {
    if (!s) continue
    /*
     * 封顶口径必须和 applyProgress 里的一致：上限是 min(总集数, 已播)。
     * 原来这里只比 totalEps，于是「total 24 只播到 10」的连载番写 20 集
     * 明明被封到了 10，却一条都不算 clamped，提示是错的。
     */
    const ceiling = seasonProgressType(works[i]?.type ?? 'tv', s) === 'movie' ? 1 : epCeiling(s)
    const res = await applyProgress({ seasonId: s.id, toEp, source: 'input' })
    if (!res) continue
    // 单条路径由 App.commit 延时转「看完」；批量没有撤销窗口，这里直接转，
    // 否则会留下一堆「满格但还挂在在追」的记录
    if (res.atEnd) await markDone(s.id)
    changed += 1
    if (ceiling != null && toEp > ceiling) clamped += 1
  }
  return { changed, clamped }
}

export async function batchSetTotalEps(
  seasonIds: string[],
  total: number | null
): Promise<number> {
  let changed = 0
  for (const id of seasonIds) {
    const s = await db.seasons.get(id)
    if (!s) continue
    if (s.totalEps === total) continue
    await setTotalEps(id, total)
    changed += 1
  }
  return changed
}

/** 类型挂在作品上，不是季上。传进来的是作品 id */
export async function batchSetType(workIds: string[], type: MediaType): Promise<number> {
  let changed = 0
  const now = Date.now()
  for (const id of workIds) {
    const w = await db.works.get(id)
    if (!w || w.type === type) continue
    await db.works.update(id, { type, updatedAt: now })
    changed += 1
  }
  return changed
}

/** 产地按作品改：同一部勾了多季也只写一次。 */
export async function batchSetRegion(workIds: string[], origin: Region | null): Promise<number> {
  let changed = 0
  await db.transaction('rw', db.works, async () => {
    for (const id of new Set(workIds)) {
      const work = await db.works.get(id)
      if (!work || work.deletedAt || (work.originManual && (work.origin ?? null) === origin)) continue
      await updateWorkInfo(id, { origin })
      changed += 1
    }
  })
  return changed
}
