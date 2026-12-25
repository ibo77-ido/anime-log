import type { BiliItem } from '@/types'
import { biliAuthHeaders } from '@/lib/biliAuth'
import { sourceItemKey } from '@/lib/source'
import { isStandaloneItem } from '@/lib/standalone'
import { alternateTitleGrade, shortTitleEvidence, shortTypoEvidence, shortTypoAnchor } from '@/lib/searchEvidence'
import { isUnrequestedPart, matchSearchIntent, parseSearchEdition, releaseYear, requestedFilmMatch, searchEditionGrade, searchItemScope, searchScope, seasonQuery, specialRequest, withoutSearchScope } from '@/lib/searchScope'
import { normalizeTitle, seriesKey, solidChars, stripPunct } from '@/lib/text'
import { coolingLeft, markSourceFail, markSourceOk, type SourceKey } from '@/lib/sourceHealth'
import { catalogAliasMatches, knownBilingualTitle, literalTitle, matchesTitleCode, matchesTitleSubtitle, oneTitleEdit, searchTitleKey, titleMatchGrade } from '../../shared/search-title.mjs'
import { numberedTypoProbe, subtitleTypoMatches, subtitleTypoProbe, typoProbe, typoTitleMatches } from '../../shared/search-typo.mjs'

/**
 * 检索放宽。
 *
 * 「斩·赤红之瞳！」这种带装饰符号的名字，原样丢给搜索接口很容易一条都不返回，
 * 而用户没理由记住站方到底写了「斩·」还是「斩!」。
 * 所以按「从严格到宽松」列一串候选词，前一个没结果就换下一个。
 *
 * 标点表不再写在这里——统一由 lib/text.ts 用 Unicode 类别处理，
 * 加一个符号不用再改三处。
 */
export function looseQueries(input: string): string[] {
  // 原样永远排第一：宁可先按用户写的搜一次，也不要一上来就"帮它改"
  const original = input.replace(/\s+/g, ' ').trim()
  const edition = parseSearchEdition(input)
  const raw = normalizeTitle(edition?.year ? edition.title : input)
  if (!raw) return []

  const out: string[] = []
  const push = (s: string) => {
    const t = s.trim()
    if ((t.length >= 2 || /^[a-z\d]$/i.test(t)) && !out.includes(t)) out.push(t)
  }

  push(original)
  if (edition?.audioQuery) push(edition.audioQuery)
  // 全角转半角后的版本（和原样不同才加）
  push(raw)
  push(seasonQuery(raw))
  // 2. 去标点、留空格（搜索接口对空格是友好的）
  push(stripPunct(raw).replace(/\s+/g, ' '))
  // 3. 只留字与数字
  const solid = solidChars(raw)
  push(solid)
  // 带季号/分篇的查询至少留下一个主体词，不让相近写法耗尽请求预算。
  const scopedTitle = raw.normalize('NFKC')
  const stem = withoutSearchScope(specialRequest(scopedTitle)?.stem ?? scopedTitle)
  if (stem !== scopedTitle) {
    const base = stripPunct(stem).replace(/\s+/g, ' ').trim()
    push(base)
    const index = out.indexOf(base)
    if (index >= MAX_TRIES) out.splice(MAX_TRIES - 1, 0, ...out.splice(index, 1))
  }
  // 4. 剥掉「第二季」「剧场版」「XX篇」——这一步最常救回搜不到的长名字
  push(seriesKey(raw))
  // 5. 副标题用冒号隔开时，退到主标题
  const head = raw.split(/\s*[:：|｜]\s*/)[0]
  if (head && head !== raw) {
    const h = solidChars(head)
    if (h.length >= 3) push(h)
  }
  // 6. 最后兜底：超长标题截前 8 个字，靠前缀命中
  if (solid.length > 10) push(solid.slice(0, 8))

  return out
}

export interface SearchOutcome {
  items: BiliItem[]
  /** 最后真正出结果的那个词，跟输入不一样时界面上要说明 */
  usedQuery: string
  error: string | null
  /** 至少读到一页有效响应，只有后续检索超时，不代表来源不可用。 */
  partialTimeout?: true
}

