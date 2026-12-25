import type { BiliItem, Season, SourceLink, Work } from '@/types'
import { db } from '@/db'
import { compareEpisodeRange, matchSearchItems } from '@/lib/crossSource'
import { primarySourceKey, sourceIdOf, sourceItemKey, slotOf } from '@/lib/source'
import { nextSourceLinkAt } from '@/lib/sourceLink'
import { isStandaloneItem } from '@/lib/standalone'
import { seriesKey } from '@/lib/text'
import { readSeasonNo, releaseYear, searchScope } from '@/lib/searchScope'
import { literalTitle, searchTitleKey } from '../../shared/search-title.mjs'

export function sourceMetadata(item: BiliItem) {
  return {
    sourceTitle: item.title,
    sourceSeriesTitle: item.seriesTitle,
    sourceYear: item.yearSeason,
    sourceAliases: [...new Set([item.originalTitle, ...item.catalogAliases ?? [], ...item.searchAliases ?? []]
      .filter((s): s is string => !!s && s !== item.title))],
    mediaType: item.type,
  }
}

export function libraryItem(work: Work, season: Season): BiliItem {
  const label = season.label?.trim()
  const suffix = label && (season.kind === 'extra' || (readSeasonNo(label) ?? 2) > 1) && !work.title.includes(label)
  return {
    title: season.sourceTitle || season.entryTitle || (suffix ? `${work.title} ${label}` : work.title),
    seriesTitle: season.sourceSeriesTitle,
    seasonId: sourceIdOf(season) ?? 0, source: season.source ?? 'bili', pageUrl: season.pageUrl,
    type: season.mediaType ?? work.type, sourceTypeLabel: season.sourceTypeLabel,
    standalone: season.kind === 'extra', catalogAliases: season.sourceAliases,
    yearSeason: season.sourceYear === undefined ? work.yearSeason : season.sourceYear,
    cover: season.coverUrl ?? work.coverUrl, totalEps: season.totalEps, airedEps: season.airedEps,
    episodes: season.episodes ?? undefined, indexShow: '', styles: '',
  }
}

export function searchableNames(w: Work, s: Season) {
  return [w.title, w.titleOriginal, ...w.aliases ?? [], s.entryTitle, s.sourceTitle, s.sourceSeriesTitle, ...s.sourceAliases ?? [],
    ...s.sourceLinks?.map(link => link.title) ?? [], s.label, s.label && `${w.title} ${s.label}`]
    .filter((x): x is string => !!x)
}

interface Entry { work: Work; season: Season; item: BiliItem }
export type LibraryMatch = {
  kind: 'stored' | 'linked' | 'same' | 'covered' | 'overlap' | 'possible' | 'unverified' | 'ambiguous'
  entry: Entry
  range?: { start: number; end: number }
}

export function isOwned(hit?: LibraryMatch) {
  return !!hit && ['stored', 'linked', 'same', 'covered'].includes(hit.kind)
}

export function matchLabel(hit: LibraryMatch) {
  if (hit.kind === 'ambiguous') return '库内有多条可能对应的记录，请先核对'
  if (hit.kind === 'unverified') return '可能与库内合集重叠，分集资料不足'
  if (hit.kind === 'overlap') return '与库内分篇重叠，需核对合集'
  if (hit.kind === 'possible') return '库内有同名记录，需核对版本'
  if (hit.range) return `已包含在合集第 ${hit.range.start}–${hit.range.end} 集`
  return hit.kind === 'same' ? '分集已核对，库内已有其他来源' : hit.kind === 'linked' ? '已关联来源' : '已在库'
}

