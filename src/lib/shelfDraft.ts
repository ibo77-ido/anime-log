import { removed, type ShelfRecord } from './mediaShelf'

type DraftIdentity = Pick<ShelfRecord, 'kind' | 'sourceRef' | 'title' | 'year' | 'author' | 'region' | 'edition'>
const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

// 两边都有来源时只认同一来源的同一版次。缺来源时，空字段也须相等，不能当通配符。
export function matchesShelfDraft(draft: DraftIdentity, existing: ShelfRecord): boolean {
  if (draft.kind !== existing.kind || removed(existing) || !draft.title.trim()) return false
  if (key(draft.edition) !== key(existing.edition)) return false
  if (draft.sourceRef && existing.sourceRef) return draft.sourceRef === existing.sourceRef
  return (['title', 'year', 'author', 'region'] as const).every(field => key(draft[field]) === key(existing[field]))
}
