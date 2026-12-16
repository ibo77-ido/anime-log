export function literalTitle(title) {
  return (typeof title === 'string' ? title : '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

export function searchTitleKey(title) {
  return literalTitle(title).replace(/\u222c/g, '\u222b\u222b')
    .replace(/[^\p{L}\p{N}\u222b\u266d\u266f]/gu, '')
}

// 重复的句末符号可能是条目完整标题的一部分。
const trailingMarker = (title) => literalTitle(title).match(/(?:!{2,}|\?{2,})$/)?.[0]

export function titleMatchGrade(query, item) {
  const q = searchTitleKey(query)
  if (!q) return 0
  if (literalTitle(query) === literalTitle(item.title)) return 3
  const marker = trailingMarker(query)
  if (q === searchTitleKey(item.title) && marker === trailingMarker(item.title)) return 2
  if (item.searchAliases?.some((a) => searchTitleKey(a) === q && marker === trailingMarker(a))) return 1
  return 0
}

export function catalogAliasMatches(query, item) {
  const key = literalTitle(query)
  return !!key && (item.catalogAliases?.some((alias) => literalTitle(alias) === key) ?? false)
}

export function matchesTitleSubtitle(query, title) {
  const parts = query.normalize('NFKC').trim().match(/^(\p{Script=Han}{2,24})(?:\s*[-:\u2013\u2014]\s*|\s+)(\p{Script=Han}{3,24})([!?]*)$/u)
  if (!parts || /^(剧场版|劇場版|电影版|電影版|动画版|動畫版|番外篇|特别篇|特別篇|总集篇|總集篇|终章篇|終章篇)$/.test(parts[2])) return false
  // 两段必须在同一条目的正式标题里；不能拼接同系列的不同作品。
  const candidate = title.normalize('NFKC').trim().match(/^(\p{Script=Han}{2,40})\s*[-:\u2013\u2014]\s*(\p{Script=Han}{3,24})([!?]*)[\s\-\u2013\u2014]*$/u)
  return !!candidate && candidate[1].startsWith(parts[1]) && candidate[2] === parts[2] &&
    trailingMarker(parts[3]) === trailingMarker(candidate[3])
}

const titleCode = (title) => literalTitle(title).match(/^(\p{Script=Han}{2,24})([a-z][a-z0-9]{1,11})$/u)

export function matchesTitleCode(query, item) {
  const parts = titleCode(query)
  if (!parts || /^(?:tv|ova|oad|ona|sp|pv|cm|op|ed|hd|uhd|bd|dvd|web|movie|final)$/.test(parts[2])) return false
  const short = [...parts[1]]
  if (short.length > 8) return false
  return [item.title, ...(item.catalogAliases ?? [])].some((title) => {
    const full = titleCode(title)
    if (!full || parts[2] !== full[2] || !full[1].startsWith(short[0])) return false
    const chars = [...full[1]]
    if (chars.length > short.length * 2 + 5) return false
    // 代号必须完整相同，中文只能在这一条目名称内按字序缩写。
    let matched = 0
    for (const ch of chars) if (ch === short[matched]) matched++
    return matched === short.length
  })
}

export function knownBilingualTitle(query, item) {
  if (!item.catalogAliases?.length) return false
  const pair = query.normalize('NFKC').match(/^([^()]+)\((\p{Script=Han}{2,24})\)$/u)
  if (!pair || !catalogAliasMatches(pair[1], item)) return false
  const title = item.title.normalize('NFKC').match(/^(.+?)[\s:]+(\p{Script=Han}{2,24})$/u)
  if (!title || title[2] !== pair[2]) return false
  const stem = searchTitleKey(title[1]), alias = searchTitleKey(pair[1])
  // 两个完整名称必须来自同一条目，还要共享主体；仅命中括号内容不算。
  return stem.length >= 2 && alias.startsWith(stem) && /^\p{Script=Latin}{2,}$/u.test(alias.slice(stem.length))
}

export function readCatalogAliases(infobox) {
  if (!Array.isArray(infobox)) return []
  return [...new Set(infobox.filter((entry) => /^(别名|別名|简称|簡稱)$/.test(entry?.key))
    .flatMap(({ value }) => Array.isArray(value) ? value.map((entry) => entry?.v) : [value])
    .filter((value) => typeof value === 'string').map((value) => value.trim())
    .filter((value) => value.length >= 2 && value.length <= 200))].slice(0, 24)
}

export function oneTitleEdit(a, b) {
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false
  if ((a.match(/\p{Nd}+/gu)?.join('/') ?? '') !== (b.match(/\p{Nd}+/gu)?.join('/') ?? '')) return false
  if (a.length > b.length) [a, b] = [b, a]
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (i === a.length) return a.length !== b.length
  return a.length === b.length
    ? a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
    : a.slice(i) === b.slice(i + 1)
}