type SearchPage = { ok?: boolean; items?: BiliItem[]; usedQuery?: string; error?: string }
type PendingSearchPage = { request: Promise<SearchPage>; controller: AbortController; waiters: number }
type BatchSearchPages = {
  signal: AbortSignal
  ready: Map<string, SearchPage>
  pending: Map<string, PendingSearchPage>
  failures: WeakSet<object>
  duplicateErrors: WeakSet<SearchOutcome>
}
type SearchRunOptions = {
  waitForRequest?: () => Promise<void>
  pages?: BatchSearchPages
  onPartial?: (outcome: SearchOutcome) => void
  acceptItem?: (item: BiliItem) => boolean
  singleRequest?: boolean
}

async function fetchSearchPage(url: string, headers: Record<string, string>, signal: AbortSignal, pages?: BatchSearchPages) {
  const load = async (requestSignal: AbortSignal): Promise<SearchPage> => {
    const json = await (await fetch(url, { headers, signal: requestSignal })).json()
    return json && typeof json === 'object' ? json : {}
  }
  if (!pages) return load(signal)
  const key = searchPageKey(url, headers)
  const cached = pages.ready.get(key)
  if (cached) return cached

  let active = pages.pending.get(key)
  if (!active) {
    const controller = new AbortController()
    const request = load(AbortSignal.any([pages.signal, controller.signal])).then((json) => {
      if (!controller.signal.aborted && json?.ok && Array.isArray(json.items)) pages.ready.set(key, json)
      return json
    }).finally(() => {
      if (pages.pending.get(key)?.controller === controller) pages.pending.delete(key)
    })
    active = { request, controller, waiters: 0 }
    pages.pending.set(key, active)
  }

  // 每个调用方有独立的超时，只有最后一个等待者离开才取消实际请求。
  const { request, controller } = active
  active.waiters++
  let abort: (() => void) | undefined
  try {
    return await new Promise<SearchPage>((resolve, reject) => {
      abort = () => reject(signal.reason)
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
      request.then(resolve, reject)
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    if (--active.waiters === 0 && pages.pending.get(key) === active) {
      pages.pending.delete(key)
      controller.abort()
    }
  }
}

const searchPageKey = (url: string, headers: Record<string, string>) => `${url}\n${headers['X-Bili-Session'] ?? ''}`

/** 最多试几个候选：再多就是拿用户的时间换命中率了 */
const MAX_TRIES = 4

function retainDuplicateAliases(item: BiliItem, duplicate?: BiliItem): BiliItem {
  if (!duplicate || item.type !== duplicate.type || literalTitle(item.title) !== literalTitle(duplicate.title)) return item
  const year = releaseYear(item), otherYear = releaseYear(duplicate)
  if (year && otherYear && year !== otherYear) return item
  const aliases = new Set(item.catalogAliases)
  for (const name of [...(duplicate.catalogAliases ?? []), ...(duplicate.searchAliases ?? [])]) {
    if (!item.searchAliases?.includes(name)) aliases.add(name)
  }
  // 后页别名只补人工核对证据，不借此提高自动收录置信度。
  return aliases.size > (item.catalogAliases?.length ?? 0) ? { ...item, catalogAliases: [...aliases] } : item
}

async function hasMatchingSyllable(input: string, title: string) {
  const query = [...searchTitleKey(input)]
  const candidate = [...searchTitleKey(title)]
  const changed = query.findIndex((char, index) => char !== candidate[index])
  if (changed === -1) return true
  const { pinyin } = await import('pinyin-pro')
  const read = (char: string) => pinyin(char, { toneType: 'none', type: 'array', multiple: true })
  const syllables = read(candidate[changed])
  return read(query[changed]).some(syllable => syllables.includes(syllable))
}

/** 保留各次候选，命中完整标题或已登记别名后再停止回退。 */
export async function searchFallback(
  endpoint: string, kw: string, signal?: AbortSignal, { waitForRequest, pages, onPartial, acceptItem, singleRequest }: SearchRunOptions = {},
): Promise<SearchOutcome> {
  const edition = parseSearchEdition(kw)
  const variants = singleRequest ? [kw] : looseQueries(kw).slice(0, MAX_TRIES)
  if (!variants.length) return { items: [], usedQuery: kw, error: null }
  const canProbe = !edition && !singleRequest && variants.length < MAX_TRIES
  const numbered = canProbe && endpoint === '/api/bgm/search' ? numberedTypoProbe(kw) : null
  const shortProbe = canProbe && endpoint === '/api/bili/search' ? shortTypoAnchor(kw, 2) : null
  const subtitleProbe = canProbe && endpoint === '/api/tencent/search' ? subtitleTypoProbe(kw) : null
  const guardedProbe = shortProbe ?? subtitleProbe
  const probe = guardedProbe ?? numbered ?? (canProbe ? typoProbe(kw) : null)
  // Bangumi 的宽松变体可能占满预算；先查保留续作标记的探测词。
  const probeAt = endpoint === '/api/bgm/search' && probe && /[!?\u222b]$/.test(probe) ? 1 : variants.length
  const attempts = [...variants]
  if (probe) attempts.splice(probeAt, 0, probe)

  let requestSignal: AbortSignal | undefined
  const candidates = new Map<string, BiliItem>()
  const scope = searchScope(edition?.title ?? kw)
  const editionScore = edition ? (item: BiliItem) => searchEditionGrade(edition, scope, item) : null
  let usedQuery = kw
  let receivedPage = false
  let prioritizedStem: string | undefined
  const result = (error: string | null = null, cause?: unknown): SearchOutcome => {
    const out = { items: [...candidates.values()], usedQuery, error }
    if (pages && error && cause && typeof cause === 'object') {
      if (pages.failures.has(cause)) pages.duplicateErrors.add(out)
      else pages.failures.add(cause)
    }
    return out
  }
  for (const [index, q] of attempts.entries()) {
    const middleTypo = shortProbe != null && index === probeAt + 1
    const probing = probe != null && (index === probeAt || middleTypo)
    const prioritized = q === prioritizedStem
    if (probing && guardedProbe && (!receivedPage || candidates.size)) continue
    if (probing && (variants.includes(q) || [...candidates.values()].some((item) => typoTitleMatches(kw, item.title)))) continue
    try {
      const url = probing && endpoint === '/api/bgm/search'
        ? `${endpoint}?kw=${encodeURIComponent(kw)}&typo=1`
        : `${endpoint}?kw=${encodeURIComponent(q)}`
      const headers = biliAuthHeaders(url)
      const key = searchPageKey(url, headers)
      if (!pages?.ready.has(key) && !pages?.pending.has(key) && waitForRequest) await waitForRequest()
      if (!requestSignal) {
        // 第一次排队不计入检索超时。
        const budget = AbortSignal.timeout(20000)
        requestSignal = signal ? AbortSignal.any([signal, budget]) : budget
      }
      requestSignal.throwIfAborted()
      // B 站接口可选地带上用户的 SESSDATA（换取真实 wbi key），其它源不会带
      /*
       * 超时必须有：服务端某条上游挂住时，浏览器这层不设限就会一直挂着，
       * 既走不到下面的 markSourceFail，也不会显示错误——界面表现为永远转圈。
       * 20 秒比服务端最慢的那条（15 秒）略长，正常情况永远是服务端先返回。
       */
      const limit = probing ? 2500 : prioritized ? 6000 : 0
      const json = await fetchSearchPage(url, headers,
        limit ? AbortSignal.any([requestSignal, AbortSignal.timeout(limit)]) : requestSignal, pages)
      // 接口本身报错（风控、参数）时换词也没用，直接停
      if ((probing || prioritized) && (!json?.ok || !Array.isArray(json.items))) continue
      if (!json?.ok) return result(json?.error ?? '搜索失败', json)
      if (!Array.isArray(json.items)) return result('搜索服务响应格式异常', json)
      if (!probing) receivedPage = true
      const items: BiliItem[] = json.items
      const matchedQuery = typeof json.usedQuery === 'string' ? json.usedQuery : q
      if (probing && guardedProbe) {
        // 只接受唯一符合锚点和长度约束的正名，交给用户确认。
        const matches = new Map<string, BiliItem>()
        for (const item of items) {
          if (!Number.isSafeInteger(item?.seasonId) || item.seasonId <= 0 || typeof item.title !== 'string') continue
          const title = item.title.normalize('NFKC').trim()
          const same = shortProbe ? shortTypoAnchor(title, middleTypo ? 1 : 2) === q : subtitleTypoMatches(kw, title)
          if (same) matches.set(sourceItemKey(item), item)
        }
        // 前缀页没有同结构候选时，才保留首尾各一字核对中间字。
        if (shortProbe && !middleTypo && !matches.size && attempts.length < MAX_TRIES) {
          const ends = shortTypoAnchor(kw, 1)
          if (ends && !attempts.includes(ends)) attempts.push(ends)
        }
        if (matches.size === 1) {
          const [key, item] = matches.entries().next().value!
          if ((!acceptItem || acceptItem(item)) && await hasMatchingSyllable(kw, item.title)) {
            requestSignal.throwIfAborted()
            candidates.set(key, { ...item, fromTypoProbe: true, ...(shortProbe && { shortTypoQuery: literalTitle(kw) }) })
            usedQuery = matchedQuery
          }
        }
        continue
      }
      let exact = false
      let changed = false
      let partAlias = false
      for (const item of items) {
        if (!Number.isSafeInteger(item?.seasonId) || item.seasonId <= 0 || typeof item.title !== 'string' || !item.title.trim()) continue
        if (acceptItem && !acceptItem(item)) continue
        const grade = titleMatchGrade(kw, item)
        const key = sourceItemKey(item)
        if (editionScore) {
          const versionGrade = editionScore(item)
          const previous = candidates.get(key)
          const previousGrade = previous ? editionScore(previous) : 0
          if (!previous || versionGrade > previousGrade || (versionGrade === previousGrade && grade > titleMatchGrade(kw, previous))) {
            if (!candidates.size) usedQuery = matchedQuery
            candidates.set(key, item)
            changed = true
          }
          if (versionGrade === 3) exact = true
          continue
        }
        if (probing) {
          if (!grade && !candidates.has(key) && typoTitleMatches(kw, item.title)) {
            candidates.set(key, { ...item, fromTypoProbe: true })
            usedQuery = matchedQuery
            changed = true
          }
          continue
        }
        if (!candidates.size) usedQuery = matchedQuery
        const alias = catalogAliasMatches(kw, item) || knownBilingualTitle(kw, item)
        const { candidate, relation, scoped, confirmed } = matchSearchIntent(kw, scope, item)
        const previous = candidates.get(key)
        const priorGrade = previous ? titleMatchGrade(kw, previous) : 0
        const prior = previous && matchSearchIntent(kw, scope, previous)
        const strongerTitle = previous && (grade > priorGrade || (previous.fromTypoProbe && typoTitleMatches(kw, item.title)) ||
          (grade === priorGrade && (alias || scoped) && !prior?.scoped &&
            !catalogAliasMatches(kw, previous) && !knownBilingualTitle(kw, previous)))
        const preferNew = !previous || (confirmed && !prior?.confirmed && (grade || alias || scoped)) ||
          ((confirmed || !prior?.confirmed) && strongerTitle)
        const selected = preferNew ? item : previous!
        const merged = endpoint === '/api/bili/search' ? retainDuplicateAliases(selected, preferNew ? previous : item) : selected
        if (merged !== previous) {
          candidates.set(key, merged)
          changed = true
        }
        if (relation !== 'conflict' && (grade === 1 || alias) && isUnrequestedPart(scope, candidate)) partAlias = true
        if (confirmed && (grade || alias || scoped)) exact = true
      }
      if (exact) {
        usedQuery = matchedQuery
        return result()
      }
      // 找到可信分篇后，让主体词先于仅有字宽或空格差异的写法使用剩余预算。
      if (index === 0 && endpoint === '/api/bgm/search' && partAlias && !probe &&
          attempts.length > 2 && literalTitle(attempts[1]) === literalTitle(q)) {
        const stemAt = attempts.findIndex((term, i) => i > 1 && searchTitleKey(term) === scope.base)
        if (stemAt !== -1) {
          prioritizedStem = attempts[stemAt]
          attempts.splice(1, 0, ...attempts.splice(stemAt, 1))
        }
      }
      if (changed && index < attempts.length - 1 && !requestSignal.aborted) onPartial?.(result())
    } catch (e: any) {
      if (probing || prioritized) continue
      // 连不上 / 超时就是连不上，后面的词一样连不上，别让用户等四倍的超时
      const timeout = String(e?.name || '') === 'TimeoutError' || String(e?.name || '') === 'AbortError'
      const out = result(timeout ? '搜索超时了（20 秒没响应）' : '连不上搜索服务', e)
      if (timeout && receivedPage) out.partialTimeout = true
      return out
    }
  }

  // 预算用完也保留候选；没有可信匹配不等于数据源报错。
  return result()
}

export const SEARCH_SOURCES = ['bili', 'tencent', 'iqiyi', 'bgm'] as const

export async function searchSource(
  source: SourceKey, keyword: string, signal: AbortSignal, options?: SearchRunOptions,
): Promise<SearchOutcome> {
  const out = await searchFallback(`/api/${source}/search`, keyword, signal, options)
  if (!signal.aborted) {
    if (out.error && !out.partialTimeout) {
      if (!options?.pages?.duplicateErrors.has(out)) markSourceFail(source)
    }
    else markSourceOk(source)
    // 只在常规检索完成后准备展示证据，部分回包和上游请求不等字典。
    if (!options?.singleRequest && !toSimplified && needsScriptAliasConverter(keyword, out.items)) {
      await loadScriptAliasConverter()
    }
  }
  return out
}

function isMainSeason(item: BiliItem) {
  return item.type === 'tv' && !item.fromTypoProbe && !item.upcoming &&
    !isStandaloneItem(item) && !parseSearchEdition(item.title) &&
    !/剪辑版|剪輯版|编辑版|編輯版|重制版|重製版|合订版|合訂版|合集/u.test(item.title)
}

function seasonRetryTerm(keyword: string, bangumi: SearchOutcome, other: SearchOutcome[]) {
  const requested = searchScope(keyword)
  const season = requested.season
  if (season == null || season < 2 || requested.part ||
      !/^\p{Script=Han}{2,6}$/u.test(requested.base)) return
  const suffix = keyword.normalize('NFKC').trim().match(/第\s*[一二三四五六七八九十\d]+\s*季$/u)?.[0]
  if (!suffix) return
  if ([bangumi, ...other].some(outcome => outcome.items.some(item => {
    const { candidate, confirmed, scoped } = matchSearchIntent(keyword, requested, item)
    return confirmed && candidate.season === season && (titleMatchGrade(keyword, item) || scoped)
  }))) return

  const isPrevious = (item: BiliItem) => {
    const scope = searchItemScope(item)
    return isMainSeason(item) && (scope.season ?? 1) === season - 1 && !scope.part && scope.base !== requested.base
  }
  const witnesses = other.filter(outcome => !outcome.error && searchTitleKey(outcome.usedQuery) === requested.base)
    .flatMap(outcome => outcome.items.filter(isPrevious))
  const anchors = bangumi.items.filter(item => {
    if (!isPrevious(item) || !item.originalTitle) return false
    // 小＋登记简称仅用于补查。另一来源还须返回同一中文正名及原名。
    if (!item.catalogAliases?.some(alias => {
      const key = searchTitleKey(alias)
      return key === requested.base || (key.length >= 2 && '小' + key === requested.base)
    })) return false
    return witnesses.some(witness => searchTitleKey(witness.title) === searchTitleKey(item.title) &&
      [witness.originalTitle, ...(witness.searchAliases ?? [])].some(name =>
        literalTitle(name ?? '') === literalTitle(item.originalTitle!)))
  })
  if (anchors.length === 1) return withoutSearchScope(anchors[0].title).trim() + ' ' + suffix
}

type BangumiRetry = { term: string; witness?: BiliItem }

export function planBangumiRetry(keyword: string, bangumi: SearchOutcome, other: SearchOutcome[]): BangumiRetry | undefined {
  if (bangumi.error) return
  const season = seasonRetryTerm(keyword, bangumi, other)
  if (season) return { term: season }
  if (!shortTypoAnchor(keyword, 2)) return

  const sourceItems = other.filter(outcome => !outcome.error).flatMap(outcome => outcome.items)
  if (sourceItems.some(item => !item.fromTypoProbe && titleMatchGrade(keyword, item) >= 2)) return
  const corrected = sourceItems.filter(item => item.source === 'bili' && shortTypoEvidence(keyword, item))
  if (corrected.length !== 1) return
  const witness = corrected[0]
  if (!isMainSeason({ ...witness, fromTypoProbe: undefined })) return
  if (bangumi.items.some(item => titleMatchGrade(keyword, item) >= 2 ||
      titleMatchGrade(witness.title, item) >= 2)) return
  return { term: witness.title, witness }
}

export async function recoverBangumiRetry(keyword: string, retry: BangumiRetry, signal: AbortSignal, options?: SearchRunOptions) {
  const { term, witness } = retry
  const result = await searchFallback('/api/bgm/search', term,
    AbortSignal.any([signal, AbortSignal.timeout(3500)]), { ...options, singleRequest: true })
  if (signal.aborted || result.error) return
  if (witness) {
    const matches = result.items.filter(item => item.source === 'bgm' && isMainSeason(item) && titleMatchGrade(term, item) >= 2)
    if (matches.length !== 1) return
    const item = matches[0], year = releaseYear(item), witnessYear = releaseYear(witness)
    if (year && witnessYear && year !== witnessYear) return
    const original = literalTitle(item.originalTitle ?? '')
    const witnessOriginal = literalTitle(witness.originalTitle ?? '')
    if (original && witnessOriginal && original !== witnessOriginal) return
    const sameOriginal = !!original && [witnessOriginal, ...(witness.searchAliases ?? []).map(literalTitle)].includes(original)
    const sameCount = (item.totalEps ?? 0) > 0 && item.totalEps === witness.totalEps
    // 回包仍是独立的待确认候选，保留各源自己的分集范围。
    if (sameOriginal || sameCount) return { ...item, fromTypoProbe: true as const, shortTypoQuery: literalTitle(keyword) }
    return
  }

  const requested = searchScope(term)
  const matches = result.items.filter(item => {
    const scope = searchItemScope(item)
    return isMainSeason(item) && scope.season === requested.season && !scope.part && scope.base === requested.base
  })
  if (matches.length === 1) return { ...matches[0], relatedSeasonQuery: keyword }
}

const IMPORT_WORKERS: Record<SourceKey, number> = { bili: 1, tencent: 2, iqiyi: 2, bgm: 4 }

export async function searchImport(
  keywords: string[], signal: AbortSignal, onRow: (index: number, results: SearchOutcome[]) => void | Promise<void>
): Promise<void> {
  const rows = keywords.map(() => ({
    results: new Array<SearchOutcome>(SEARCH_SOURCES.length), remaining: SEARCH_SOURCES.length,
  }))
  const trial = import.meta.env.MODE === 'trial'
  let nextBili = 0
  let nextTrial = 0
  const waitForRequest = async (source: SourceKey) => {
    for (;;) {
      signal.throwIfAborted()
      const now = performance.now()
      const next = Math.max(source === 'bili' ? nextBili : 0, trial ? nextTrial : 0)
      if (now >= next) {
        if (source === 'bili') nextBili = now + 500
        // 试用服共用每分钟 400 次配额，单批留出图片和普通操作的余量。
        if (trial) nextTrial = now + 200
        return
      }
      await new Promise((resolve) => setTimeout(resolve, Math.ceil(next - now)))
    }
  }

  const bgmSlot = SEARCH_SOURCES.indexOf('bgm')
  const recoveries: { index: number; retry: BangumiRetry }[] = []
  const bgmOptions: SearchRunOptions = {}
  await Promise.all(SEARCH_SOURCES.flatMap((source, slot) => {
    let next = 0
    const pages: BatchSearchPages = {
      signal, ready: new Map(), pending: new Map(), failures: new WeakSet(), duplicateErrors: new WeakSet(),
    }
    const wait = source === 'bili' || trial ? () => waitForRequest(source) : undefined
    const options = { waitForRequest: wait, pages }
    if (slot === bgmSlot) Object.assign(bgmOptions, options)
    const worker = async () => {
      while (!signal.aborted && next < keywords.length) {
        const index = next++
        const keyword = keywords[index]
        const result = coolingLeft(source)
          ? { items: [], usedQuery: keyword, error: '数据源冷却中' }
          : await searchSource(source, keyword, signal, options)
        if (signal.aborted) return
        const row = rows[index]
        row.results[slot] = result
        if (--row.remaining === 0) {
          const retry = planBangumiRetry(keyword, row.results[bgmSlot], row.results.filter((_, i) => i !== bgmSlot))
          if (retry) recoveries.push({ index, retry })
          else await onRow(index, row.results)
        }
      }
    }
    return Array.from({ length: IMPORT_WORKERS[source] }, worker)
  }))
  // 常规行先完成，复查沿用 Bangumi 的批量缓存和试用限速。
  for (const { index, retry } of recoveries) {
    if (signal.aborted) return
    const row = rows[index]
    const recovered = coolingLeft('bgm') ? undefined : await recoverBangumiRetry(keywords[index], retry, signal, bgmOptions)
    if (signal.aborted) return
    if (recovered) {
      const previous = row.results[bgmSlot]
      row.results[bgmSlot] = { ...previous, usedQuery: retry.term,
        items: [recovered, ...previous.items.filter(item => sourceItemKey(item) !== sourceItemKey(recovered))] }
    }
    await onRow(index, row.results)
  }
}

let toSimplified: ((title: string) => string) | undefined
let scriptAliasLoad: Promise<void> | undefined

function loadScriptAliasConverter() {
  return scriptAliasLoad ??= import('opencc-js/t2cn').then(({ Converter }) => {
    toSimplified = Converter({ from: 'tw', to: 'cn' })
  }).catch(() => { scriptAliasLoad = undefined })
}

// 与 Bangumi 检索一致，不折叠混有假名或韩文的片名。
function isScriptAliasText(title: string) {
  return /\p{Script=Han}/u.test(title) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(title)
}

function needsScriptAliasConverter(keyword: string, items: BiliItem[]) {
  if (!isScriptAliasText(keyword) || parseSearchEdition(keyword)) return false
  const scope = searchScope(keyword)
  return items.some(item => {
    if (!item.catalogAliases?.some(isScriptAliasText)) return false
    const { confirmed, scoped } = matchSearchIntent(keyword, scope, item)
    return confirmed && !scoped && !titleMatchGrade(keyword, item) && !alternateTitleGrade(keyword, item)
  })
}

function scriptAliasKey(title: string) {
  return toSimplified && isScriptAliasText(title) ? literalTitle(toSimplified(title)) : ''
}

/**
 * 按「跟关键词有多贴合」排序检索结果。
 *
 * 拼出来的顺序原本是 B 站 → Bangumi → 外站，跟用户搜的词一点关系都没有：
 * 搜「Re 从零开始」，一个毫不相干的「高达创形者再起」也能排到正主前面。
 *
 * 同分时优先直连来源，再保留原顺序。
 *
 * 分数越小越靠前：
 * 0 标题就是关键词 · 1 标题以关键词开头 · 2 标题里含关键词
 * 3 同一个系列（搜「鬼灭之刃」，命中「鬼灭之刃 柱训练篇」）· 4 其余
 */
export function rankByRelevance(items: BiliItem[], keyword: string): BiliItem[] {
  const q = searchTitleKey(keyword)
  if (!q) return items
  const edition = parseSearchEdition(keyword)
  const scope = searchScope(edition?.title ?? keyword)
  const scriptKey = !edition ? scriptAliasKey(keyword) : ''

  /*
   * 匹配时先剥掉「动画版 / TV版」这种版本后缀。
   *
   * 优酷正片叫《沧元图 动画版》，用户搜「沧元图」；不剥的话它只是
   * 「以关键词开头」(1 分)，而 Bangumi 的《沧元图》是精确匹配(0 分)——
   * 于是优酷那条真实 105 集的正片被压到第 6 条，看起来就像搜不到。
   * 只剥版本后缀，不剥「第二季」：季号是区分条目的有效信息。
   */
  const t = (title: string) =>
    searchTitleKey(normalizeTitle(title).replace(/\s*(动画版|動畫版|TV版)\s*/gi, ' '))
  const shortHan = /^\p{Script=Han}{2}$/u.test(literalTitle(keyword))
  const mainTitles = shortHan && items.some(item => /外[传傳]/u.test(item.title))
    ? items.filter(isMainSeason).map(item => searchTitleKey(item.title)).filter(title => title !== q && title.includes(q))
    : []

  const score = (it: BiliItem) => {
    if (edition) {
      const grade = searchEditionGrade(edition, scope, it)
      return grade === 3 && titleMatchGrade(keyword, it) >= 2 ? 0 : [8, 5, 0.8, 0.25][grade]
    }
    const { candidate: candidateScope, relation, scoped, confirmed, special } = matchSearchIntent(keyword, scope, it)
    const exact = titleMatchGrade(keyword, it)
    // 来源的「第二期」经原名核实为另一季的分段。完整标题仍可查，不能当成该季命中。
    if (relation === 'conflict') return exact === 3 && candidateScope.part?.startsWith('cour') && !scope.part ? 0.96 : 8
    if (exact === 3) return 0
    if (special && scoped) return 0.5
    const alias = alternateTitleGrade(keyword, it)
    if (exact < 2 && (exact || alias) && isUnrequestedPart(scope, candidateScope)) return 0.875
    if (exact < 2 && (exact || alias) && (scope.season != null || scope.part != null) && relation === 'unknown' && !scoped) return 0.9
    if (exact) return (3 - exact) / 4
    if (alias) return 0.5
    if (scoped) return 0.75
    const film = requestedFilmMatch(q, it)
    if (film) return film === 2 ? 0.75 : 0.875
    // 只用于展示排序，完整登记别名才能保留续作标记和编号。
    if (confirmed && scriptKey && it.catalogAliases?.some(name => scriptAliasKey(name) === scriptKey)) return 0.875
    if (scope.season == null && !scope.part && (matchesTitleSubtitle(keyword, it.title) || matchesTitleCode(keyword, it))) return 0.95
    // 保留完整续作标记的一字差，比抹掉标记后只对上的前缀更可靠。
    if (typoTitleMatches(keyword, it.title, true)) return 0.975
    const title = t(it.title)
    if (title === q && searchTitleKey(it.title) !== q) return 0
    const short = shortTitleEvidence(keyword, it)
    if (short) return short === 2 ? 1.25 : 1.5
    if (subtitleTypoMatches(keyword, it.title) || shortTypoEvidence(keyword, it)) return 1.75
    let s: number
    if (title.startsWith(q)) s = 1
    else if (title.includes(q)) s = 2
    else if (oneTitleEdit(q, title)) s = 2.5
    else {
      const k = seriesKey(it.title)
      s = k && (q.startsWith(k) || k.startsWith(q)) ? 3 : 4
    }

    /*
     * 数据残缺的条目往后放。
     *
     * 外站聚合（优酷/腾讯）经常只给「更新至 N 集」、总集数是空的，甚至根本是
     * 动态漫画而非正片——《沧元图 动画版》就是这样：total=null、aired=60，
     * 却因为标题以关键词开头，抢在 Bangumi 的三季正片前面被点掉。
     *
     * 但「已播集数」也是实打实的信息：优酷那条是「更新至60集」，不是残缺，
     * 只是没给总集数。只看 totalEps 会把这种连载中的正片误判成残缺，
     * 反而让一条集数齐全的「动态漫画」顶到前面去。
     */
    if (!it.totalEps && !it.airedEps && !(it.episodes?.length)) s += 1.5

    /*
     * 「动态漫画 / 漫动画」是同一部作品的另一种形态，不是正片。
     * 它偏偏集数写得最全（52集全），「信息完整」这条反而帮它抢到第一。
     * 给它一个明确的降权：同标题下正片永远在前，真的没有正片时它仍然会露出来。
     */
    if (/动态漫画|动态漫|漫动画/.test(it.title)) s += 1

    if (shortHan && /^(电视剧|電視劇)$/u.test(it.sourceTypeLabel?.trim() ?? '')) s += 1
    const spinOff = mainTitles.length ? /^(.*?)外[传傳]/u.exec(it.title) : null
    if (spinOff) {
      const root = spinOff[1].trim()
      const tail = root.split(/[\s:：]+/u).at(-1) ?? ''
      if (mainTitles.includes(searchTitleKey(root)) || mainTitles.includes(searchTitleKey(tail))) s = Math.max(s, 4)
    }

    return s
  }

  /*
   * 同分时真实平台优先：B 站 / 优酷 / 爱奇艺 > Bangumi 国内镜像 > Bangumi 官方。
   * 原来只分「直连/非直连」，镜像也算直连，于是搜《沧元图》时
   * Bangumi 的五条季/番外排在优酷正片前面，把唯一有 105 集的那条压下去。
   */
  const platform = (it: BiliItem) =>
    it.source === 'bgm' ? (it.directSearch ? 1 : 2) : 0

  return items
    .map((it, i) => ({ it, i, s: score(it), platform: platform(it) }))
    .sort((a, b) => a.s - b.s || Number(!!a.it.upcoming) - Number(!!b.it.upcoming) ||
      Number(!!a.it.fromTypoProbe) - Number(!!b.it.fromTypoProbe) || a.platform - b.platform || a.i - b.i)
    .map((x) => x.it)
}