// 系列只决定挂在哪部作品下，不能据此判定内容相同。
export function seriesHost(item: BiliItem, works: Work[]): Work | undefined {
  const extra = isStandaloneItem(item)
  const numbered = readSeasonNo(item.title)
  const chapter = item.catalogAliases?.find(name => /第[一二三四五六七八九十0-9]+篇章$/.test(name))
  if (!item.seriesTitle && !extra && !numbered && !chapter) return
  const key = chapter ? searchScope(chapter).base : literalTitle(item.seriesTitle || seriesKey(item.title))
  const hosts = works.filter(w => !w.deletedAt && w.type !== 'movie' && w.type !== 'ova' &&
    [w.title, w.titleOriginal, ...w.aliases ?? []].some(name => {
      if (!name || literalTitle(name) === literalTitle(item.title)) return false
      if (literalTitle(name) === key) return true
      return extra && name.length >= 2 && item.title.startsWith(name) && /^[\s:：·・—]/.test(item.title.slice(name.length))
    }))
  return hosts.length === 1 ? hosts[0] : undefined
}

/** 索引只来自当前活跃的本地记录。候选消失或数据源超时不能改变已确认的关联。 */
export function libraryIndex(works: Work[], seasons: Season[]) {
  const live = new Map(works.filter(w => !w.deletedAt).map(w => [w.id, w]))
  const sources = new Map<string, LibraryMatch>()
  function register(key: string, hit: LibraryMatch) {
    const prior = sources.get(key)
    sources.set(key, prior && prior.entry.season.id !== hit.entry.season.id ? { kind: 'ambiguous', entry: prior.entry } : hit)
  }
  const names = new Map<string, Entry[]>()
  const confirmed = new Map<string, BiliItem | null>()
  // 前缀仅缩小候选集，连写的篇名和带分隔符的篇名走同一套完整核对。
  const rootOf = (item: BiliItem) => searchTitleKey(item.seriesTitle || item.title).slice(0, 2)
  const roots = new Map<string, Entry[]>()
  function add(work: Work, season: Season) {
    const entry = { work, season, item: libraryItem(work, season) }
    const root = rootOf(entry.item)
    const family = roots.get(root) ?? []
    family.push(entry)
    roots.set(root, family)
    const primary = primarySourceKey(season)
    if (primary) register(primary, { kind: 'stored', entry })
    for (const { key, title, start, end } of season.sourceLinks ?? []) {
      const fields = /^(bili|bgm|iqiyi):(\d+)$/.exec(key)
      if (fields) {
        const name = literalTitle(title)
        const total = start && end ? end - start + 1 : season.totalEps
        confirmed.set(name, confirmed.has(name) ? null : {
          ...entry.item, title, source: fields[1] as BiliItem['source'], seasonId: Number(fields[2]),
          totalEps: total, airedEps: null, episodes: undefined, pageUrl: null,
        })
      }
      register(key, { kind: 'linked', entry,
        range: start && end ? { start, end } : undefined })
    }
    const key = literalTitle(entry.item.title)
    const bucket = names.get(key) ?? []
    bucket.push(entry)
    names.set(key, bucket)
  }
  for (const s of seasons) {
    const work = live.get(s.workId)
    if (work) add(work, s)
  }

  function exact(input: string) {
    const key = literalTitle(input)
    const bucket = names.get(key)
    if (!bucket) return confirmed.get(key) ?? undefined
    if (bucket.length !== 1) return
    const { item, season } = bucket[0]
    // 不让同名短片或只剩第一季默认标签的旧记录挡住主体检索。
    if (!item.seasonId || (!season.sourceTitle && !season.entryTitle && season.order !== 1)) return
    if (isStandaloneItem(item)) {
      if (!season.sourceTitle || (item.title === bucket[0].work.title && !/\b(?:OVA|OAD|SP)\b|番外|剧场版|特别篇|\s/.test(item.title))) return
    } else if (item.totalEps === 1 || item.catalogAliases?.some(name => /篇$/.test(name))) return
    return item
  }

  function match(item: BiliItem): LibraryMatch | undefined {
    const stored = sources.get(sourceItemKey(item))
    if (stored) return stored
    const key = literalTitle(item.title)
    const year = releaseYear(item)
    const possible: Entry[] = []
    const evidence: LibraryMatch[] = []
    const root = rootOf(item)
    const candidates = new Set([...(roots.get(root) ?? []), ...(names.get(key) ?? [])])
    let unresolved: Entry | undefined
    for (const entry of candidates) {
      const old = entry.item
      if (isStandaloneItem(old) !== isStandaloneItem(item)) continue
      if (old.type !== item.type && old.type !== 'other' && item.type !== 'other') continue
      const sameName = literalTitle(old.title) === key
      if (slotOf(old) !== slotOf(item)) {
        const range = compareEpisodeRange(old, item)
        if (range && range !== 'unverified') { evidence.push({ kind: 'covered', entry, range }); continue }
        const inverse = compareEpisodeRange(item, old)
        if (inverse && inverse !== 'unverified') { evidence.push({ kind: 'overlap', entry }); continue }
        if (range || inverse) unresolved = entry
      }
      if (!sameName || (year && releaseYear(old) && year !== releaseYear(old))) continue
      if (old.episodes?.length && item.episodes?.length && matchSearchItems([old, item]).has(item)) {
        evidence.push({ kind: 'same', entry })
      } else possible.push(entry)
    }
    const overlap = evidence.find(hit => hit.kind === 'overlap')
    if (overlap) return overlap
    if (evidence.length === 1) return evidence[0]
    if (evidence.length || possible.length > 1) return { kind: 'ambiguous', entry: evidence[0]?.entry ?? possible[0] }
    if (unresolved) return { kind: 'unverified', entry: unresolved }
    if (possible.length) return { kind: 'possible', entry: possible[0] }
  }
  return { add, exact, match }
}

