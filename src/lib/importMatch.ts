import type { BiliItem } from '@/types'
import { dedupeRemote } from '@/lib/series'
import { previewSearchItem } from '@/lib/enrich'
import { searchImport } from '@/lib/query'
import { importConflict } from '@/lib/commitImport'
import { isOwned, matchLabel, readLibrary, type libraryIndex } from '@/lib/libraryIdentity'
import { classify, type ImportRow } from '@/lib/importer'
import { saveImportDraft, type ImportDraft, type SavedImportRow } from '@/lib/importDraft'
import type { SourceSlot } from '@/lib/sourcePrefs'

const DRAFT_BATCH_ROWS = 16
const DRAFT_BATCH_MS = 50

export interface MatchImportOptions {
  draft: ImportDraft
  /** 上次已经检索并落盘的行，按 list 下标存 */
  saved: SavedImportRow[]
  signal: AbortSignal
  inLibrary: (item: BiliItem) => boolean
  order?: SourceSlot[]
  /** 每有一批行**落盘之后**回调，参数是「已经确定的行数」 */
  onProgress?: (done: number) => void
  /** 草稿存不下时说一声；检索本身继续 */
  onSaveFailed?: () => void
  previewOnly?: boolean
}

/** 恢复时只重查本地，保留已经选过的候选，不复用失效的在库结论。 */
export function checkImportRow(row: ImportRow, index: ReturnType<typeof libraryIndex>): ImportRow {
  const item = row.picked ?? row.inLibraryItem
  if (!item || row.excluded) return row
  const hit = index.match(item)
  const reason = importConflict({ ...row, item }, hit)
  if (reason) return { ...row, reason, canSeparate: hit?.kind === 'possible', status: 'review', picked: null, manual: true, inLibraryItem: null }
  if (hit && isOwned(hit)) return { ...row, status: 'library', reason: matchLabel(hit), inLibraryItem: item, picked: null }
  if (row.status === 'library') return { ...row, status: 'review', manual: true, reason: '原记录已变更，请重新确认', inLibraryItem: null }
  return row
}

/**
 * 把一份导入草稿里还没检索的行全部搜完、分类好。
 *
 * 导入面板（前台，边搜边看）和后台自动导入走的是**同一条**路：
 * 同一套 classify、同一套来源顺序、同一套「先落盘再前进」的进度口径。
 * 两边各写一份的话，迟早出现「面板里显示已匹配、后台却跳过」这种分叉。
 *
 * 返回按下标对齐的整份结果。被 abort 打断时也会正常返回（只填了已完成的部分），
 * 调用方自己看 `signal.aborted` 决定要不要继续写库。
 */
export async function matchImportDraft({
  draft, saved, signal, inLibrary, order, onProgress, onSaveFailed, previewOnly,
}: MatchImportOptions): Promise<ImportRow[]> {
  const list = draft.list ?? []
  const { index } = await readLibrary()
  const out = new Array<ImportRow>(list.length)
  for (const { key, row } of saved) out[key] = checkImportRow(row, index)
  const pending = list.flatMap((row, key) => (out[key] ? [] : [{ ...row, key }]))

  let done = list.length - pending.length
  let unsaved: SavedImportRow[] = []
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const saves: Promise<void>[] = []

  const flush = () => {
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = undefined
    if (!unsaved.length) return
    const batch = unsaved
    unsaved = []
    saves.push(saveImportDraft(draft.id, batch).then((ok) => {
      if (signal.aborted) return
      // 先落盘再显示进度，避免刷新后已显示的完成行回退。
      if (ok) {
        done += batch.length
        onProgress?.(done)
      } else {
        onSaveFailed?.()
      }
    }).catch(() => {
      if (!signal.aborted) onSaveFailed?.()
    }))
  }

  const pagehide = () => flush()
  signal.addEventListener('abort', flush, { once: true })
  if (typeof window !== 'undefined') window.addEventListener('pagehide', pagehide)

  const record = (key: number) => {
    if (previewOnly) { onProgress?.(++done); return }
    unsaved.push({ key, row: out[key] })
    if (unsaved.length >= DRAFT_BATCH_ROWS) flush()
    else saveTimer ??= setTimeout(flush, DRAFT_BATCH_MS)
  }
  try {
    const remote = pending.filter(r => {
      const item = index.exact(r.title)
      if (!item) return true
      out[r.key] = checkImportRow({ input: r.title, status: 'library', inLibraryItem: item,
        watchedEps: r.watchedEps, picked: null, candidates: [{ item, score: 100 }], excluded: false }, index)
      record(r.key)
      return false
    })
    if (!remote.length || signal.aborted) return out
    await searchImport(remote.map((r) => r.title), signal, async (i, found) => {
      const r = remote[i]
      try {
        const row = classify(r.title, dedupeRemote(found.flatMap((x) => x.items)), r.watchedEps, order, inLibrary)
        // 只补查已选中且可能与库内合集重叠的条目。等待详情后再保存整行。
        const item = row.picked
        if (item && index.match(item)?.kind === 'unverified') {
          const detail = await previewSearchItem(item, signal)
          if (signal.aborted) return
          row.picked = detail
          row.candidates = row.candidates.map(c => c.item === item ? { ...c, item: detail } : c)
        }
        out[r.key] = checkImportRow({ ...row, sourceError: found.some((x) => !!x.error) }, index)
      } catch {
        out[r.key] = {
          input: r.title,
          status: 'notfound',
          sourceError: true,
          picked: null,
          candidates: [],
          watchedEps: r.watchedEps,
          excluded: false,
        }
      }
      record(r.key)
    })
  } finally {
    signal.removeEventListener('abort', flush)
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', pagehide)
    flush()
    await Promise.all(saves)
  }

  return out
}
