import { isStandaloneItem } from '@/lib/standalone'
import { parseSearchEdition, searchScope } from '@/lib/searchScope'
import { sourceItemKey, sourceOf, type Source } from '@/lib/source'
import { normalizeTitle, solidChars } from '@/lib/text'
import type { BiliItem } from '@/types'
import { oneTitleEdit, searchTitleKey } from '../../shared/search-title.mjs'

const VARIANT = /(?:中配|粤配|粵配|台配|日配|国语|國語|普通话|普通話|粤语|粵語|日语|日語|英语|英語|韩语|韓語)(?:版|配音|配音版)?$|动态漫画|動態漫畫|动态漫|漫动画|重制版|重製版|重剪|剪辑版|剪輯版|编辑版|編輯版|合集|合订版|合訂版|加长版|加長版/
const EP_NUMBER = '(?:[0-9]+|[零〇一二三四五六七八九十百千两兩壹贰參]+)'
const PLACEHOLDER = new RegExp(`^(?:正片|预告|預告|片花|序章|最终回|最終回|大结局|大結局|上半集|下半集|(?:第|episode|ep|e)?${EP_NUMBER}(?:集|话|話|回|期|正片|预告|預告)?|(?:正片|预告|預告|片花)${EP_NUMBER})$`, 'u')

// 篇名、篇内编号、集号可能同时出现，例如「犀川幻紫林篇01 第1集」。
const CHAPTER_INDEX = new RegExp(`^.+?篇(?:第|episode|ep|e)?${EP_NUMBER}(?:集|话|話|回)?`, 'u')
function missingEpisodeTitle(name: string) {
  const body = name.replace(CHAPTER_INDEX, '')
  return !body || PLACEHOLDER.test(body)
}

function comparableTitle(item: BiliItem): string {
  const title = solidChars(normalizeTitle(item.title)).toLowerCase()
  return item.seasonId > 0 && item.type === 'tv' && !isStandaloneItem(item) && !VARIANT.test(title) ? title : ''
}

function provider(item: BiliItem): string {
  return sourceOf(item) === 'iqiyi' ? `iqiyi:${item.site || ''}` : sourceOf(item)
}

function namedEpisodes(item: BiliItem, work: string): Map<number, string> {
  const titles = new Map<number, string>()
  for (const ep of item.episodes ?? []) {
    if (!Number.isInteger(ep.no) || ep.no < 1) continue
    const name = solidChars(normalizeTitle(ep.title)).toLowerCase()
    const part = name.startsWith(work) ? name.slice(work.length)
      : name.endsWith(work) ? name.slice(0, -work.length) : name
    if (part.length < 3 || missingEpisodeTitle(part)) continue
    // 同一集号出现不同片名时，该集无法核对。
    titles.set(ep.no, titles.has(ep.no) && titles.get(ep.no) !== name ? '' : name)
  }
  return titles
}

function sameScope(a: BiliItem, b: BiliItem): boolean {
  const total = a.totalEps
  return total != null && Number.isInteger(total) && total >= 2 && total === b.totalEps &&
    [a, b].every((item) => (item.airedEps ?? 0) <= total && !item.episodes?.some((ep) => ep.no > total))
}

function sameEpisodes(a: Map<number, string>, b: Map<number, string>, total: number): boolean {
  const names = new Set<string>()
  let later = false
  for (const [no, name] of a) {
    if (!name || name !== b.get(no)) continue
    names.add(name.replace(/\d+/g, ''))
    if (no > total / 2) later = true
  }
  return names.size >= 2 && later
}

function titleBuckets(items: BiliItem[]): Map<string, BiliItem[]> {
  const buckets = new Map<string, BiliItem[]>()
  for (const item of items) {
    const title = comparableTitle(item)
    if (!title) continue
    const bucket = buckets.get(title)
    if (bucket) bucket.push(item)
    else buckets.set(title, [item])
  }
  return buckets
}

function coverageScope(item: BiliItem) {
  if (!comparableTitle(item) || /\bSP\b|短片|短篇动画/i.test(item.title) ||
      /^(?:OVA|OAD|SP|短片|短篇动画)$/i.test(item.sourceTypeLabel?.normalize('NFKC').trim() ?? '')) return null
  // 季号后的破折号副标题可以不同；季号之前的系列名必须完整一致。
  const title = normalizeTitle(item.title)
  const head = title.split(/\s+[-–—]\s*/u, 1)[0]
  const final = /(?:最终季|最終季|\bfinal\s+season)$/i.test(head)
  return { ...searchScope(final ? head.replace(/(?:最终季|最終季|\bfinal\s+season)$/i, '') : head), final }
}

