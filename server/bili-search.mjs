import { searchTitleKey, titleMatchGrade } from '../shared/search-title.mjs'
import { toSimplified, toTraditional } from './search-script.mjs'

export async function searchBiliVariants(keyword, search) {
  const items = await search(keyword)
  if (items.length) return { items, usedQuery: keyword }

  const traditional = toTraditional(keyword)
  const alternate = traditional === keyword ? toSimplified(keyword) : traditional
  if (alternate === keyword) return { items, usedQuery: keyword }

  const found = await search(alternate)
  return { items: found, usedQuery: found.length ? alternate : keyword }
}

const extraLabel = /剧场版|劇場版|电影版|\b(?:OVA|OAD|SP)\d*\b|特别篇|特別篇|特典|番外|外传|外傳/i
const movieLabel = /剧场版|劇場版|电影版/
const typeLabel = (text) => text.match(/\b(OVA|OAD|SP)\s*(\d*)\b/i)
const matchesRequestedType = (label, requested) => {
  const found = String(label ?? '').match(/^(OVA|OAD|SP)\s*(\d*)$/i)
  return !!found && found[1].toUpperCase() === requested[1].toUpperCase() &&
    (!requested[2] || requested[2] === found[2])
}
const baseQuery = (text) => text.replace(extraLabel, ' ').trim().split(/\s+/)[0] || text.trim()

function explicitRelatedTitle(keyword, anchor, baseTitle) {
  const query = searchTitleKey(keyword)
  const base = searchTitleKey(baseTitle || anchor?.title)
  const title = searchTitleKey(anchor?.title)
  if (base.length < 1 || !query.startsWith(base) || query.length - base.length < 2 ||
      (title !== base && !title.startsWith(query))) return false
  const suffix = query.slice(base.length)
  return !/^(?:第?[一二三四五六七八九十\d]+[季期]|season\d{1,2}|s\d{1,2})$/i.test(suffix)
}

function matchesRelatedItem(keyword, item) {
  if (titleMatchGrade(keyword, item)) return true
  if (!item.standalone || !item.seriesTitle) return false

  const queryKey = searchTitleKey(keyword)
  const seriesKey = searchTitleKey(item.seriesTitle)
  if (seriesKey.length < 2 || !queryKey.startsWith(seriesKey)) return false

  const requestedType = typeLabel(keyword)
  if (requestedType) {
    if (queryKey.slice(seriesKey.length) !== searchTitleKey(requestedType[0] + requestedType[2])) return false
    return matchesRequestedType(item.sourceTypeLabel, requestedType)
  }

  const itemKey = searchTitleKey(item.title)
  return queryKey.length > seriesKey.length && itemKey.startsWith(queryKey)
}

export async function searchBiliCatalog(keyword, search, details) {
  const original = await searchBiliVariants(keyword, search)
  const hasMatch = (items) => items.some((item) => matchesRelatedItem(keyword, item))
  const markedRequest = extraLabel.test(keyword)
  if (hasMatch(original.items) && !markedRequest && !original.items.some((item) => item.standalone)) return original

  const base = baseQuery(keyword)
  const key = searchTitleKey(base)
  if (!key) return original
  const items = new Map(original.items.map((item) => [item.seasonId, item]))
  const queryKey = searchTitleKey(keyword)
  const anchorOf = () => [...items.values()].find((item) => searchTitleKey(item.title) === key) ??
    [...items.values()].find((item) => {
      const title = searchTitleKey(item.title)
      return title.length >= 2 && queryKey.startsWith(title)
    }) ??
    (key.length >= 2 ? [...items.values()].find((item) => searchTitleKey(item.title).startsWith(key)) : undefined)
  let usedQuery = original.usedQuery
  const folded = keyword.normalize('NFKC')
  const retry = key !== searchTitleKey(keyword) ? base : folded !== keyword ? folded : null
  if (!anchorOf() && retry) {
    try {
      let alternate = await searchBiliVariants(retry, search)
      if (!alternate.items.length && /^[A-Z]$/.test(retry)) {
        const low = retry.toLowerCase()
        alternate = { items: await search(low), usedQuery: low }
      }
      for (const item of alternate.items) if (!items.has(item.seasonId)) items.set(item.seasonId, item)
      if (!original.items.length && alternate.items.length) usedQuery = alternate.usedQuery
    } catch (error) {
      if (!original.items.length) throw error
    }
  }

  const anchor = anchorOf()
  const relatedRequest = markedRequest || (anchor && (anchor.standalone || explicitRelatedTitle(keyword, anchor, base)))
  if (anchor && relatedRequest) {
    const root = await details(anchor.seasonId)
    if (root?.item.seasonId === anchor.seasonId) {
      const seriesTitle = root.item.seriesTitle || anchor.seriesTitle || root.item.title || anchor.title
      items.set(anchor.seasonId, { ...anchor, ...root.item, seriesTitle })
      const requestedType = typeLabel(keyword)
      const related = (Array.isArray(root.related) ? root.related : [])
        .filter(({ season_id, season_title }) => !items.has(season_id) && (requestedType
          ? matchesRequestedType(season_title, requestedType)
          : movieLabel.test(keyword) ? movieLabel.test(season_title) : extraLabel.test(season_title)))
        .slice(0, 4)
      const found = await Promise.all(related.map(async ({ season_id }) => {
        const detail = await details(season_id)
        return detail?.item.seasonId === season_id ? detail.item : null
      }))
      for (const item of found) {
        if (!item) continue
        const relatedItem = { ...item, seriesTitle: item.seriesTitle || seriesTitle }
        if (matchesRelatedItem(keyword, relatedItem)) items.set(item.seasonId, relatedItem)
      }
    }
  }
  return { items: [...items.values()], usedQuery }
}

export function biliSearchAliases(title, ...aliases) {
  const names = [title, ...aliases].filter((value) => typeof value === 'string')
    .map((name) => name.replace(/<[^>]+>/g, '').trim()).filter(Boolean)
  return [...new Set(names.flatMap((name) => [name, toTraditional(name), toSimplified(name)]))]
    .filter((name) => name !== title)
}
