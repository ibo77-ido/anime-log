import { mediaKinds, type MediaKind } from '../../shared/media-discovery.mjs'
import { bookmarkUrl, officialUrl } from '../../shared/media-shelf.mjs'
export { bookmarkUrl, officialUrl }
import type { Season, Work } from '@/types'
import { jinjiangSearch } from './jinjiang'
import { sourceIdOf, sourceOf } from './source'
import { beijingDate, type BiliEvent, type BiliTimeline, type ScheduleEntry } from './updateCalendar'
import { epCeiling, seasonProgressType } from './runstate'
import { validResumePoint } from './resume'

export type LaunchKind = MediaKind | 'anime'
export type Destination = { origin?: 'user'; url: string; label: string; level: 'work' | 'episode' | 'info' }
export type Bookmark = { name: string; url: string; title?: string }
export type Preferences = { order: string[]; hidden: string[]; unavailable?: boolean }
export type WorkLinks = { favorite?: string; last?: string; bookmarks: Bookmark[] }
export const isReading = (kind: LaunchKind) => kind === 'novel' || kind === 'manga'

// 只生成站内搜索，不暗示平台收录。用户实际点击前不联网。
const providers = [
  ['哔哩哔哩', 'https://search.bilibili.com/all?keyword=', 'video'],
  ['腾讯视频', 'https://v.qq.com/x/search/?q=', 'video'],
  ['爱奇艺', 'https://so.iqiyi.com/so/q_', 'video'],
  ['优酷', 'https://so.youku.com/search_video/q_', 'video'],
  ['微信读书', 'https://weread.qq.com/web/search/books?keyword=', 'both'],
  ['起点中文网', 'https://www.qidian.com/search?kw=', 'novel'],
  ['哔哩哔哩漫画', 'https://manga.bilibili.com/search?keyword=', 'manga'],
] as const
export function searchLinks(kind: LaunchKind, title: string) {
  const query = title.trim()
  // 只用规范化文本识别误贴的网址，站内搜索仍使用原题。孤立代理项不能交给 encodeURIComponent。
  if (!query || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(title) || /(?:^|:)[/\\]{2}/.test(query.normalize('NFKC'))) return []
  const keyword = encodeURIComponent(query)
  const links: { name: string; url: string }[] = providers.filter(([, , group]) => isReading(kind) ? group === kind || group === 'both' : group === 'video')
    .map(([name, prefix]) => ({ name, url: prefix + keyword }))
  const jinjiang = kind === 'novel' && jinjiangSearch(query)
  if (jinjiang) links.push({ name: '晋江文学城', url: jinjiang })
  return links
}

const positiveId = (id: number | null | undefined): id is number => Number.isSafeInteger(id) && Number(id) > 0

function bangumiInfo(id: number): Destination {
  return { level: 'info', label: 'Bangumi · 作品资料', url: `https://bgm.tv/subject/${id}` }
}

function biliSeason(id: number): Destination {
  return { level: 'work', label: '哔哩哔哩 · 本季', url: `https://www.bilibili.com/bangumi/play/ss${id}` }
}

// 只接受单集标注。预告、特别篇、连更区间都不能从数字猜出正片 ID。
function episodeNumber(event: BiliEvent) {
  if (typeof event.episode !== 'string') return null
  const match = /^第\s*([1-9]\d*)\s*[集话]$/.exec(event.episode.trim())
  return match && positiveId(Number(match[1])) ? Number(match[1]) : null
}

