export * from '../../shared/search-scope.mjs'

import type { BiliItem } from '@/types'
import { isStandaloneItem } from '@/lib/standalone'
import { catalogAliasMatches, literalTitle, searchTitleKey, titleMatchGrade } from '../../shared/search-title.mjs'
import { isUnrequestedPart, matchesScopedTitle, sameSearchScope, scopeRelation, searchItemScope, searchScope, withoutSearchScope, type SearchScope } from '../../shared/search-scope.mjs'

export function matchesSearchScope(keyword: string, requested: SearchScope, candidate: SearchScope, item: BiliItem) {
  return matchesScopedTitle(requested, candidate, item.catalogAliases, item.originalTitle) ||
    (!!item.seriesTitle && !candidate.base && sameSearchScope(requested, { ...candidate, base: searchTitleKey(item.seriesTitle) })) ||
    (item.relatedSeasonQuery != null && scopeRelation(requested, candidate) !== 'conflict' &&
      literalTitle(item.relatedSeasonQuery) === literalTitle(keyword))
}

const specialMarker = /\b(?:OVA|OAD|SP)(?:\s*\d+)?\b|特[别別]篇|特典/i
const specialKind = (label: string) => label.toLowerCase().replace(/\s+/g, '').replace(/^oad/, 'ova').replace(/特[别別]篇|特典/, 'sp')

export function specialRequest(title: string) {
  const text = title.normalize('NFKC')
  const marker = text.match(specialMarker)?.[0]
  if (!marker) return null
  const stem = text.replace(marker, ' ').trim()
  return searchTitleKey(stem) ? { kind: specialKind(marker), stem } : null
}

// tags 可能描述同系列的附赠内容，不能用来判定当前条目的媒介。
export function specialType(item: BiliItem) {
  const label = item.sourceTypeLabel?.normalize('NFKC').trim() ?? ''
  if (label.match(specialMarker)?.[0] === label) return specialKind(label)
  return item.type === 'ova' ? 'ova' : null
}

// 类型只解决“哪一种”，还须同条目的片名、系列或登记别名能核对主体。
function matchesSpecialTitle(stem: string, item: BiliItem) {
  const base = searchScope(stem).base
  if (!base) return false
  const names = [item.title, item.seriesTitle, item.originalTitle, ...(item.catalogAliases ?? []), ...(item.searchAliases ?? [])]
  return names.some(name => {
    if (!name) return false
    const title = withoutSearchScope(name.normalize('NFKC').replace(specialMarker, ' ')).trim()
    return searchTitleKey(title) === base || (base.length >= 2 && searchTitleKey(title.split(/[\s:：·-]/u)[0]) === base)
  })
}

// 回退、排序和导入必须先核对同一组约束，再决定能否采用字面命中。
export function matchSearchIntent(keyword: string, scope: SearchScope, item: BiliItem) {
  const candidate = searchItemScope(item)
  const special = specialRequest(keyword)
  const kind = specialType(item)
  const hasScope = scope.season != null || scope.part != null
  let relation = scopeRelation(scope, candidate)
  if (special) {
    const matchesType = kind === special.kind || kind?.replace(/\d+$/, '') === special.kind
    if (!matchesType || item.type === 'movie' || item.type === 'comic') relation = 'conflict'
  } else if ((kind && titleMatchGrade(keyword, item) === 1) ||
      (hasScope && !isStandaloneItem({ title: keyword }) && (kind || isStandaloneItem(item)))) {
    relation = 'conflict'
  }
  const scoped = relation !== 'conflict' && (special
    ? matchesSpecialTitle(special.stem, item) && (!hasScope || relation === 'confirmed')
    : matchesSearchScope(keyword, scope, candidate, item))
  const confirmed = relation !== 'conflict' && !isUnrequestedPart(scope, candidate) &&
    (scoped || (!special && (!hasScope || relation === 'confirmed')))
  return { candidate, relation, scoped, confirmed, special }
}

export const releaseYear = (item: BiliItem) => item.yearSeason?.match(/^\d{4}\b/)?.[0]

