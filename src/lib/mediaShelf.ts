export { blankPosition, checkedPosition, checkedRecord, checkedShelf, mergeShelfRecord, projectShelf } from '../../shared/media-shelf.mjs'
import type { MediaKind, MediaHit } from '../../shared/media-discovery.mjs'
import { officialUrl, type Destination } from './mediaLaunch'

export const mediaLabels: Record<MediaKind, string> = {
  movie: '电影', series: '电视剧', documentary: '纪录片', variety: '综艺', novel: '小说', manga: '漫画',
}
export type ScreenPosition = { unit: '集' | '期' | '部'; number: number; seconds: number; date: string; part: string }
export type ReadPosition = { unit: '章' | '话'; number: number; volume: string; chapter: string; page: number; part: string }
export type Position = (ScreenPosition | ReadPosition) & { done: boolean }
// 一个版本一个记录。站点资料和私人书签不是一回事；后者绝不进快照。
export type ShelfRecord = {
  id: string; kind: MediaKind; title: string; year: string; author: string; edition: string; region: string
  sourceRef: string; position: Position; progressAt: number; updatedAt: number; deletedAt: number; restoredAt: number
  links: Destination[]; linksAt: number
}
export function shelfTime(r: ShelfRecord) { return Math.max(r.updatedAt, r.linksAt, r.progressAt, r.deletedAt, r.restoredAt) }
export function removed(r: ShelfRecord) { return !!r.deletedAt && r.deletedAt >= r.restoredAt }
export function hitLinks(hit?: MediaHit): Destination[] {
  if (!hit?.pageUrl || !hit.level) return []
  const item = { level: hit.level, url: hit.pageUrl, label: hit.level === 'info' ? (hit.source === 'openlibrary' ? 'Open Library' : hit.source === 'tvmaze' ? 'TVmaze' : hit.source === 'wikidata' || hit.source === 'wikipedia' ? '维基数据' : 'Bangumi') + ' · 作品资料' : hit.source === 'weread' || hit.source === 'wereadNovel'
    ? '微信读书 · ' + (hit.pageUrl.includes('/web/reader/') ? '打开阅读' : '查看详情') : (hit.platform || '平台') + ' · 作品页' }
  if (!officialUrl(item)) return []
  const works: Destination[] = []
  if (hit.source === 'wikidata' && hit.sourceType === 'item' && !hit.reviewKind && item.url === 'https://www.wikidata.org/wiki/' + hit.sourceId) {
    const add = (id: string | undefined, label: string, prefix: string, suffix = '') => {
      if (typeof id !== 'string' || !/^[1-9]\d{0,14}$/.test(id)) return
      const work: Destination = { label: label + ' · 作品页', level:'work', url: prefix + id + suffix }
      if (officialUrl(work)) works.push(work)
    }
    if (hit.kind !== 'manga' && hit.kind !== 'novel' && typeof hit.biliMediaId === 'string' && /^[1-9]\d{0,11}$/.test(hit.biliMediaId)) {
      add(hit.biliSeasonId, '哔哩哔哩', 'https://www.bilibili.com/bangumi/play/ss')
      if (!works.length) works.push({ level:'info',label:'哔哩哔哩 · 作品资料',url:'https://www.bilibili.com/bangumi/media/md' + hit.biliMediaId + '/' })
    }
    if (hit.kind === 'novel') add(hit.qidianId, '起点中文网', 'https://www.qidian.com/book/', '/')
    if (hit.kind === 'manga') {
      add(hit.biliComicId, '哔哩哔哩漫画', 'https://manga.bilibili.com/detail/mc')
      add(hit.qqComicId, '腾讯动漫', 'https://ac.qq.com/Comic/comicInfo/id/')
    }
  }
  return [...works, item]
}
export function positionLabel(p: Position) {
  const details = 'volume' in p ? [p.volume, p.number && '第' + p.number + p.unit, p.chapter, p.part, p.page && '第' + p.page + '页']
    : [p.date, p.unit !== '部' && p.number && '第' + p.number + p.unit, p.part, p.seconds && Math.floor(p.seconds / 60) + ':' + String(p.seconds % 60).padStart(2, '0')]
  return [...details, p.done && '已完成'].filter(Boolean).join(' · ') || '未开始'
}
