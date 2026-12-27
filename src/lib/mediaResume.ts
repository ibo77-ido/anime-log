import type { SeasonRow } from '@/types'
import { bookmarkUrl, directPlatforms, type Destination, type Preferences, type WorkLinks } from './mediaLaunch'
import { removed, type Position, type ShelfRecord } from './mediaShelf'
import { validResumePoint } from './resume'

const hasText = (value: unknown) => typeof value === 'string' && value.trim() !== ''

// 电影的「部」不是播放位置；卷名、章节名和分段则可单独记录进度。
export function hasProgress(p: Position) {
  if (!p || p.done) return false
  if ((p.unit !== '部' && p.number > 0) || hasText(p.part)) return true
  return 'volume' in p ? p.page > 0 || hasText(p.volume) || hasText(p.chapter)
    : p.seconds > 0 || hasText(p.date)
}

// 首页与跨媒介续看共用同一时间口径，不用作品编辑时间替代观看时间。
export function animePosition({ season: s, work }: SeasonRow) {
  if (work.deletedAt || s.status !== 'watching') return null
  const point = s.resume && validResumePoint(s.resume) && s.resume.episode > s.watchedEps ? s.resume : null
  const at = point ? s.resumeAt : s.watchedEps > 0 ? s.lastWatchedAt : 0
  return at && at > 0 ? { at, point } : null
}

// 最近一次真正记下的位置。改名、编辑平台、收藏空白版本、回收恢复都不能抢占续看位。
export function recentPosition(rows: SeasonRow[], shelf: ShelfRecord[]) {
  let latest: { at:number; record:ShelfRecord } | { at:number; anime:SeasonRow } | undefined
  for (const row of rows) {
    const position = animePosition(row)
    if (position && position.at > (latest?.at ?? 0)) latest = {at:position.at,anime:row}
  }
  for (const record of shelf) {
    if (record.progressAt <= (latest?.at ?? 0) || removed(record) || !hasProgress(record.position)) continue
    latest = { at:record.progressAt,record }
  }
  return latest
}

// 快捷操作只用显式首选、唯一且可定位的入口。搜索和资料页不能当作续看，多个整季也不能任选其一。
export function resumeDestination(links: Destination[], prefs: Preferences, work: WorkLinks) {
  const favorite = work?.favorite
  if (typeof favorite !== 'string' || !favorite || !Array.isArray(prefs?.hidden)) return null
  if (prefs.unavailable || prefs.hidden.includes(favorite)) return null
  if (favorite.startsWith('local:')) {
    const name = favorite.slice('local:'.length)
    if (!name.trim() || !Array.isArray(work.bookmarks)) return null
    const matches = work.bookmarks.filter(b => b?.name === name)
    const url = matches.length === 1 && bookmarkUrl(matches[0].url)
    return url ? { name, label:name, url:url.href, private:true } : null
  }
  const options = directPlatforms(links).filter(link => link.name === favorite && link.level !== 'info')
  const episodes = options.filter(l => l.level === 'episode')
  const pages = options.filter(l => l.level === 'work')
  if (pages.length > 1 || episodes.length > 1 || !options.length) return null
  return { ...(episodes[0] || pages[0]), private:false }
}
