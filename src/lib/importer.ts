import type { BiliItem, Status } from '@/types'
import { readSeasonNo } from '@/lib/guess'
import { isStandaloneItem } from '@/lib/standalone'
import { seriesKey } from '@/lib/text'
import { sourceItemKey } from '@/lib/source'
import { rankByRelevance } from '@/lib/query'
import { alternateTitleGrade, shortTitleEvidence, shortTypoEvidence } from '@/lib/searchEvidence'
import { isUnrequestedPart, matchSearchIntent, parseSearchEdition, releaseYear, requestedFilmMatch, scopeRelation, searchEditionGrade, searchItemScope, searchScope, specialType } from '@/lib/searchScope'
import { preferByOrder, slotOf, type SourceSlot } from '@/lib/sourcePrefs'
import { literalTitle, matchesTitleCode, matchesTitleSubtitle, oneTitleEdit, searchTitleKey as norm, titleMatchGrade } from '../../shared/search-title.mjs'
import { subtitleTypoMatches, typoTitleMatches } from '../../shared/search-typo.mjs'

export { parseImportText, type ParsedRow } from '@/lib/importText'

export interface ScoredItem {
  item: BiliItem
  score: number
}

// 弱候选只供手选；两字短称仅显示实际返回且有标题字面线索的条目。
export function canReviewFallback(input: string, { score, item }: ScoredItem): boolean {
  if (score > 0) return matchSearchIntent(input, searchScope(input), item).relation !== 'conflict'
  const query = norm(input)
  if (!/^\p{Script=Han}{2}$/u.test(query)) return false
  const title = norm(item.title)
  return title.includes(query) || (title.length === 3 && title[0] === query[0] && title[2] === query[1])
}

/**
 * 'library' = 这一部的任意一个来源已经在库里了。
 *
 * 单独一个状态而不是复用 'auto'：它不参与「导入 N 部」的计数，
 * 界面上也不该显示「导入」——已经记过了，再点一次只会让 commitImport 空转。
 */
export type RowStatus = 'auto' | 'review' | 'notfound' | 'library'

export interface ImportRow {
  input: string
  status: RowStatus
  /** 当前采用的条目（review 组里用户可改） */
  picked: BiliItem | null
  candidates: ScoredItem[]
  ambiguous?: boolean
  manual?: boolean
  sourceError?: boolean
  reason?: string
  canSeparate?: boolean
  separate?: boolean
  /** 命中库里已有的条目时记下是哪一条，界面用来显示来源 */
  inLibraryItem?: BiliItem | null
  watchedEps: number | null
  watchStatus?: Status
  /**
   * 用户点行取消的标记。
   * 默认全部导入（picked 已取最高分候选），点一下 = 不导入，再点 = 恢复。
   * 最终选中 = picked != null && !excluded。
   */
  excluded: boolean
}

function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  for (let i = 1; i <= m; i += 1) {
    const cur = [i]
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    prev = cur
  }
  return prev[n]
}