export function canSwitchVerifiedSource(hit: LibraryMatch | undefined, seasonId: string) {
  return hit?.entry.season.id === seasonId && !hit.range && (hit.kind === 'linked' || hit.kind === 'same')
}

export async function readLibrary() {
  const [works, seasons] = await Promise.all([db.works.toArray(), db.seasons.toArray()])
  return { works, seasons, index: libraryIndex(works, seasons) }
}

/** Shared by the collection UI and a confirmed assistant action. Never remove the primary source. */
export async function unlinkSeasonSource(workId: string, seasonId: string, key: string, expected?: SourceLink, expectedVersion?: number) {
  return db.transaction('rw', db.works, db.seasons, async () => {
    const work = await db.works.get(workId)
    const season = await db.seasons.get(seasonId)
    const link = season?.sourceLinks?.find(entry => entry.key === key)
    if (!work || work.deletedAt || !season || season.workId !== workId || !link || primarySourceKey(season) === key ||
      (expected && (JSON.stringify(link) !== JSON.stringify(expected) || season.sourceLinkAt?.[key] !== expectedVersion))) {
      throw new Error('来源关联已变化，请重新核对')
    }
    const at = nextSourceLinkAt(season, Date.now(), key)
    await db.seasons.update(seasonId, { sourceLinks: season.sourceLinks?.filter(entry => entry.key !== key),
      sourceLinkAt: { ...season.sourceLinkAt, [key]: at }, updatedAt: at, progressAt: season.progressAt ?? season.updatedAt })
  })
}

export async function changeSourceLink(item: BiliItem, target: string, remove = false) {
  return db.transaction('rw', db.works, db.seasons, async () => {
    const { index } = await readLibrary()
    const hit = index.match(item)
    if (!hit || hit.entry.season.id !== target || (remove ? hit.kind !== 'linked' : !['covered', 'same', 'possible'].includes(hit.kind))) {
      throw new Error('库内记录已变化，请重新核对')
    }
    const s = hit.entry.season
    const key = sourceItemKey(item)
    if (remove) return unlinkSeasonSource(hit.entry.work.id, target, key)
    const links: SourceLink[] = (s.sourceLinks ?? []).filter(link => link.key !== key)
    if (!hit.range && s.totalEps && item.totalEps && s.totalEps !== item.totalEps) throw new Error('集数范围不同，不能直接关联')
    links.push({ key, title: item.title, ...hit.range })
    const at = nextSourceLinkAt(s, Date.now(), key)
    await db.seasons.update(target, {
      sourceLinks: links, sourceLinkAt: { ...s.sourceLinkAt, [key]: at },
      updatedAt: at, progressAt: s.progressAt ?? s.updatedAt,
    })
  })
}
