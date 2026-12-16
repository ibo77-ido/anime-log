import { createWork, db, uid } from '@/db'
import { applyProgress, markDone, setSeasonStatus } from '@/lib/progress'
import { groupBySeries, seasonLabel, type ImportPayload } from '@/lib/importer'
import { finishTarget } from '@/lib/runstate'
import { readSeasonNo } from '@/lib/guess'
import { airedOfItem, extraLabelOf, normalizeSeasonOrder } from '@/lib/series'
import { sourceItemKey } from '@/lib/source'
import { isOwned, matchLabel, readLibrary, seriesHost, sourceMetadata } from '@/lib/libraryIdentity'
import type { Season, Work } from '@/types'
import { isStandaloneItem } from '@/lib/standalone'
import { clearImportDraft } from '@/lib/importDraft'
export type { ImportPayload } from '@/lib/importer'

export interface ImportResult {
  works: number
  seasons: number
  review?: { key: string; reason: string; canSeparate: boolean }[]
}

/**
 * 把确认过的条目写进库。
 * 同一部作品的多季归到一个 Work 下，各自生成 Season。
 *
 * 番外 / OVA / 剧场版也归到这**同一部作品**里，只是标 kind='extra'：
 * 排在正片后面、显示自己的名字、不占「第几季」。以前这里既没标 kind，
 * 分组键也和检索侧不一致——「沧元图 元初山番外篇」收成另一部作品，
 * 或者塞进正片组变成「第 4 季」。现在两条路用同一套规则。
 */
export async function commitImport(
  rows: ImportPayload[],
  onProgress?: (done: number, total: number) => void,
  draftId?: string,
  onAdded?: (id: string, createdWork: boolean, row: ImportPayload) => void
): Promise<ImportResult> {
  const tables = [db.works, db.seasons, db.logs, ...(draftId ? [db.importDraft] : [])]
  return db.transaction('rw', tables, async () => {
    const result = await writeImport(rows, onProgress, onAdded)
    if (draftId && !result.review) await clearImportDraft(draftId)
    return result
  })
}

async function writeImport(rows: ImportPayload[], onProgress?: (done: number, total: number) => void, onAdded?: (id: string, createdWork: boolean, row: ImportPayload) => void): Promise<ImportResult> {
  const { works, seasons, index } = await readLibrary()
  const result: ImportResult = { works: 0, seasons: 0 }
  const groups = groupBySeries(rows).sort((a, b) => {
    const priority = (g: typeof a) => Math.min(...g.items.map(({ item }) =>
      isStandaloneItem(item) ? 2 : readSeasonNo(item.title) || item.catalogAliases?.some(x => x.endsWith('篇章')) ? 1 : 0))
    return priority(a) - priority(b)
  })
  const changed = new Set<string>()
  const counts = new Map<string, number>()
  for (const s of seasons) counts.set(s.workId, Math.max(counts.get(s.workId) ?? 0, s.order))
  for (const [i, group] of groups.entries()) {
    const items = [...group.items].sort((a, b) => Number(isStandaloneItem(a.item)) - Number(isStandaloneItem(b.item)))
    let work: Work | undefined
    for (const row of items) {
      const { item } = row
      const hit = index.match(item)
      const reason = importConflict(row, hit)
      if (reason) {
        result.review ??= []
        result.review.push({ key: sourceItemKey(item), reason, canSeparate: hit?.kind === 'possible' })
        continue
      }
      if (hit && isOwned(hit)) {
        if (hit.kind === 'stored') work ??= hit.entry.work
        continue
      }
      const extra = isStandaloneItem(item)
      if (row.separate) work = undefined
      else work ??= seriesHost(item, works)
      const title = work?.title ?? (items.length > 1 && !row.separate ? group.key : item.title)
      const chapter = !readSeasonNo(item.title) && item.title !== title &&
        (item.seriesTitle === title || item.catalogAliases?.some(name => name.endsWith('篇章')))
      const label = extra || chapter ? extraLabelOf(item.title, title) : seasonLabel(item.title, 0)
      const fields = {
        totalEps: item.totalEps, airedEps: airedOfItem(item), coverUrl: item.cover,
        biliSeasonId: item.source === 'iqiyi' ? null : item.seasonId,
        sourceId: item.seasonId, source: item.source ?? 'bili', episodes: item.episodes ?? null,
        pageUrl: item.pageUrl, sourceTypeLabel: item.sourceTypeLabel, syncedAt: item.detailsCheckedAt,
        kind: extra ? 'extra' as const : 'main' as const,
      }
      const meta = { ...sourceMetadata(item), label }
      let season: Season
      const createdWork = !work
      if (!work) {
        const created = await createWork({
          ...fields, title, type: item.type, yearSeason: item.yearSeason, origin: groupRegion(items),
          titleOriginal: items.length === 1 ? item.originalTitle : null,
          aliases: items.length === 1 ? item.catalogAliases : undefined,
        })
        work = created.work
        works.push(work)
        season = { ...created.season, ...meta }
        await db.seasons.update(season.id, meta)
        result.works++
      } else {
        const now = Date.now()
        season = {
          ...fields, ...meta, id: uid('s_'), workId: work.id, order: (counts.get(work.id) ?? 0) + 1,
          watchedEps: 0, status: 'wish', prevStatus: null, startedAt: null, finishedAt: null,
          lastWatchedAt: null, updatedAt: now, totalEpsManual: false,
        }
        await db.seasons.add(season)
        await db.works.update(work.id, { updatedAt: now })
        changed.add(work.id)
      }
      counts.set(work.id, season.order)
      await importProgress(season.id, row)
      index.add(work, row.watchedEps || row.watchStatus ? (await db.seasons.get(season.id)) ?? season : season)
      result.seasons++
      onAdded?.(season.id, createdWork, row)
    }
    onProgress?.(i + 1, groups.length)
  }
  for (const id of changed) await normalizeSeasonOrder(id)
  return result
}