/** 相似度打分，0-100 */
export function scoreMatch(input: string, item: BiliItem): number {
  const q = norm(input)
  const t = norm(item.title)
  if (!q || !t) return 0

  const edition = parseSearchEdition(input)
  if (edition) {
    const grade = searchEditionGrade(edition, searchScope(edition.title), item)
    return !edition.year && grade === 3 && titleMatchGrade(input, item) >= 2 ? 100 : [0, 70, 85, 95][grade]
  }

  let base = 0
  const requested = searchScope(input)
  const { candidate, relation, scoped, special, confirmed } = matchSearchIntent(input, requested, item)
  const conflict = relation === 'conflict'
  const season = requested.season
  const candidateSeason = candidate.season
  const shape = (s: string) => s.match(/劇場版|剧场版|电影版|动态漫画?|漫动画|新版|新编集版|中配版|国语版|粤语版|正序版|前半|后半|終章|终章|\bOVA\b|\bOAD\b|番外篇?|特别篇|特典/i)?.[0].toLowerCase()
    ?.replace(/劇場版|电影版/g, '剧场版').replace(/动态漫画|漫动画/g, '动态漫').replace('終章', '终章')
  const expected = shape(input)
  const actual = shape(item.title) ?? (item.type === 'movie' ? '剧场版' : item.type === 'comic' ? '动态漫' : undefined)
  const grade = titleMatchGrade(input, item)
  const alternate = alternateTitleGrade(input, item)
  if (conflict && (grade || alternate)) return 70
  if (grade >= 2 && confirmed) return 100
  if (special && confirmed) return 95
  const alias = !conflict && alternate
  if ((grade === 1 || alias) && isUnrequestedPart(requested, candidate)) return 87
  if (grade === 1) {
    return !special && (season ?? 1) === (candidateSeason ?? 1) && (!requested.part || requested.part === candidate.part) &&
      (!expected || expected === actual) ? 100 : 82
  }
  /*
   * 用户把「第一季」写进了名字，而源里第一季就叫「XX」（没有季号）。
   *
   * 字面比较会把多出来的「第一季」当成不匹配，一路掉到 82 分的弱候选，
   * 于是一整批「第 N 季」都退回「候选需要确认」，用户设的来源顺序也就
   * 一次都用不上。季号 searchScope 已经解析过：**没有季号就是第一季**，
   * 这是唯一能这么推的情况——「第二季」对没有季号的条目、「第一季」对
   * 「2nd Season」这种换了写法的，都不在这里判满分，仍走后面的宽松打分。
   */
  if (!conflict && !special && season === 1 && !requested.part && !candidate.part && candidateSeason == null &&
      requested.base && requested.base === candidate.base && (!expected || expected === actual)) {
    return 100
  }
  // 条目登记的别名用于给候选，不把它当成无歧义的自动收录证据。
  if (alias) return 95
  if (scoped) return 90
  const film = conflict ? 0 : requestedFilmMatch(q, item)
  if (film) return film === 2 ? 92 : 91
  if (season == null && !requested.part && (matchesTitleSubtitle(input, item.title) || matchesTitleCode(input, item))) return 91
  const short = !conflict && shortTitleEvidence(input, item)
  if (short) return short === 2 ? 89 : 88
  if (subtitleTypoMatches(input, item.title) || shortTypoEvidence(input, item)) return 84
  if (!conflict && typoTitleMatches(input, item.title, true)) return 84
  if (Math.min(q.length, t.length) < 3) return 0
  if (t.startsWith(q)) base = 90
  else if (q.startsWith(t) || oneTitleEdit(q, t)) base = 82
  else if (t.includes(q) || q.includes(t)) base = 80
  else {
    const sim = 1 - levenshtein(q, t) / Math.max(q.length, t.length)
    base = sim >= 0.55 ? 55 + sim * 25 : 0
  }
  if (season !== candidateSeason && (season ?? candidateSeason ?? 0) > 1) base = Math.min(base, 79)
  if (conflict) base = Math.min(base, 79)
  if (expected !== actual) base = Math.min(base - (expected ? 0 : 20), 79)

  return Math.max(0, Math.min(100, Math.round(base)))
}

function isCollection(item: BiliItem) {
  return /合集|合[订訂]版|[总總]集篇/.test(`${item.title} ${item.sourceTypeLabel ?? ''} ${item.indexShow}`)
}

// 只比较已知总数，不能把连载进度当作分季范围。小幅差异可能只是特典计法不同。
function differentRange(a: BiliItem, b: BiliItem) {
  if (isCollection(a) !== isCollection(b)) return true
  const x = a.totalEps, y = b.totalEps
  return !!x && !!y && Math.max(x, y) >= Math.min(x, y) * 1.5
}

function versionConflict(a: BiliItem, b: BiliItem) {
  const year = releaseYear(a), otherYear = releaseYear(b)
  // 外站上架年份不能与目录首播年直接比较，但同源异年仍要手选。
  const compareYears = slotOf(a) === slotOf(b) || (a.source !== 'iqiyi' && b.source !== 'iqiyi')
  return (compareYears && year != null && otherYear != null && year !== otherYear) ||
    (a.type !== 'other' && b.type !== 'other' && a.type !== b.type) ||
    specialType(a) !== specialType(b) || differentRange(a, b) ||
    scopeRelation(searchItemScope(a), searchItemScope(b)) === 'conflict'
}

