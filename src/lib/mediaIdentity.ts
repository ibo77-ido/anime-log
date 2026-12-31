import { mediaRef, mediaTitleKey, mediaVersionConflict, hasEditionEvidence, type MediaHit } from '../../shared/media-discovery.mjs'
import { readCatalogHit } from './mediaCatalog'
import { mediaQuery, publicQueryIssue } from './mediaQuery'
import { removed, type ShelfRecord } from './mediaShelf'

const exact = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')

export function sameMediaIdentity(a: MediaHit, b: MediaHit) {
  return a.kind === b.kind && a.source === b.source && mediaRef(a) === mediaRef(b) &&
    !!a.reviewKind === !!b.reviewKind && (['title', 'originalTitle', 'edition', 'year', 'author', 'region'] as const)
      .every(field => exact(a[field] ?? '') === exact(b[field] ?? ''))
}

export async function verifyCatalogSelection(hit: MediaHit, unique = false) {
  const current = await readCatalogHit(hit, unique)
  if (!current || !sameMediaIdentity(hit, current)) throw new Error('目录已更新或条目失效，请重新核对，或改为手动收录。')
  return current
}

export function sameCatalogBook(hit: MediaHit, row: ShelfRecord) {
  return !removed(row) && (row.sourceRef === mediaRef(hit) || (row.kind === hit.kind && mediaTitleKey(row.title) === mediaTitleKey(hit.title)))
}

// 只为本机目录中的一类稳定条目开放。未指定的作者和年份也不能靠相邻结果补齐。
export function quickIssue(hit: MediaHit, term: string, shelf: ShelfRecord[]) {
  if (hit.kind !== 'novel' || hit.source !== 'bgm' || hit.sourceType !== 'subject' || !/^[1-9]\d{0,14}$/.test(hit.sourceId) || !hit.catalogRevision) return '只支持有明确编号的本机小说目录。'
  if (hit.reviewKind || hit.missingForm) return '小说类型待核对。'
  const issue = publicQueryIssue('novel', term)
  if (issue) return issue
  const criteria = mediaQuery('novel', term)
  if (!hit.author || !mediaTitleKey(hit.author) || /^(?:未知|不详|待核对|未署名|佚名|无|暂无|unknown|n\/?a)$/iu.test(hit.author.trim()) ||
    !/^(?:1\d|20)\d{2}$/.test(hit.year ?? '')) return '作者或出版年份不完整。'
  if (!hasEditionEvidence(hit)) return '版次不明或存在冲突。'
  if (!criteria.matches(hit)) return '作者或年份与条件不符。'
  const reason = mediaVersionConflict(hit, criteria.title)
  if (reason) return reason + '。'
  if (exact(hit.title) !== exact(criteria.title)) return '仅别名或部分题名匹配。'
  if (shelf.some(row => sameCatalogBook(hit, row))) return '已有同名或同编号记录，请先打开核对。'
  return ''
}