/** 在事务内再次检查。预览之后另一个窗口可能已经入库，不能覆盖它的进度。 */
export function importConflict(row: ImportPayload, hit?: import('@/lib/libraryIdentity').LibraryMatch) {
  if (hit && !isOwned(hit) && !(hit.kind === 'possible' && row.separate)) return matchLabel(hit)
  if (row.watchedEps && row.watchStatus !== 'wish' && row.watchStatus !== 'dropped') {
    if (hit && isOwned(hit)) {
      const length = hit.range && hit.range.end - hit.range.start + 1
      if (length && row.watchedEps > length) return `已看 ${row.watchedEps} 集，超过分篇的 ${length} 集，请核对进度`
      const watched = hit.range ? Math.min(length!, Math.max(0, hit.entry.season.watchedEps - hit.range.start + 1)) : hit.entry.season.watchedEps
      if (row.watchedEps > watched) return '导入进度高于库内记录，请核对后在详情中更新'
      return
    }
    const max = finishTarget({ totalEps: row.item.totalEps, airedEps: airedOfItem(row.item) }, row.item.type)
    if (max != null && row.watchedEps > max) return `已看 ${row.watchedEps} 集，超过本条目的 ${max} 集，请核对版本或进度`
  }
}

function groupRegion(items: ImportPayload[]) {
  const regions = [...new Set(items.map(({ item }) => item.region).filter(Boolean))]
  return regions.length === 1 ? regions[0] : null
}

async function importProgress(seasonId: string, { watchedEps, watchStatus }: ImportPayload): Promise<void> {
  if (watchStatus === 'wish' || watchStatus === 'dropped') {
    if (watchStatus === 'dropped') await setSeasonStatus(seasonId, watchStatus, 'import')
    return
  }
  if (watchStatus === 'done' && watchedEps) {
    const season = await db.seasons.get(seasonId)
    if (season && finishTarget(season, (await db.works.get(season.workId))?.type ?? 'tv') != null) {
      watchedEps = null // 有上限时直接标看完，只写一条日志。
    }
  }
  if (watchedEps != null && watchedEps > 0) {
    const result = await applyProgress({ seasonId, toEp: watchedEps, source: 'import' })
    if (result?.atEnd && !watchStatus) await markDone(seasonId)
  }
  if (watchStatus) await setSeasonStatus(seasonId, watchStatus, 'import')
}
