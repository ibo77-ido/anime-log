import { db, deleteSeason, softDeleteWork } from '@/db'
import { commitImport, importConflict } from '@/lib/commitImport'
import { isOwned, readLibrary } from '@/lib/libraryIdentity'
import { newAssistantCommand, saveAssistantCommand, type AssistantReceipt } from '@/lib/assistantReceipt'
import { airedOfItem } from '@/lib/series'
import { finishTarget } from '@/lib/runstate'
import type { ImportPayload } from '@/lib/importer'
import type { ProgressLog, Season, Work } from '@/types'

export function assistantImportConflict(row: ImportPayload) {
  const { item, watchedEps, watchStatus } = row
  if (watchedEps != null && watchedEps > 0 && (watchStatus === 'wish' || watchStatus === 'dropped')) return '原导入流程会把该状态设为 0 集。请核对状态或已看集数后再收录。'
  const target = finishTarget({ totalEps: item.totalEps, airedEps: airedOfItem(item), sourceTypeLabel: item.sourceTypeLabel }, item.type)
  if (watchStatus === 'done' && watchedEps != null && target != null && watchedEps !== target) return `标为看完会记至 ${target} 集，与填写的 ${watchedEps} 集不符。`
  return importConflict(row)
}

export function mergeImportField<T>(a: T | null | undefined, b: T | null | undefined) {
  return { value: a ?? b ?? null, conflict: a != null && b != null && a !== b }
}

export async function saveAssistantCollection(items: ImportPayload[], command = newAssistantCommand()) {
  return saveAssistantCommand(command, [db.works, db.seasons, db.logs], async () => {
    const { index } = await readLibrary()
    const invalid = items.flatMap(row => {
      const hit = index.match(row.item)
      const existing = hit && isOwned(hit) ? hit.entry.season : undefined
      const incompatible = existing && (row.watchStatus && row.watchStatus !== existing.status ||
        row.watchedEps != null && !hit?.range && row.watchedEps !== existing.watchedEps)
      const reason = assistantImportConflict(row) ?? importConflict(row, hit) ?? (incompatible ? '已在库，但当前进度或状态不同；请打开已有条目修改' : undefined)
      return reason ? [`${row.item.title}：${reason}`] : []
    })
    if (invalid.length) throw new Error(invalid.join('\n'))
    const written: { id: string; created: boolean; title: string; row: ImportPayload }[] = []
    const result = await commitImport(items, undefined, undefined, (id, created, row) => written.push({ id, created, title: row.item.title, row }))
    if (result.review?.length) throw new Error(result.review.map(item => `${item.key}：${item.reason}`).join('\n'))
    // Re-check the final version for selections that collapsed through an alias or another source.
    const after = await readLibrary()
    for (const row of items) {
      if (written.some(entry => entry.row === row)) continue
      const hit = after.index.match(row.item)
      if (!hit || !isOwned(hit)) throw new Error(`未能核对「${row.item.title}」的最终匹配，没有写入。`)
      const season = hit.entry.season
      if (row.watchStatus && row.watchStatus !== season.status || row.watchedEps != null && !hit.range && row.watchedEps !== season.watchedEps) {
        throw new Error(`「${row.item.title}」与另一选择匹配到相同条目，但状态或集数不一致。请只保留一个版本。`)
      }
    }
    const added = (await db.seasons.bulkGet(written.map(row => row.id))).filter((row): row is Season => !!row)
    if (added.length !== result.seasons) throw new Error('未能核对本次新增条目的回执，已取消写入。')
    const createdWorks = (await db.works.bulkGet(added.filter((_, i) => written[i].created).map(row => row.workId))).filter((row): row is Work => !!row)
    const logs = added.length ? await db.logs.where('seasonId').anyOf(added.map(season => season.id)).sortBy('id') : []
    return { message: added.length ? `已收录 ${added.length} 个条目。\n\n${added.map((season, i) => `- ${written[i].title} · ${labels[season.status]} · 已看 ${season.watchedEps} 集`).join('\n')}` : '条目已在番库中，没有重复收录。', collection: added.length ? { added, createdWorks, logs } : undefined }
  })
}
const labels = { wish: '想看', watching: '在追', done: '看完', dropped: '弃番' }
export type CollectionUndo = { added: Season[]; createdWorks: Work[]; logs: ProgressLog[] }
export async function undoAssistantCollection(receipt: AssistantReceipt) {
  return db.transaction('rw', [db.works, db.seasons, db.logs, db.monthPlans, db.graves, db.seasonTrash, db.assistantReceipts], async () => {
    const saved = await db.assistantReceipts.get(receipt.id)
    if (!saved?.result.collection || saved.undoneAt) return false
    const { added, createdWorks, logs } = saved.result.collection
    const ids = added.map(season => season.id)
    if (JSON.stringify(await db.seasons.bulkGet(ids)) !== JSON.stringify(added) ||
        JSON.stringify(await db.logs.where('seasonId').anyOf(ids).sortBy('id')) !== JSON.stringify(logs) ||
        (await db.monthPlans.toArray()).some(entry => ids.includes(entry.seasonId))) return false
    for (const work of createdWorks) {
      if (JSON.stringify(await db.works.get(work.id)) !== JSON.stringify(work) ||
        (await db.seasons.where('workId').equals(work.id).primaryKeys()).some(key => !ids.includes(key as string))) return false
    }
    for (const season of added) if (!createdWorks.some(work => work.id === season.workId)) await deleteSeason(season.id)
    for (const work of createdWorks) await softDeleteWork(work.id)
    await db.assistantReceipts.update(receipt.id, { undoneAt: Date.now() })
    return true
  })
}
