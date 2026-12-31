import { defaultView, intents, progressLabels, releases, sorts, type Intent, type LibraryView } from './crossLibrary'
import type { StateChange } from './crossLibraryStore'
import type { Category, LocalKey } from './r7'

export interface Anchor { group: string; index: number; offset: number; top: number; focus: string }
export interface LibrarySession {
  view: LibraryView; anchor?: Anchor; seasons: Partial<Record<LocalKey, LocalKey>>; count: number
  // 仅保留当前页面的待确认操作，保留原行快照，以便提交时仍能拒绝过期更改。
  draft?: { view: LibraryView; batch: StateChange[] | null; newIntent: Intent; preview?: LocalKey; searching: boolean }
}
export const pageSize = 48
const sessions = new Map<Category, LibrarySession>()
const key = (c: Category) => 'fanzhang.r7.library.' + c

/** 跨分类搜索临时放开类型和地区。意愿、进度、发行、排序等通用条件不变。 */
export function updateLibraryView(view: LibraryView, category: Category, patch: Partial<LibraryView>): LibraryView {
  const next = { ...view, ...patch }
  if (!next.query.trim()) next.everywhere = false
  if (category === 'all' || next.everywhere === view.everywhere) return next
  if (next.everywhere) {
    return { ...next, kind: '', region: '', localFilters: { kind: view.kind, region: view.region } }
  }
  return { ...next, kind: view.localFilters?.kind ?? '', region: view.localFilters?.region ?? '', localFilters: undefined }
}

export function loadLibrarySession(category: Category): LibrarySession {
  const cached = sessions.get(category)
  if (cached) return cached
  const session: LibrarySession = { view: { ...defaultView }, count: pageSize, seasons: {} }
  try {
    const stored = { ...JSON.parse(localStorage.getItem(key(category)) || '{}'),
      ...JSON.parse(sessionStorage.getItem(key(category)) || '{}') }
    const v = session.view
    for (const name of ['folded', 'wall', 'split', 'everywhere', 'trash'] as const) {
      if (typeof stored[name] === 'boolean') v[name] = stored[name]
    }
    if (v.wall) v.split = false
    for (const name of ['query', 'kind', 'region'] as const) {
      if (typeof stored[name] === 'string') v[name] = stored[name].slice(0, 180)
    }
    const local = stored.localFilters
    if (category !== 'all' && v.everywhere && typeof local?.kind === 'string' && typeof local.region === 'string') {
      v.localFilters = { kind: local.kind.slice(0, 180), region: local.region.slice(0, 180) }
    }
    if (Object.hasOwn(sorts, stored.sort)) v.sort = stored.sort
    if (Object.hasOwn(releases, stored.release)) v.release = stored.release
    if (Object.hasOwn(intents, stored.intent)) v.intent = stored.intent
    if (Object.hasOwn(progressLabels, stored.progress)) v.progress = stored.progress
    const a = stored.anchor
    if (typeof a?.group === 'string' && typeof a.focus === 'string' && [a.offset, a.top, a.index].every(Number.isFinite)) {
      session.anchor = a
      session.count = Math.max(pageSize, a.index + pageSize)
    }
    if (stored.seasons && typeof stored.seasons === 'object') session.seasons = stored.seasons
  } catch { /* 禁用存储或旧偏好损坏时仍能浏览 */ }
  sessions.set(category, session)
  return session
}

export function saveLibrarySession(category: Category, session: LibrarySession) {
  const { wall, sort, intent, folded, ...temporary } = session.view
  try { localStorage.setItem(key(category), JSON.stringify({ wall, sort, intent, folded })) } catch { /* 仅本次使用 */ }
  try {
    sessionStorage.setItem(key(category), JSON.stringify({ ...temporary, anchor: session.anchor, seasons: session.seasons }))
  } catch { /* 不把搜索、选择等临时信息降级写入持久存储 */ }
}

type Bounds = { top: number; bottom: number }
type Card = { dataset: { group?: string }; getBoundingClientRect(): Bounds }

/** 工具栏接管焦点后，仍以刚操作且留在视口中的那一部为准；滚走才换成首个可见项。 */
export function libraryAnchor(cards: Card[], viewport: Bounds, edge: number, scrollTop: number, previous?: Anchor, focus?: string): Anchor {
  const visible = (card: Card) => {
    const box = card.getBoundingClientRect()
    return box.bottom > edge && box.top < viewport.bottom
  }
  const requested = focus ?? previous?.focus ?? ''
  const group = requested.replace(/^(?:act|choose):/, '')
  const preferred = group ? cards.findIndex(card => card.dataset.group === group) : -1
  const selected = preferred >= 0 && visible(cards[preferred])
  let index = selected ? preferred : cards.findIndex(visible)
  // 同一行的非首列在两种布局间往返时，不偏移到左一列。
  if (!selected && index >= 0 && previous && previous.index > index && cards[previous.index]?.dataset.group === previous.group &&
      cards[previous.index].getBoundingClientRect().top === cards[index].getBoundingClientRect().top) index = previous.index
  const card = cards[index]
  return { top: scrollTop, index, group: card?.dataset.group ?? '',
    offset: card ? card.getBoundingClientRect().top - viewport.top : 0, focus: selected ? requested : focus ?? '' }
}

/** 切换密度优先完整展示原卡；长卡放在工具栏下方，普通详情返回仍按原相对偏移。 */
export function libraryOffset(offset: number, height: number, toolbar: number, viewport: number, switching: boolean) {
  if (!switching) return Math.max(toolbar - height + 32, Math.min(offset, viewport - 32))
  return Math.max(toolbar + 4, Math.min(offset, viewport - height - 4))
}
