import { categories } from './r7'
import { ranges, type TrailFilter } from './trail'
import { parseWatchDate, todayText } from './watchdate'

export const trailPage = 48
export interface TrailAnchor { id: string; offset: number; index: number; top: number; action: string }
export interface TrailSession { filter: TrailFilter; limit: number; anchor?: TrailAnchor }
const key = (mediaLab: boolean) => `fanzhang.r7.trail.${mediaLab ? 'all' : 'anime'}`

export function loadTrail(mediaLab: boolean): TrailSession {
  const to = todayText()
  const filter: TrailFilter = { range: 'all', category: 'all', mode: 'log', from: to.slice(0, 8) + '01', to }
  const session: TrailSession = { filter, limit: trailPage }
  try {
    const stored = JSON.parse(sessionStorage.getItem(key(mediaLab)) || '{}')
    const f = stored.filter
    if (!f) return session
    if (Object.hasOwn(ranges, f.range)) filter.range = f.range
    if (mediaLab && Object.hasOwn(categories, f.category)) filter.category = f.category
    if (f.mode === 'review') filter.mode = f.mode
    if (typeof f.from === 'string' && parseWatchDate(f.from)?.precision === 'day') filter.from = f.from
    if (typeof f.to === 'string' && parseWatchDate(f.to)?.precision === 'day') filter.to = f.to
    if (Number.isSafeInteger(stored.limit) && stored.limit >= trailPage) session.limit = stored.limit
    const a = stored.anchor
    if (typeof a?.id === 'string' && typeof a.action === 'string' && [a.offset, a.index, a.top].every(Number.isFinite)) session.anchor = a
  } catch { /* 隐私模式或旧缓存损坏时不影响阅读 */ }
  return session
}

export function saveTrail(mediaLab: boolean, session: TrailSession) {
  try { sessionStorage.setItem(key(mediaLab), JSON.stringify(session)) } catch { /* 不降级写入长期偏好 */ }
}

const items = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('[data-trail-key]'))
export function captureTrail(root: HTMLElement): TrailAnchor {
  const list = items(root)
  const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null
  const bounds = root.getBoundingClientRect()
  const start = root.querySelector('.trail-bar')?.getBoundingClientRect().bottom ?? bounds.top
  const selected = focused?.closest<HTMLElement>('[data-trail-key]')
  const visible = selected && selected.getBoundingClientRect().bottom > start && selected.getBoundingClientRect().top < bounds.bottom
  const item = visible ? selected : list.find(el => el.getBoundingClientRect().bottom > start)
  return { id: item?.dataset.trailKey ?? '', index: item ? list.indexOf(item) : -1, top: root.scrollTop,
    offset: item ? item.getBoundingClientRect().top - bounds.top : 0, action: !selected || visible ? focused?.dataset.trailAction ?? '' : '' }
}

export function restoreTrail(root: HTMLElement, anchor: TrailAnchor) {
  const list = items(root)
  const exact = list.find(el => el.dataset.trailKey === anchor.id)
  const row = exact ?? list[Math.min(list.length - 1, anchor.index)]
  const details = row?.closest('details')
  if (details) details.open = true
  root.scrollTop = row ? root.scrollTop + row.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.offset : anchor.top
  const options = (row ?? root).querySelectorAll<HTMLElement>('[data-trail-action]')
  const control = row?.dataset.trailAction === anchor.action ? row : Array.from(options).find(el => el.dataset.trailAction === anchor.action)
    ?? Array.from(root.querySelectorAll<HTMLElement>('.trail-bar [data-trail-action]')).find(el => el.dataset.trailAction === anchor.action)
  if (anchor.action) (control ?? row?.querySelector('button') ?? root.querySelector<HTMLElement>('.trail-bar button'))?.focus({ preventScroll: true })
  return !!anchor.id && !exact
}