// 空串是同名正片，null 是无法确认主体。篇名只用于筛选候选、核对分集前缀。
function chapterOf(item: BiliItem, base: string): string | null {
  const series = searchTitleKey(item.seriesTitle ?? '')
  if (series && series !== base) return null
  const title = searchTitleKey(item.title)
  if (title === base) return ''
  const chapter = title.startsWith(base) ? title.slice(base.length) : series ? title : ''
  if (!series && !chapter.endsWith('篇')) {
    const head = normalizeTitle(item.title).split(/[\s·・:—–-]/, 1)[0]
    if (searchTitleKey(head) !== base) return null
  }
  const label = chapter.replace(/篇$/, '')
  return /^\p{Script=Han}{2,}$/u.test(label) ? label : null
}

function completeTitles(item: BiliItem): string[] | null {
  const total = item.totalEps
  if (total == null || total < 2 || item.episodes?.length !== total ||
      (item.airedEps != null && item.airedEps !== total)) return null
  const titles: string[] = []
  for (const { no, title } of item.episodes) {
    if (!Number.isInteger(no) || no < 1 || no > total || titles[no - 1] !== undefined) return null
    titles[no - 1] = searchTitleKey(title)
  }
  return titles
}

// 只剥与本篇相符的前缀，且篇内编号必须与待核对的位置一致。
function episodeBody(name: string, base: string, chapter: string, no: number) {
  if (name.startsWith(base)) name = name.slice(base.length)
  const prefix = name.match(/^(.+?)篇(\d+)/u)
  if (prefix) {
    if (prefix[1] !== chapter || Number(prefix[2]) !== no) return ''
    name = name.slice(prefix[0].length)
  } else if (chapter && name.startsWith(chapter)) {
    name = name.slice(chapter.length).replace(/^篇/, '')
  }
  if (name.endsWith(base)) name = name.slice(0, -base.length)
  return name.length >= 3 && !missingEpisodeTitle(name) ? name : ''
}

/** 未取得足够的分集资料与已排除重叠是两种结果。 */
export function compareEpisodeRange(bundle: BiliItem, part: BiliItem) {
  if (bundle.totalEps === 1 || part.totalEps === 1 ||
      (part.totalEps && bundle.totalEps && part.totalEps >= bundle.totalEps)) return null
  const scope = coverageScope(bundle), other = coverageScope(part)
  if (!scope || !other || scope.part || other.part || scope.base.length < 2 || provider(bundle) === provider(part)) return null
  let chapter = ''
  if (scope.season == null) {
    if (scope.final || other.final || other.season != null || chapterOf(bundle, scope.base) !== '') return null
    const label = chapterOf(part, scope.base)
    if (label == null) return null
    chapter = label
  } else if (scope.base !== other.base ||
      !(other.season === scope.season || other.season === scope.season + 1 || other.final)) return null

  const all = completeTitles(bundle), reference = completeTitles(part)
  if (!all || !reference) return scope.season == null ? 'unverified' as const : null
  const body = (name: string, i: number) => episodeBody(name, scope.base, chapter, i + 1)
  const names = reference.map(body)
  if (names.includes('') || new Set(names.map(name => name.replace(/\d+/g, ''))).size < 2 ||
      all.some(name => missingEpisodeTitle(name.replace(scope.base, '')))) return 'unverified' as const
  let result = null
  for (let offset = 0; offset <= all.length - names.length; offset++) {
    if (!names.every((name, i) => body(all[offset + i], i) === name)) continue
    if (result) return 'unverified' as const
    result = { start: offset + 1, end: offset + names.length }
  }
  return result
}

/** 仅返回唯一、逐集吻合的严格子区间。起止均为合集内从 1 开始的集号。 */
export function verifiedEpisodeRange(bundle: BiliItem, part: BiliItem) {
  const range = compareEpisodeRange(bundle, part)
  return range === 'unverified' ? null : range
}