function sameWorkOtherSource(top: ScoredItem[]): boolean {
  const first = top[0].item
  const title = norm(first.title)
  const scope = searchItemScope(first)
  return top.every(({ item }, index) => {
    const candidate = searchItemScope(item)
    return norm(item.title) === title && (candidate.season ?? 1) === (scope.season ?? 1) && candidate.part === scope.part &&
      top.slice(0, index).every(({ item: other }) =>
        (slotOf(item) !== slotOf(other) || identityOf(item) === identityOf(other)) && !versionConflict(item, other))
  })
}

export function classify(
  input: string,
  items: BiliItem[],
  watchedEps: number | null,
  /** 默认来源顺序；不传就读用户在界面上设的那份 */
  order?: SourceSlot[],
  /** 这个条目是不是已经在库里了 */
  inLibrary?: (item: BiliItem) => boolean
): ImportRow {
  const scored: ScoredItem[] = items
    .filter((item) => Number.isSafeInteger(item.seasonId) && item.seasonId > 0)
    .map((item) => {
      const related = item.relatedSeasonQuery != null && literalTitle(item.relatedSeasonQuery) === literalTitle(input)
      const limit = related || item.fromTypoProbe || item.upcoming ? 95 : 100
      return { item, score: Math.min(scoreMatch(input, item), limit) }
    })
    .sort((a, b) => b.score - a.score || Number(!!a.item.fromTypoProbe) - Number(!!b.item.fromTypoProbe))

  const best = scored[0] ?? null
  if (best && best.score >= 70) {
    const tied = scored.filter((x) => x.score === best.score)
    // 明确的配音、年份可有多种写法。只复用版本一致、没有其他竞争版本的在库条目。
    const edition = parseSearchEdition(input)
    if (edition && inLibrary) {
      const exact = scored.filter(({ score, item }) => score >= 95 && !item.fromTypoProbe && !item.upcoming &&
        !item.relatedSeasonQuery && searchEditionGrade(edition, searchScope(edition.title), item) === 3)
      const owned = exact.find(({ item }) => inLibrary(item))
      if (owned && tied.every(x => exact.includes(x)) && sameWorkOtherSource(exact.map(({ item, score }) => ({
        item: { ...item, title: parseSearchEdition(item.title)?.title ?? item.title }, score,
      })))) {
        return { input, status: 'library', picked: null, inLibraryItem: owned.item, candidates: exact, watchedEps, excluded: false }
      }
    }
    if (best.score < 100) {
      // 单一、完整的登记别名可确认已有正片，不能用于自动新增或推断不同季度。
      const item = best.item
      if (tied.length === 1 && best.score === 95 && !edition && !item.fromTypoProbe && !item.upcoming &&
          !item.relatedSeasonQuery && !isStandaloneItem(item) && alternateTitleGrade(input, item) === 2 &&
          (searchScope(input).season ?? 1) === (searchItemScope(item).season ?? 1) &&
          matchSearchIntent(input, searchScope(input), item).confirmed && inLibrary?.(item)) {
        return { input, status: 'library', picked: null, inLibraryItem: item, candidates: [best], watchedEps, excluded: false }
      }
      // 候选的展示顺序跟首页一致；导入分数只决定能否确认，不能把弱候选顶上首位。
      const candidates = new Map(scored.filter((x) => x.score >= 70).map((x) => [x.item, x]))
      const ranked = rankByRelevance([...candidates.keys()], input).map((item) => candidates.get(item)!)
      return {
        input, status: 'review', picked: null, manual: true,
        ...(tied.length > 1 && { ambiguous: true }),
        candidates: ranked.filter((x, i) => i < 3 || x.score === best.score), watchedEps, excluded: false,
      }
    }
    // 同源的精确标点优先，但不能借此把异年版本、不同媒介或合集藏掉。
    const literal = tied.filter(({ item }) => titleMatchGrade(input, item) === 3)
    const top = tied.filter(x => literal.includes(x) || !literal.some(({ item }) =>
      slotOf(item) === slotOf(x.item) && !versionConflict(item, x.item)))
    const alternatives = [...top, ...scored.filter((x) => !top.includes(x))]
    const leadingIds = new Set(top.map(({ item }) => identityOf(item)))
    const conflicts = scored.filter(({ item, score }) => score === 95 && !item.fromTypoProbe && !item.upcoming &&
      !leadingIds.has(identityOf(item)) && alternateTitleGrade(input, item) === 2 &&
      top.some(x => versionConflict(item, x.item) ||
        (slotOf(item) === slotOf(x.item) && titleMatchGrade(item.title, { title: x.item.title }) < 2)))
    const multiple = leadingIds.size > 1
    if (conflicts.length || (top.length > 1 && !sameWorkOtherSource(top))) return {
      input, status: 'review', ambiguous: true, manual: true, picked: null,
      candidates: [...top, ...conflicts], watchedEps, excluded: false,
    }
    // 只有已经消歧的目标可以拦截整行。相似标题、分篇、回退命中都只用于展示。
    const owned = top.find(({ item }) => inLibrary?.(item))
    if (owned) return {
      input, status: 'library', picked: null, inLibraryItem: owned.item,
      candidates: multiple ? top : alternatives.slice(0, 3), watchedEps, excluded: false,
    }
    if (multiple) return {
      input, status: 'review', ambiguous: true, manual: false,
      picked: preferByOrder(top.map(x => x.item), order), candidates: top, watchedEps, excluded: false,
    }
    return { input, status: 'auto', picked: top[0].item, candidates: alternatives.slice(0, 3), watchedEps, excluded: false }
  }
  return { input, status: 'notfound', picked: null, candidates: scored.slice(0, 3), watchedEps, excluded: false }
}