export function parseSearchRelease(keyword: string) {
  const match = keyword.normalize('NFKC').trim().match(/^(.+?)\s*(?:\(\s*((?:19|20)\d{2})\s*年?\s*\)|\s+((?:19|20)\d{2})年)$/u)
  if (!match || !searchTitleKey(match[1])) return null
  return { title: match[1].trim(), year: match[2] ?? match[3] }
}

const audioLabels: Record<string, string> = {
  普通话: 'mandarin', 普通話: 'mandarin', 国语: 'mandarin', 國語: 'mandarin',
  粤语: 'cantonese', 粵語: 'cantonese', 粤配: 'cantonese', 粵配: 'cantonese',
  日语: 'japanese', 日語: 'japanese', 日配: 'japanese',
  英语: 'english', 英語: 'english', 英配: 'english', 中配: 'chinese',
}
const audioName = `(${Object.keys(audioLabels).join('|')})`
const audioEnding = new RegExp(`(?:\\(\\s*${audioName}版?\\s*\\)|\\[\\s*${audioName}版?\\s*\\]|\\s+${audioName}版?|${audioName}版)$`, 'u')

function parseSearchAudio(keyword: string) {
  const text = keyword.normalize('NFKC').trim()
  const match = audioEnding.exec(text)
  if (!match) return null
  const title = text.slice(0, match.index).trim()
  const label = match[1] ?? match[2] ?? match[3] ?? match[4]
  return searchTitleKey(title) ? { title, audio: audioLabels[label], ending: text.slice(title.length) } : null
}

type SearchEdition = { title: string; year?: string; audio?: string; audioQuery?: string }

export function parseSearchEdition(keyword: string): SearchEdition | null {
  const yearAtEnd = parseSearchRelease(keyword)
  const audio = parseSearchAudio(yearAtEnd?.title ?? keyword)
  if (!audio) return yearAtEnd
  const release = yearAtEnd ?? parseSearchRelease(audio.title)
  if (!release) return audio
  const title = yearAtEnd ? audio.title : release.title
  return { title, year: release.year, audio: audio.audio, audioQuery: yearAtEnd?.title ?? title + audio.ending }
}

const isSpecificChinese = (audio: string) => audio === 'mandarin' || audio === 'cantonese'

// 0：片名不符，1：版本不符，2：版本待核对，3：片名和版本均吻合。
export function searchEditionGrade(requested: SearchEdition, scope: SearchScope, item: BiliItem) {
  const combined = !!(requested.year && requested.audio)
  const named: SearchEdition | null = combined ? parseSearchEdition(item.title) :
    requested.year ? parseSearchRelease(item.title) : parseSearchAudio(item.title)
  const baseItem = named ? { ...item, title: named.title } : item
  const { candidate, relation, scoped, confirmed } = matchSearchIntent(requested.title, scope, baseItem)
  if (relation === 'conflict' || isUnrequestedPart(scope, candidate)) return 0
  if (!scoped && !titleMatchGrade(requested.title, baseItem) && !catalogAliasMatches(requested.title, item)) return 0

  let grade = confirmed ? 3 : 2
  if (requested.year) {
    const metadata = releaseYear(item)
    const year = metadata ?? named?.year
    if (!year || (metadata && named?.year && metadata !== named.year)) grade = 2
    else if (year !== requested.year) return 1
  }
  if (requested.audio && named?.audio !== requested.audio) {
    // 中配只表明是中文配音，不能用来确认普通话或粤语。
    if (named?.audio && !(named.audio === 'chinese' && isSpecificChinese(requested.audio)) &&
        !(requested.audio === 'chinese' && isSpecificChinese(named.audio))) return 1
    grade = 2
  }
  return grade
}

const filmMarker = /^(?:剧场版|劇場版|电影版|電影版)|(?:剧场版|劇場版|电影版?|電影版?)$/u

// 仅为显式找电影的查询补充排序证据，不据此自动选版本。
export function requestedFilmMatch(queryKey: string, item: BiliItem) {
  if (item.type !== 'movie') return 0
  const base = queryKey.replace(filmMarker, '')
  if (base === queryKey || base.length < 2) return 0
  const title = searchTitleKey(item.title).replace(filmMarker, '')
  if (title === base) return 2
  return /^\p{Script=Han}{2,}$/u.test(base) && title.includes(base) ? 1 : 0
}