// 周历指向用户点选的那一集；详情和总览只核对续看点或下一集，不拿最近更新代替。
function biliEpisode(season: Season, id: number, timeline: BiliTimeline, selected?: BiliEvent): Destination | null {
  if (timeline.stale || season.kind === 'extra' || (season.biliSeasonId != null && season.biliSeasonId !== id)) return null
  if (!selected && (season.status === 'done' || season.status === 'dropped' ||
    (season.resume && (!validResumePoint(season.resume) || season.resume.episode <= season.watchedEps)))) return null
  const no = selected ? episodeNumber(selected) : season.resume?.episode ?? season.watchedEps + 1
  if (!positiveId(no) || no > (epCeiling(season) ?? Infinity)) return null
  // 必须在本季正片目录里按原始集号唯一命中，不能用数组下标或跨来源同号代替。
  const episodes = season.episodes?.filter(ep => ep.no === no)
  const nonRegular = /[预預]告|花絮|片花|先[导導]片|特[别別]篇|番外|[试試]看|[预預][约約]|\b(?:PV|SP)\d*\b/i
  if (episodes?.length !== 1 || nonRegular.test(episodes[0].title)) return null
  const matches = timeline.items.filter(item => item.seasonId === id && episodeNumber(item) === no)
  if (matches.length !== 1) return null
  const event = matches[0]
  if (selected && (selected.seasonId !== id || selected.key !== event.key || selected.episodeId !== event.episodeId ||
    selected.published !== true || selected.delayed !== false)) return null
  const now = Date.now()
  if (!positiveId(event.episodeId) || event.published !== true || event.delayed !== false ||
    !timeline.dates.includes(event.date) || !/^\d{4}-\d\d-\d\d$/.test(event.date) || event.date > beijingDate(now) ||
    timeline.items.some(other => other !== event && other.episodeId === event.episodeId)) return null
  const { publishedAt, airDate } = episodes[0]
  if (airDate && airDate !== event.date) return null
  for (const at of [event.at, publishedAt]) {
    if (at != null && (!positiveId(at) || at > now || beijingDate(at) !== event.date)) return null
  }
  return { level: 'episode', label: `哔哩哔哩 · 第 ${no} 集`, url: `https://www.bilibili.com/bangumi/play/ep${event.episodeId}` }
}

export function animeDestinations(season: Season, timeline?: BiliTimeline | null, selected?: BiliEvent): Destination[] {
  const id = sourceIdOf(season), source = sourceOf(season)
  const links: Destination[] = []
  if (positiveId(id)) {
    if (source === 'bili') {
      const episode = timeline && biliEpisode(season, id, timeline, selected)
      if (episode) links.push(episode)
      links.push(biliSeason(id))
    }
    if (source === 'bgm') links.push(bangumiInfo(id))
  }
  if (source === 'iqiyi' && season.pageUrl) {
    const item: Destination = { level: 'work', label: '本季作品页', url: season.pageUrl }
    if (['www.iqiyi.com', 'v.qq.com', 'www.mgtv.com'].includes(officialUrl(item) ? new URL(item.url).hostname : '')) links.push(item)
  }
  // sourceLinkAt 也包含已解绑的墓碑。只看仍在列表里的整季关系，不借用主源的集号。
  for (const link of season.sourceLinks ?? []) {
    if (link?.start != null || link?.end != null || typeof link?.key !== 'string') continue
    const numeric = /^(bili|bgm):([1-9]\d*)$/.exec(link.key)
    const cid = /^tencent:([a-z0-9]{15})$/.exec(link.key)?.[1]
    let target: Destination | undefined
    if (numeric && positiveId(Number(numeric[2]))) {
      target = numeric[1] === 'bili' ? biliSeason(Number(numeric[2])) : bangumiInfo(Number(numeric[2]))
    } else if (cid) {
      target = { level: 'work', label: '腾讯视频 · 本季', url: 'https://v.qq.com/x/cover/' + cid + '.html' }
    }
    if (!target || !officialUrl(target) || links.some(item => item.url.replace(/\/$/, '') === target.url)) continue
    // 同一平台可关联多个同名版本，显示关联标题和编号，首选仍按平台记录。
    target.label += ` · ${link.title}（${numeric?.[2] ?? cid}）`
    links.push(target)
  }
  return links
}

export function animeLaunch(season: Season, work: Pick<Work, 'title' | 'type'>,
  timeline: BiliTimeline | null, selected?: BiliEvent) {
  const movie = seasonProgressType(season.mediaType ?? work.type, season) === 'movie'
  return { workKey: season.id, title: season.sourceTitle || season.entryTitle || work.title,
    links: animeDestinations(season, movie ? null : timeline, selected) }
}

export function calendarLaunch(entry: ScheduleEntry, timeline: BiliTimeline | null) {
  const { row, bili } = entry
  // 同名待核对项不继承用户收藏的私链。手动排期、其他站的排期不借用 B 站当日集号。
  const launch = row && !entry.provisional
    ? animeLaunch(row.season, row.work, bili ? timeline : null, bili)
    : { workKey: `calendar:${bili ? `bili:${bili.seasonId}` : entry.key}`, title: entry.title, links: [] as Destination[] }
  if (!row && !bili && positiveId(entry.bgmId)) launch.links.push(bangumiInfo(entry.bgmId))
  if (!bili || !positiveId(bili.seasonId)) return { launch, biliUrl: null }
  const fallback = biliSeason(bili.seasonId)
  if (!row) launch.links.push(fallback)
  // 保留原有快捷操作，按同一份校验结果降级，不再直接拼接排期里的 ep ID。
  const episode = launch.links.find(link => link.level === 'episode')
  return { launch, biliUrl: episode?.url ?? fallback.url }
}