/** 同一部作品的多季归到一组 */
export interface ImportPayload {
  item: BiliItem
  separate?: boolean
  watchedEps: number | null
  watchStatus?: Status
}

export interface SeriesGroup {
  key: string
  items: ImportPayload[]
}

export function groupBySeries(rows: ImportPayload[]): SeriesGroup[] {
  // 先按来源身份去重，避免同一 ID 的中、外文标题分入两个作品。
  const unique = new Map<string, ImportPayload>()
  for (const row of rows) {
    const id = identityOf(row.item)
    const previous = unique.get(id)
    unique.set(id, previous ? {
      ...previous, watchedEps: Math.max(previous.watchedEps ?? 0, row.watchedEps ?? 0) || null,
      watchStatus: row.watchStatus ?? previous.watchStatus,
    } : row)
  }
  const map = new Map<string, SeriesGroup>()
  for (const r of unique.values()) {
    const key = r.item.seriesTitle || seriesKey(r.item.title) || r.item.title
    const groupKey = `${r.item.source ?? 'bili'}:${key}`
    const g = map.get(groupKey)
    if (g) g.items.push(r)
    else map.set(groupKey, { key, items: [r] })
  }
  // 组内按季数排序
  for (const g of map.values()) {
    g.items.sort((a, b) => (readSeasonNo(a.item.title) ?? 1) - (readSeasonNo(b.item.title) ?? 1))
  }
  return [...map.values()].flatMap((g) => new Set(g.items.map((r) => norm(r.item.title))).size === g.items.length
    ? [g] : g.items.map((r) => ({ key: r.item.title, items: [r] })))
}

/** 一条导入行在外面世界里的身份：有 id 用 id，没有就按标题（去标点）比 */
function identityOf(it: BiliItem): string {
  return it.seasonId ? sourceItemKey(it) : norm(it.title)
}

/** 第 N 季该叫什么 */
export function seasonLabel(title: string, index: number): string {
  if (/剧场版|劇場版/.test(title)) return '剧场版'
  const n = readSeasonNo(title)
  if (n) return `第 ${n} 季`
  return index === 0 ? '第 1 季' : `第 ${index + 1} 季`
}