function coverageCandidates(items: BiliItem[], keyword: string, details?: ReadonlyMap<string, BiliItem>) {
  const requested = searchScope(keyword)
  if (requested.part || requested.base.length < 2 || parseSearchEdition(keyword)) return []
  const unnumbered = requested.season == null
  const scoped = items.flatMap(item => {
    const scope = coverageScope(item)
    if (!scope || scope.part) return []
    const chapter = unnumbered ? chapterOf(item, requested.base) : ''
    if (chapter == null || (unnumbered ? scope.season != null || scope.final : scope.base !== requested.base)) return []
    const detail = details?.get(sourceItemKey(item)) ?? item
    const total = detail.totalEps
    return total != null && Number.isInteger(total) && total >= 2
      ? [{ item, detail, total, source: provider(item), scope, chapter }] : []
  })
  const season = scoped.filter(x => !x.chapter && x.scope.season === requested.season)
  const next = scoped.filter(x => unnumbered ? x.chapter : x.scope.final || x.scope.season === requested.season! + 1)
  return season.flatMap(bundle => season.flatMap(single => {
    if (single.source === bundle.source || single.total >= bundle.total) return []
    if (unnumbered && season.some(x => x !== single && x.source === single.source && x.total === single.total)) return []
    const tails = next.filter(candidate => candidate.source === single.source &&
      (!unnumbered || single.total + candidate.total === bundle.total))
    if (tails.length !== 1 || single.total + tails[0].total !== bundle.total) return []
    return [{ bundle, single, next: tails[0], unnumbered }]
  }))
}

function matchesRange(bundle: Map<number, string>, reference: Map<number, string>, total: number, offset: number) {
  const names = new Set<string>()
  for (const [no, name] of reference) {
    if (name && no <= total && bundle.get(no + offset) === name) names.add(name.replace(/\d+/g, ''))
  }
  const last = reference.get(total)
  const actual = bundle.get(offset + total)
  if (!last || !actual) return false
  if (last === actual) return names.size >= 2
  return names.size >= 1 && !names.has(last.replace(/\d+/g, '')) &&
    last.length >= 8 && actual.length === last.length && oneTitleEdit(actual, last)
}

export function seasonCoverage(items: BiliItem[], keyword: string, details?: ReadonlyMap<string, BiliItem>) {
  const result = new Map<BiliItem, BiliItem[]>()
  for (const { bundle, single, next, unnumbered } of coverageCandidates(items, keyword, details)) {
    if (unnumbered) {
      if (verifiedEpisodeRange(bundle.detail, single.detail)?.start !== 1 ||
          verifiedEpisodeRange(bundle.detail, next.detail)?.start !== single.total + 1) continue
      result.set(bundle.item, [...(result.get(bundle.item) ?? []), single.item, next.item])
      continue
    }
    if (![bundle, single, next].every(({ detail, total }) =>
      (detail.airedEps == null || detail.airedEps === total) && !detail.episodes?.some(ep => ep.no > total))) continue
    const names = ({ detail }: typeof bundle) => namedEpisodes(detail, solidChars(normalizeTitle(detail.title)).toLowerCase())
    const combined = names(bundle)
    if (!matchesRange(combined, names(single), single.total, 0) || !matchesRange(combined, names(next), next.total, single.total)) continue
    result.set(bundle.item, [...(result.get(bundle.item) ?? []), single.item])
  }
  return result
}

export function prioritizeSeasonCoverage(items: BiliItem[], coverage: ReadonlyMap<BiliItem, BiliItem[]>) {
  if (!coverage.size) return items
  const visible = new Set(items)
  const placed = new Set<BiliItem>()
  return items.flatMap(item => [...(coverage.get(item) ?? []), item].filter(candidate => {
    if (!visible.has(candidate) || placed.has(candidate)) return false
    placed.add(candidate)
    return true
  }))
}