const workPrefix = 'anime-log:launch:1:'
export function launchKey(kind: LaunchKind, id: string) {
  return `${workPrefix}${kind}:${encodeURIComponent(id)}`
}
export const platformKey = 'anime-log:launch:platforms:1'
const changed = 'anime-log:launch-changed'

// storage 事件只发给其他窗口。本窗口仅发无载荷通知，各面板重新读取自己的项。
export function subscribeLaunch(listener: () => void) {
  function onStorage({ key }: StorageEvent) {
    if (key === null || key === platformKey || key.startsWith(workPrefix)) listener()
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener(changed, listener)
  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(changed, listener)
  }
}

function parseKey(key: string) {
  if (!key.startsWith(workPrefix)) return null
  const split = key.indexOf(':', workPrefix.length)
  if (split < 0) return null
  const kind = key.slice(workPrefix.length, split) as LaunchKind
  if (kind !== 'anime' && !mediaKinds.includes(kind)) return null
  try {
    const id = decodeURIComponent(key.slice(split + 1))
    return id && launchKey(kind, id) === key ? { kind, id } : null
  } catch { return null }
}

type Stored = Record<string, unknown>
function read(key: string): Stored {
  const value = localStorage.getItem(key)
  if (value === null) return {}
  const raw: unknown = JSON.parse(value)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('本机设置格式异常')
  return raw as Stored
}
function save(key: string, raw: Stored) {
  if (Object.keys(raw).length) localStorage.setItem(key, JSON.stringify(raw))
  else localStorage.removeItem(key)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(changed))
}
function workData(key: string) {
  if (!parseKey(key)) throw new Error('无效的作品键')
  const raw = read(key)
  const bookmarks = raw.bookmarks === undefined ? [] : raw.bookmarks
  if (!Array.isArray(bookmarks)) throw new Error('书签格式异常')
  return { raw, bookmarks: bookmarks as unknown[] }
}
function validBookmark(value: unknown): value is Bookmark {
  const b = value as Bookmark
  return typeof b?.name === 'string' && !!b.name.trim() && !!bookmarkUrl(b.url)
}
export function loadWorkLinks(key: string): WorkLinks {
  try {
    const { raw, bookmarks } = workData(key)
    return { favorite: typeof raw.favorite === 'string' ? raw.favorite : undefined,
      last: typeof raw.last === 'string' ? raw.last : undefined, bookmarks: bookmarks.filter(validBookmark).slice(0, 16) }
  } catch { return { bookmarks: [] } }
}

export type PrivateLink = Bookmark & { key: string; kind: LaunchKind; id: string }
// 直接按版本化命名空间枚举，不查番库、已删除条目或网络。单个坏项不遮蔽其他作品。
export function listPrivateLinks() {
  const items: PrivateLink[] = []
  let incomplete = false
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      const identity = key && parseKey(key)
      if (!key || !identity) continue
      try {
        for (const b of workData(key).bookmarks) {
          if (!validBookmark(b)) { incomplete = true; continue }
          items.push({ key, ...identity, name: b.name, url: b.url, title: typeof b.title === 'string' ? b.title : undefined })
        }
      } catch { incomplete = true }
    }
  } catch { incomplete = true }
  return { items, incomplete }
}

// 所有修改都重读原键，不用经过过滤的展示列表覆盖原记录。
export function setLaunchChoice(key: string, field: 'last' | 'favorite', name?: string) {
  const { raw, bookmarks } = workData(key)
  if (name?.startsWith('local:') && !bookmarks.some(b => validBookmark(b) && `local:${b.name}` === name)) return false
  if (name) raw[field] = name
  else delete raw[field]
  save(key, raw)
  return true
}
export function addPrivateLink(key: string, bookmark: Bookmark) {
  if (!validBookmark(bookmark)) return '请填写名称和有效 HTTPS 作品地址，去掉签名、跟踪参数或跳转包装。'
  const { raw, bookmarks } = workData(key)
  if (bookmarks.length >= 16) return '每个版本最多保存 16 个入口。'
  if (bookmarks.some(b => validBookmark(b) && (b.name === bookmark.name || b.url === bookmark.url))) return '该名称或链接已存在。'
  save(key, { ...raw, bookmarks: [...bookmarks, bookmark] })
}

