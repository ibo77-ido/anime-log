import type { MediaKind } from '../../shared/media-discovery.mjs'
import { localMediaQuery } from './mediaQuery'
import { hasProgress } from './mediaResume'
import { removed, shelfTime, type ShelfRecord } from './mediaShelf'

export type ShelfView = {
  trash: boolean
  query: string
  kind: MediaKind | 'all'
  status: 'all' | 'unstarted' | 'inProgress' | 'completed'
  sort: 'recent' | 'progress' | 'title' | 'year'
  page: number
}

export const defaultShelfView: ShelfView = {
  trash: false, query: '', kind: 'all', status: 'all', sort: 'recent', page: 1,
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
const compareTitle = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare

// 只在记录、回收范围或排序变化时准备索引。输入关键词不重排，也不搜索链接或私人信息。
export function orderedShelf(records: readonly ShelfRecord[], trash: boolean, sort: ShelfView['sort']) {
  const entries = records.filter(row => removed(row) === trash).map(row => {
    const status = row.position.done ? 'completed' : hasProgress(row.position) ? 'inProgress' : 'unstarted'
    return {
      row, status, recent: shelfTime(row),
      // 新收藏的空白记录也有 progressAt，不能挤到真实进度前面。
      progress: status === 'unstarted' ? 0 : row.progressAt,
      year: sort === 'year' ? Number(normalize(row.year).match(/(?:^|\D)(\d{4})(?!\d)/)?.[1] ?? 0) : 0,
      text: normalize([row.title, row.author, row.edition, row.year].join(' ')),
    }
  })
  return entries.sort((a, b) => {
    const order = sort === 'title' ? compareTitle(a.row.title, b.row.title) || compareTitle(a.row.edition, b.row.edition)
      : sort === 'progress' ? b.progress - a.progress : sort === 'year' ? b.year - a.year : 0
    return order || b.recent - a.recent || a.row.id.localeCompare(b.row.id)
  })
}

export function filterShelf(entries: ReturnType<typeof orderedShelf>, query: string, kind: ShelfView['kind'], status: ShelfView['status']) {
  if (!query.trim() && kind === 'all' && status === 'all') return entries
  const search = localMediaQuery(query)
  return entries.filter(entry => (kind === 'all' || entry.row.kind === kind) &&
    (status === 'all' || entry.status === status) && search(entry.text, entry.row.year, entry.row.author))
}

const pageSize = 24

export function shelfPage(matches: ReturnType<typeof filterShelf>, requested: number) {
  // 详情里移除、恢复或更改进度后，原先的最后一页可能已经不存在了。
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const page = Math.min(pages, Math.max(1, requested))
  const start = (page - 1) * pageSize
  return { page, pages, entries: matches.slice(start, start + pageSize) }
}
