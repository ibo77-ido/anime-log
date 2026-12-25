import { sourceItemKey } from '@/lib/source'
import type { BiliItem } from '@/types'
import { uid } from '@/db'
import { commitImport } from '@/lib/commitImport'
import {
  clearImportDraft, replaceImportDraft, saveImportDraft, type ImportDraft,
} from '@/lib/importDraft'
import { matchImportDraft } from '@/lib/importMatch'
import type { ImportRow, ParsedRow } from '@/lib/importer'

export type ImportJobStage = 'search' | 'write'

export interface ImportJobState {
  stage: ImportJobStage
  done: number
  total: number
}

export interface ImportJobSummary {
  works: number
  seasons: number
  /** 真正交给写库的行数 */
  imported: number
  /** 没对上、需要人再挑一次的行数（留在草稿里） */
  leftover: number
  /** 已经在库里、没有重复收录的行数 */
  already: number
  canceled?: boolean
  failed?: string
}

export interface StartImportOptions {
  list: ParsedRow[]
  inLibrary: (item: BiliItem) => boolean
  onFinish: (summary: ImportJobSummary) => void
}

/**
 * 后台批量导入。
 *
 * 用户点完「导入」就该能把面板关掉去干别的——检索几百行要跑一阵，
 * 让人盯着进度条没有任何意义。所以这一份状态放在模块作用域：
 * 面板卸载、切 tab、点开详情都不会打断它，只有刷新页面才会。
 *
 * 检索和写入仍然是原来那两步，一步没少：
 *   - 只有「已选中且没被点掉」的行才写库（和面板里点「导入 N 部」同一口径）
 *   - 待确认 / 未找到的行留在草稿里，提示条上给一个「查看」入口接着处理
 */
let job: ImportJobState | null = null
let running: AbortController | null = null
const listeners = new Set<() => void>()

function publish(next: ImportJobState | null) {
  job = next
  for (const listener of listeners) listener()
}

export function getImportJob(): ImportJobState | null {
  return job
}

export function subscribeImportJob(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function cancelImportJob() {
  running?.abort()
}

/** 这批结果里哪些行该写库、哪些行还得人来处理 */
export function planImport(rows: ImportRow[]) {
  const selected: ImportRow[] = []
  let already = 0
  let leftover = 0
  for (const row of rows) {
    if (row.picked && !row.excluded) selected.push(row)
    else if (row.status === 'library') already += 1
    else leftover += 1
  }
  return { selected, already, leftover }
}

/**
 * 把草稿收窄到还没处理的行。
 *
 * 直接清空的话，「查看剩下的几行」就无从点起；原样留着的话，下次打开
 * 面板会把已经导进去的行再列一遍。所以按剩余下标重建一份：
 * list 和行数据必须一起换，key 也要重排成 0..n-1，面板才认得。
 */
export async function trimDraft(draft: ImportDraft, rows: ImportRow[], keys: number[]) {
  if (!keys.length) {
    await clearImportDraft(draft.id)
    return
  }
  const list = draft.list ?? []
  await replaceImportDraft({ ...draft, list: keys.map((key) => list[key]) })
  await saveImportDraft(draft.id, keys.map((key, index) => ({ key: index, row: rows[key] })))
}

export async function startBackgroundImport({ list, inLibrary, onFinish }: StartImportOptions): Promise<void> {
  // 一次只跑一份：两份同时写库会互相把草稿清掉，进度也说不清是谁的
  if (running || !list.length) return

  const controller = new AbortController()
  running = controller
  const draft: ImportDraft = { id: uid('import_'), text: '', list, preferred: '' }
  publish({ stage: 'search', done: 0, total: list.length })

  const canceled: ImportJobSummary = { works: 0, seasons: 0, imported: 0, leftover: 0, already: 0, canceled: true }
  // 收尾只报一次：onFinish 自己抛错时不能再走 catch 又报一遍
  let finished = false
  const finish = (summary: ImportJobSummary) => {
    if (finished) return
    finished = true
    onFinish(summary)
  }

  try {
    await replaceImportDraft(draft)
    const rows = await matchImportDraft({
      draft,
      saved: [],
      signal: controller.signal,
      inLibrary,
      onProgress: (done) => publish({ stage: 'search', done, total: list.length }),
    })
    if (controller.signal.aborted) {
      finish(canceled)
      return
    }

    const { selected, already } = planImport(rows)
    // 写库的进度按「作品组」报，组数要等分组之后才知道，先不编分母
    publish({ stage: 'write', done: 0, total: 0 })
    const result = selected.length
      ? await commitImport(
        selected.map((row) => ({ item: row.picked as BiliItem, watchedEps: row.watchedEps, watchStatus: row.watchStatus })),
        (done, total) => publish({ stage: 'write', done, total })
      )
      : { works: 0, seasons: 0 }

    for (const row of selected) {
      const conflict = result.review?.find(x => x.key === sourceItemKey(row.picked!))
      if (conflict) Object.assign(row, { status: 'review', picked: null, manual: true, reason: conflict.reason, canSeparate: conflict.canSeparate })
    }
    // 没写进去的行留在草稿里，提示条上点「查看」能接着挑
    const keep = rows.flatMap((row, index) => (
      (row.picked && !row.excluded) || row.status === 'library' ? [] : [index]
    ))
    await trimDraft(draft, rows, keep).catch(() => {})

    finish({ works: result.works, seasons: result.seasons, imported: result.seasons, leftover: keep.length, already: already + selected.length - result.seasons - (result.review?.length ?? 0) })
  } catch (e) {
    if (controller.signal.aborted) finish(canceled)
    else finish({
      works: 0, seasons: 0, imported: 0, leftover: 0, already: 0,
      failed: e instanceof Error ? e.message : String(e),
    })
  } finally {
    running = null
    publish(null)
  }
}