// 只改所选版本里仍与编辑前一致的那一条，不通过解绑再添加来换址（会丢失首选和顺序）。
export function replacePrivateLink(key: string, expected: Bookmark, input: string) {
  const target = bookmarkUrl(input)
  // 非 ASCII 路径编码后可能超过长度上限，实际写入值也必须能通过读取校验。
  if (!target || !bookmarkUrl(target.href)) return '请使用公开的 HTTPS 作品页，去掉登录信息、签名、跟踪参数或跳转包装。'
  const { raw, bookmarks } = workData(key)
  const valid = bookmarks.filter(validBookmark)
  const matches = valid.filter(b => b.name === expected.name)
  const current = matches[0]
  if (matches.length !== 1 || current.url !== expected.url || current.title !== expected.title) {
    return '这条链接已变更或有同名项，请重新核对。'
  }
  if (bookmarkUrl(current.url)?.href === target.href) return '新地址与原地址相同。'
  if (valid.some(b => bookmarkUrl(b.url)?.href === target.href)) return '本作已有相同地址的私人链接。'
  current.url = target.href
  save(key, raw)
}

export function unlinkPrivateLink(key: string, bookmark: Bookmark) {
  const { raw, bookmarks } = workData(key)
  const index = bookmarks.findIndex(b => validBookmark(b) && b.url === bookmark.url && b.name === bookmark.name)
  if (index < 0) return false
  bookmarks.splice(index, 1)
  if (!bookmarks.length) delete raw.bookmarks
  if (!bookmarks.some(b => validBookmark(b) && b.name === bookmark.name)) {
    for (const field of ['favorite', 'last']) if (raw[field] === `local:${bookmark.name}`) delete raw[field]
  }
  save(key, raw)
  return true
}

// 作品页的展示标签可能是「本季作品页」或站点别名，按已验证的域名统一平台设置。
const directNames: Record<string, string> = {
  'www.bilibili.com': '哔哩哔哩', 'v.qq.com': '腾讯视频', 'www.iqiyi.com': '爱奇艺', 'www.mgtv.com': '芒果TV',
  'm.jjwxc.net': '晋江文学城', 'weread.qq.com': '微信读书', 'www.qidian.com': '起点中文网', 'manga.bilibili.com': '哔哩哔哩漫画', 'ac.qq.com': '腾讯动漫',
  'www.tvmaze.com': 'TVmaze', 'openlibrary.org': 'Open Library', 'bgm.tv': 'Bangumi', 'www.wikidata.org': '维基数据',
}
export function directPlatforms(links: Destination[]) {
  // 先核对页面形状，再合并同一页的尾斜杠变体。不同编号的同名版本必须保留，不能任选其一。
  const seen = new Set<string>()
  return links.flatMap(link => {
    if (!link || !officialUrl(link)) return []
    const name = directNames[new URL(link.url).hostname]
    const key = link.url.replace(/\/$/, '')
    if (!name || seen.has(key)) return []
    seen.add(key)
    return [{ ...link, name }]
  })
}
const names = [...new Set([...providers.map(([name]) => name), ...Object.values(directNames)])]
function preferences({ order, hidden }: Stored): Preferences {
  const valid = (v: unknown) => Array.isArray(v) ? v.filter(k => names.includes(k)) : []
  return { order: [...new Set([...valid(order), ...names])], hidden: [...new Set(valid(hidden))] }
}
export function loadPlatforms(): Preferences {
  try { return preferences(read(platformKey)) } catch { return { ...preferences({}), unavailable: true } }
}
export function changePlatform(name: string, action: 'show' | 'hide' | 'pin') {
  if (!names.includes(name)) throw new Error('未知平台')
  const raw = read(platformKey)
  const prefs = preferences(raw)
  if (action === 'pin') prefs.order = [name, ...prefs.order.filter(n => n !== name)]
  else if (action === 'hide') prefs.hidden = [...new Set([...prefs.hidden, name])]
  else prefs.hidden = prefs.hidden.filter(n => n !== name)
  save(platformKey, { ...raw, ...prefs })
}
export function ordered<T extends { name: string }>(links: T[], prefs: Preferences, work: WorkLinks) {
  const priority = [work.favorite, work.last, ...prefs.order, ...links.map(x => x.name)]
  return links.filter(x => !prefs.hidden.includes(x.name)).sort((a, b) => priority.indexOf(a.name) - priority.indexOf(b.name))
}
