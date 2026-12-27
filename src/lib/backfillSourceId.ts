import { db } from '@/db'
import { searchImport } from '@/lib/query'
import { dedupeRemote } from '@/lib/series'
import { solidChars } from '@/lib/text'
import { sourceIdOf, sourceOf } from '@/lib/source'
import { preferByOrder, slotOf } from '@/lib/sourcePrefs'
import type { BiliItem, Season } from '@/types'

/**
 * 给「连条目 id 都没有」的作品补 id。
 *
 * 为什么单独写一个，而不用 `relinkSeries`：
 * 那个会认领季度、重排季名、更新分集、平移观看日志——它面向的是
 * 「这个系列对不上数据源」的整修。而这里只需要知道「我这部到底是哪个条目」，
 * 好去查产地。改得越多，出错的面越大。
 *
 * 所以这里只写三个字段：`sourceId` / `source` / `pageUrl`。
 * 分集、季名、进度一概不碰——那些留给详情页的「刷新原条目」。
 *
 * 只在**标题完全相等且唯一**时才写，认不准就留空。
 * 认错 id 比没有 id 糟得多：分集、刷新、同步全跟着错。
 */
const GAP = 700

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface BackfillIdResult {
  total: number
  linked: number
  /** 搜到了，但同名的不止一个，不敢替你选 */
  ambiguous: number
  notFound: number
  failed: number
  aborted: boolean
}

export async function backfillSourceId(
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<BackfillIdResult> {
  const works = (await db.works.toArray()).filter((w) => !w.deletedAt && !w.skipAutoLookup)
  const seasons = await db.seasons.toArray()

  const byWork = new Map<string, Season[]>()
  for (const s of seasons) {
    const arr = byWork.get(s.workId) ?? []
    arr.push(s)
    byWork.set(s.workId, arr)
  }

  /*
   * 只处理「每一季都没有 id」的作品。
   * 有一个季有 id 就说明这部已经关联过，剩下的季该走系列核对，不该在这里瞎补。
   */
  const targets = works.filter((w) => {
    const ss = byWork.get(w.id) ?? []
    return ss.length > 0 && ss.every((s) => sourceIdOf(s) == null)
  })

  const out: BackfillIdResult = {
    total: targets.length, linked: 0, ambiguous: 0, notFound: 0, failed: 0, aborted: false,
  }
  if (!targets.length) return out

  let done = 0
  const tick = () => {
    done += 1
    onProgress?.(done, out.total)
  }

  for (const w of targets) {
    if (signal?.aborted) { out.aborted = true; break }
    let items: BiliItem[] = []
    try {
      await searchImport([w.title], signal ?? new AbortController().signal, (_i, results) => {
        items = dedupeRemote(results.flatMap((r) => r.items))
      })
    } catch {
      out.failed += 1
      tick()
      await sleep(GAP)
      continue
    }

    const key = solidChars(w.title)
    const exact = items.filter((it) => solidChars(it.title) === key)
    /*
     * 同名的可能有好几条：B 站和 Bangumi 各一条（很正常），
     * 也可能同一个站里就有两条（那才是真分不清）。
     * 前者按用户设的来源顺序挑，和批量导入用同一套规则；后者留空。
     */
    const slots = new Set(exact.map((it) => slotOf(it)))
    const pickable = exact.length === 1 || slots.size > 1
    if (pickable && exact.length > 0) {
      const hit = preferByOrder(exact)
      const ss = byWork.get(w.id) ?? []
      // 只有一季时才敢直接挂上去；多季作品光凭一个标题分不清谁是谁
      if (ss.length === 1) {
        const s = ss[0]
        await db.seasons.update(s.id, {
          sourceId: hit.seasonId,
          source: sourceOf(hit),
          ...(hit.pageUrl ? { pageUrl: hit.pageUrl } : {}),
          ...(sourceOf(hit) === 'bili' ? { biliSeasonId: hit.seasonId } : {}),
        })
        out.linked += 1
      } else {
        // 多季：用季名再对一次，对得上才写
        const s = ss.find((x) => solidChars(x.label) && solidChars(hit.title).includes(solidChars(x.label)))
        if (s) {
          await db.seasons.update(s.id, {
            sourceId: hit.seasonId,
            source: sourceOf(hit),
            ...(hit.pageUrl ? { pageUrl: hit.pageUrl } : {}),
            ...(sourceOf(hit) === 'bili' ? { biliSeasonId: hit.seasonId } : {}),
          })
          out.linked += 1
        } else {
          out.ambiguous += 1
        }
      }
    } else if (exact.length > 1) {
      out.ambiguous += 1
    } else {
      out.notFound += 1
    }
    tick()
    if (targets.length > 1) await sleep(GAP)
  }

  return out
}