/** 按相关度挑少量同名候选补详情，聚合条目沿用已有的补全流程。 */
export function crossSourceDetails(items: BiliItem[], keyword = ''): BiliItem[] {
  const pending = new Set<BiliItem>()
  for (const parts of coverageCandidates(items, keyword)) {
    const missing = [parts.bundle, parts.single, parts.next].filter(({ item, total }) => {
      if (sourceOf(item) === 'iqiyi' || item.detailsCheckedAt) return false
      if (parts.unnumbered) {
        const titles = completeTitles(item)
        return !titles || titles.some((name, i) => {
          const inBundleTail = item === parts.bundle.item && i >= parts.single.total
          const chapter = inBundleTail || item === parts.next.item ? parts.next.chapter : ''
          return !episodeBody(name, parts.bundle.scope.base, chapter, inBundleTail ? i + 1 - parts.single.total : i + 1)
        })
      }
      const names = namedEpisodes(item, solidChars(normalizeTitle(item.title)).toLowerCase())
      return !names.get(total) || [...names.values()].filter(Boolean).length < 2
    }).map(({ item }) => item).filter(item => !pending.has(item))
    if (pending.size + missing.length <= 4) for (const item of missing) pending.add(item)
  }
  for (const [title, bucket] of titleBuckets(items)) {
    if (new Set(bucket.map(provider)).size < 2) continue
    for (const item of bucket) {
      if (pending.size === 4) return [...pending]
      if (sourceOf(item) === 'iqiyi' || item.detailsCheckedAt) continue
      if (!bucket.some((other) => provider(item) !== provider(other) &&
        (item.totalEps == null || other.totalEps == null || item.totalEps === other.totalEps))) continue
      const names = namedEpisodes(item, title)
      if (item.totalEps != null && sameEpisodes(names, names, item.totalEps)) continue
      pending.add(item)
      if (pending.size === 4) return [...pending]
    }
  }
  return [...pending]
}

/** 完整季度标题相符、范围相容，并且至少两个具体片名在同集号吻合。
 * 仅对组内逐对成立、且无其他匹配对象的条目归拢，代表沿用搜索相关度。
 */
export function matchSearchItems(
  items: BiliItem[], details?: ReadonlyMap<string, BiliItem>,
): Map<BiliItem, BiliItem[]> {
  const result = new Map<BiliItem, BiliItem[]>()
  for (const [title, bucket] of titleBuckets(items)) {
    if (bucket.length < 2) continue
    const candidates = bucket.map((item) => {
      const detail = details?.get(sourceItemKey(item)) ?? item
      return { item, detail, names: namedEpisodes(detail, title), source: provider(item), matches: new Set<number>() }
    })
    for (const [i, a] of candidates.entries()) {
      for (let j = i + 1; j < candidates.length; j++) {
        const b = candidates[j]
        if (a.source === b.source || !sameScope(a.detail, b.detail) ||
            !sameEpisodes(a.names, b.names, a.detail.totalEps!)) continue
        a.matches.add(j)
        b.matches.add(i)
      }
    }
    for (const [i, candidate] of candidates.entries()) {
      if (result.has(candidate.item) || !candidate.matches.size) continue
      const members = candidates.filter((_, j) => i === j || candidate.matches.has(j))
      if (!members.every((member) => member.matches.size === members.length - 1 &&
          [...member.matches].every((j) => j === i || candidate.matches.has(j)))) continue
      const group = members.map(({ item }) => item)
      for (const item of group) result.set(item, group)
    }
  }
  return result
}

/** 这一组是不是真有多个源（只有一个源的不用折叠） */
export function distinctSources(items: BiliItem[]): Source[] {
  const out: Source[] = []
  for (const it of items) {
    const s = sourceOf(it)
    if (!out.includes(s)) out.push(s)
  }
  return out
}

/** 变体上那一行小字：集数不一样正是要让人看见的 */
export function variantEps(it: BiliItem): string {
  if (it.totalEps != null) return `${it.totalEps} 集`
  if (it.airedEps != null) return `更新至 ${it.airedEps} 集`
  const show = (it.indexShow ?? '').trim()
  return show || '集数未知'
}

/** 归拢之后可选的一个统一源：整组尽量用同一家收，别在搜索页就把源搞混 */
export function unifySource(
  items: BiliItem[],
  variantsOf: Map<string, BiliItem[]>,
  home: Source | null
): BiliItem[] {
  if (items.length < 2) return items
  const order: Source[] = ['bili', 'bgm', 'iqiyi']
  const coverage = (s: Source) =>
    items.filter((it) =>
      (variantsOf.get(sourceItemKey(it)) ?? [it]).some((v) => sourceOf(v) === s)
    ).length
  let best: Source | null = null
  let bestScore = -1
  for (const s of order) {
    const cover = coverage(s)
    if (!cover) continue
    // 覆盖得最全的那家优先；同覆盖时用库里已经在用的那家
    const score = cover * 10 + (s === home ? 5 : 0) + (s === 'bili' ? 1 : 0)
    if (score > bestScore) {
      bestScore = score
      best = s
    }
  }
  if (!best) return items
  return items.map(
    (it) => (variantsOf.get(sourceItemKey(it)) ?? [it]).find((v) => sourceOf(v) === best) ?? it
  )
}
