import { searchTitleKey } from './search-title.mjs'

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth']
const CHINESE_ORDINAL = String.raw`第\s*[一二三四五六七八九十\d]+\s*`
const SEASON = new RegExp(String.raw`${CHINESE_ORDINAL}(?:[季期]|部(?!分))|(?<![a-z0-9])(?:season\s*\d{1,2}|\d{1,2}(?:st|nd|rd|th)\s+season|(${ORDINALS.join('|')})\s+season|s\d{1,2})(?![a-z0-9])`, 'i')
const PART = new RegExp(String.raw`(?:前半|後半|后半)(?:\s*(?:部分|クール))?|[上下]半\s*部分|前篇|後篇|后篇|${CHINESE_ORDINAL}部分|第\s*\d{1,2}\s*クール|(?<![a-z0-9])(?:part|cour)\s*\d{1,2}(?![a-z0-9])`, 'i')
const CHAPTER = new RegExp(`${CHINESE_ORDINAL}篇章`)
const PERIOD_SUFFIX = new RegExp(`${CHINESE_ORDINAL}期$`)
const partKind = (part) => part.replace(/\d+$|^[前后]/g, '')
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII']

export function readSeasonNo(title) {
  const cn = title.match(/第\s*([一二三四五六七八九十]+)\s*(?:[季期]|部(?!分))/)
  if (cn) {
    const map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 }
    if (map[cn[1]]) return map[cn[1]]
  }
  const ar = title.match(/第\s*(\d+)\s*(?:[季期]|部(?!分))/)
  if (ar) return Number(ar[1])
  const en = title.match(/season\s*(\d+)/i)
  if (en) return Number(en[1])
  return null
}

const markedSeasonNo = (marker, ordinal) => ordinal ? ORDINALS.indexOf(ordinal.toLowerCase()) + 1
  : readSeasonNo(marker.replace(/篇章$/, '季')) ?? (Number(marker.match(/\d+/)?.[0]) || null)

export function seasonQuery(title) {
  return title.normalize('NFKC').replace(SEASON, (marker, ordinal) => /^第/.test(marker) ? marker : `第${markedSeasonNo(marker, ordinal)}季`)
}

export function withoutSearchScope(title) {
  const [season, part] = scopeMarkers(title)
  return removeScopeMarkers(title, season, part)
}

function scopeMarkers(text) {
  // 独立的编号篇章可以按季检索，已有季号时则是这一季的分段。
  const season = text.match(SEASON) ?? text.match(CHAPTER)
  const rest = season ? text.replace(season[0], ' ') : text
  const part = rest.match(PART)?.[0] ?? rest.match(CHAPTER)?.[0] ?? (season && !/[期部]$/.test(season[0])
    ? text.slice(season.index + season[0].length).trimEnd().match(PERIOD_SUFFIX)?.[0]
    : undefined)
  return [season, part]
}

function removeScopeMarkers(text, season, part) {
  if (season) text = text.replace(season[0], ' ')
  return part ? text.replace(part, ' ') : text
}

function partKey(part) {
  if (!part) return null
  if (part.endsWith('篇章')) return `chapter${markedSeasonNo(part)}`
  if (part.endsWith('部分') && part.startsWith('第')) return `part${readSeasonNo(part.replace(/部分$/, '季'))}`
  if (part.endsWith('期')) return `cour${readSeasonNo(part)}`
  return part.toLowerCase().replace(/\s+/g, '').replace(/後/g, '后')
    .replace(/^上半部分$/, '前半').replace(/^下半部分$/, '后半')
    .replace(/^([前后]半)(?:部分|クール)$/, '$1').replace(/^第(\d+)クール$/, 'cour$1')
}

export function searchScope(title) {
  const text = title.normalize('NFKC')
  const [season, part] = scopeMarkers(text)
  return {
    season: season ? markedSeasonNo(season[0], season[1]) : null,
    part: partKey(part),
    base: searchTitleKey(removeScopeMarkers(text, season, part)),
  }
}

export function searchItemScope(item) {
  const scope = searchScope(item.title)
  if (!scope.season || scope.part || !item.originalTitle || !item.catalogAliases?.length ||
      !PERIOD_SUFFIX.test(item.title.normalize('NFKC').trimEnd()) || !/期$/.test(item.title.normalize('NFKC').match(SEASON)?.[0] ?? '')) return scope
  const original = searchScope(item.originalTitle)
  if (original.part !== `cour${scope.season}`) return scope
  // 原名证明「期」是分段；登记别名还须明确写出季号，且不能有冲突。
  const seasons = new Set(item.catalogAliases.map(searchScope)
    .filter((alias) => alias.season != null && alias.part === original.part).map((alias) => alias.season))
  if (seasons.size !== 1) return scope
  const [season] = seasons
  return original.season == null || original.season === season ? { ...scope, season, part: original.part } : scope
}

export function scopeRelation(query, candidate) {
  if ((query.season != null && candidate.season != null && query.season !== candidate.season) ||
      (query.part != null && candidate.part != null && partKind(query.part) === partKind(candidate.part) &&
        query.part !== candidate.part)) return 'conflict'
  if ((query.season != null || query.part != null) &&
      (query.season == null || query.season === candidate.season) &&
      (query.part == null || query.part === candidate.part)) return 'confirmed'
  return 'unknown'
}

export function sameSearchScope(query, candidate) {
  return (query.season != null || query.part != null) && query.season === candidate.season &&
    query.part === candidate.part && query.base.length >= 2 && query.base === candidate.base
}

// 明确搜某一季但未指定分篇时，分篇别名不能代表整季。
export function isUnrequestedPart(query, candidate) {
  return query.season != null && query.part == null && candidate.part != null
}

export function matchesScopedTitle(query, candidate, aliases = [], originalTitle) {
  if ((query.season == null && query.part == null) || scopeRelation(query, candidate) === 'conflict') return false
  if (candidate.part != null && candidate.part !== query.part) {
    // Part 和 Cour 不默认等价；须由同条目的原名证明检索主体和同编号分段。
    const number = candidate.part.match(/^(?:part|cour)([1-9]\d?)$/)?.[1]
    return !!(originalTitle && number && (query.part === `part${number}` || query.part === `cour${number}`) &&
      sameSearchScope(query, searchScope(originalTitle)))
  }
  return sameSearchScope(query, candidate) || aliases.some((title) =>
    sameSearchScope(query, searchScope(title)) ||
    (query.season != null && query.season === candidate.season && !query.part && query.base.length >= 2 &&
      numberedAliasMatches(query, title)))
}

function numberedAliasMatches(query, title) {
  // 只有正名明确标注季号时才解释别名末尾数字，不把原片名编号变成季度。
  const text = title.normalize('NFKC').trim()
  const suffix = text.match(/[\s:-]+([IVX]{1,4}|\d{1,2})$|(?<=\p{Script=Han})(\d{1,2})$/iu)
  if (!suffix) return false
  const value = suffix[1] ?? suffix[2]
  const season = Number(value) || ROMAN.indexOf(value.toUpperCase()) + 1
  return season === query.season && searchTitleKey(text.slice(0, suffix.index)) === query.base
}
