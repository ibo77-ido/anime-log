import { catalogAliasMatches, knownBilingualTitle, literalTitle, oneTitleEdit, readCatalogAliases, searchTitleKey, titleMatchGrade } from '../shared/search-title.mjs'
import { isUnrequestedPart, matchesScopedTitle, scopeRelation, searchItemScope, searchScope } from '../shared/search-scope.mjs'
import { numberedTypoProbe, typoProbe, typoTitleMatches } from '../shared/search-typo.mjs'
import { markedTitleCorrection } from './search-homophone.mjs'
import { bgmCount, bgmCover } from './bgm-meta.mjs'
import { toSimplified } from './search-script.mjs'

const subjectNames = (subject) => [subject.name_cn, subject.name].filter((name) => typeof name === 'string' && name.trim())
const tvAnime = (subject) => subject?.type === 2 && !subject.nsfw && /^(TV|WEB)$/.test(subject.platform)

export function bangumiScriptQuery(keyword) {
  return /\p{Script=Han}/u.test(keyword) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(keyword)
    ? toSimplified(keyword) : keyword
}

export function bangumiScriptAliasMatches(keyword, aliases) {
  const folded = bangumiScriptQuery(keyword)
  const key = literalTitle(folded)
  return !!key && aliases?.some((alias) => {
    const converted = bangumiScriptQuery(alias)
    return (folded !== keyword || converted !== alias) && literalTitle(converted) === key
  })
}

function confirmedName(input, { subject }) {
  const [title = '', ...names] = subjectNames(subject)
  const catalogAliases = readCatalogAliases(subject.infobox)
  const candidate = searchItemScope({ title, originalTitle: subject.name, catalogAliases })
  const requested = searchScope(input)
  return scopeRelation(requested, candidate) !== 'conflict' && !isUnrequestedPart(requested, candidate) &&
    ([title, ...names].some((name) => literalTitle(name) === literalTitle(input)) ||
      catalogAliasMatches(input, { catalogAliases }) || bangumiScriptAliasMatches(input, catalogAliases))
}

const needsScriptLookup = (keyword, simplified, entries) => simplified !== keyword &&
  !entries.some((entry) => confirmedName(keyword, entry) || confirmedName(simplified, entry))

export async function recoverBangumiScript(keyword, simplified, entries, lookup) {
  if (!needsScriptLookup(keyword, simplified, entries)) return entries
  const found = new Map((await lookup(simplified)).filter((entry) => confirmedName(simplified, entry))
    .map((entry) => [entry.subject.id, entry]))
  if (found.size !== 1) return entries
  const [hit] = found.values()
  return [hit, ...entries.filter(({ subject }) => subject.id !== hit.subject.id)]
}

export async function searchBangumiScripts(keyword, simplified, findOriginal, lookup, budget) {
  if (keyword === simplified) return findOriginal()
  const stop = new AbortController()
  const signal = budget ? AbortSignal.any([budget, stop.signal]) : stop.signal
  let early
  try {
    const entries = await findOriginal((page) => {
      if (!signal.aborted && needsScriptLookup(keyword, simplified, page)) early = lookup(simplified, signal)
    })
    if (signal.aborted) return entries
    // 只提前读候选，结果仍与原词完整召回核对；空页可复用，失败可按原路径重试。
    const recovered = await recoverBangumiScript(keyword, simplified, entries ?? [], async () =>
      await early ?? (signal.aborted ? [] : (await lookup(simplified, signal)) ?? []))
    // 原词报错仍允许补回已核对的结果；没有证据时保留原来的错误状态。
    return signal.aborted ? entries : recovered.length ? recovered : entries
  } finally { stop.abort() }
}

export async function searchBangumiTypo(keyword, lookup, signal) {
  const numbered = numberedTypoProbe(keyword)
  const first = numbered ?? typoProbe(keyword)
  if (!first || signal?.aborted) return []
  const exactVersion = (s) => s?.type === 2 && !s.nsfw && Number.isSafeInteger(s.id) &&
    s.id > 0 && typoTitleMatches(keyword, s.name_cn || s.name)
  // 唯一的完整纠正词优先，给高置信候选留出请求时间。
  const correction = await markedTitleCorrection(keyword)
  if (signal?.aborted) return []
  if (correction) {
    const full = await lookup(correction.term, signal)
    if (!Array.isArray(full) || signal?.aborted) return []
    const hits = new Map(full.filter(s => exactVersion(s) && correction.matches(s.name_cn || s.name)).map(s => [s.id, s]))
    if (hits.size) return hits.size === 1 ? [...hits.values()] : []
  }

  const page = await lookup(first, signal)
  if (!Array.isArray(page) || signal?.aborted) return []
  const matches = page.filter(exactVersion)
  if (matches.length || numbered) return matches.slice(0, 3)

  // 错字可能恰好落在首个查询片段中。只有有效页未命中才换另一段，共用原预算。
  const alternate = typoProbe(keyword, true)
  if (!alternate || alternate === first) return []
  const extra = await lookup(alternate, signal)
  return Array.isArray(extra) && !signal?.aborted ? extra.filter(exactVersion).slice(0, 3) : []
}

export function rankBangumiPage(keyword, subjects) {
  const key = searchTitleKey(keyword)
  const scope = searchScope(keyword)
  const ranked = subjects.map((subject) => {
    const titles = subjectNames(subject)
    const aliases = readCatalogAliases(subject.infobox)
    const candidate = searchItemScope({ title: titles[0] ?? '', originalTitle: subject.name, catalogAliases: aliases })
    const compatible = scopeRelation(scope, candidate) !== 'conflict'
    const grade = Math.max(0, ...titles.map((title) => titleMatchGrade(keyword, { title })).filter((score) => compatible || score === 3))
    const alias = compatible && catalogAliasMatches(keyword, { catalogAliases: aliases })
    const foldedAlias = compatible && !alias && bangumiScriptAliasMatches(keyword, aliases)
    const bilingual = compatible && knownBilingualTitle(keyword, { title: titles[0] ?? '', catalogAliases: aliases })
    const near = titles.some((title) => oneTitleEdit(key, searchTitleKey(title)))
    if (isUnrequestedPart(scope, candidate) && titleMatchGrade(keyword, { title: titles[0] ?? '' }) < 2) {
      return { subject, score: Number(Boolean(grade || alias || bilingual || near)) }
    }
    const scoped = !grade && !alias && compatible &&
      (matchesScopedTitle(scope, candidate, [...titles.slice(1), ...aliases], subject.name) || bilingual)
    return { subject, score: grade ? grade + 3 : alias ? 3 : foldedAlias ? 2.5 : scoped ? 2 : Number(near) }
  }).sort((a, b) => b.score - a.score)
  return {
    matches: ranked.map(({ subject }) => subject),
    titleHit: (ranked[0]?.score ?? 0) > 3,
    uniqueAlias: ranked[0]?.score === 3 && ranked[1]?.score !== 3,
    uniqueScope: ranked[0]?.score === 2 && ranked[1]?.score !== 2,
  }
}

function bangumiSeasonAnchor(keyword, requested, items) {
  if (!(requested.season > 1) || requested.part || requested.base.length < 2) return
  const previous = requested.season - 1
  const anchors = []
  for (const entry of items) {
    const { subject } = entry
    const [title = '', ...otherNames] = subjectNames(subject)
    const aliases = readCatalogAliases(subject.infobox)
    const scope = searchItemScope({ title, originalTitle: subject.name, catalogAliases: aliases })
    if (matchesScopedTitle(requested, scope, [...otherNames, ...aliases]) ||
        (!scope.part && scopeRelation(requested, scope) !== 'conflict' && catalogAliasMatches(keyword, { catalogAliases: aliases }))) return
    if (tvAnime(subject) && Number.isSafeInteger(subject.id) && subject.id > 0 && !scope.part &&
        (scope.season ?? 1) === previous && [title, ...otherNames, ...aliases].some((name) => {
          const candidate = searchScope(name)
          return !candidate.part && (candidate.season == null || candidate.season === previous) && candidate.base === requested.base
        })) anchors.push(entry)
  }
  if (anchors.length === 1) return anchors[0]
}

const relationPath = (id) => `/v0/subjects/${id}/subjects`

async function readBangumiSequel(requested, { subject: anchor, origin }, fetchSubject) {
  const relations = await fetchSubject(origin, relationPath(anchor.id))
  if (!Array.isArray(relations)) return
  const ids = new Set(relations.filter((row) => row?.type === 2 && row.relation === '续集' &&
    Number.isSafeInteger(row.id) && row.id > 0 && row.id !== anchor.id).map((row) => row.id))
  if (ids.size !== 1) return
  const [id] = ids
  const subject = await fetchSubject(origin, `/v0/subjects/${id}`)
  if (subject?.id !== id || subject.nsfw !== false || !tvAnime(subject)) return
  const scopes = [...subjectNames(subject), ...readCatalogAliases(subject.infobox)].map(searchScope)
  // 续集边本身不能证明季号；必须在续集自己的名称或登记别名里读到。
  if (scopes[0]?.part || (scopes[0]?.season != null && scopes[0].season !== requested.season)) return
  if (scopes.some((scope) => scope.season === requested.season && !scope.part)) return { subject, origin }
}

export async function recoverBangumiSeason(keyword, items, fetchSubject) {
  const requested = searchScope(keyword)
  const anchor = bangumiSeasonAnchor(keyword, requested, items)
  if (anchor) return readBangumiSequel(requested, anchor, fetchSubject)
}

export async function searchWithBangumiSeason(keyword, find, fetchSubject, budget) {
  const requested = searchScope(keyword)
  const stop = new AbortController()
  const earlySignal = budget ? AbortSignal.any([budget, stop.signal]) : stop.signal
  let early
  try {
    const result = await find((page) => {
      if (early || earlySignal.aborted) return
      const anchor = bangumiSeasonAnchor(keyword, requested, page)
      if (!anchor) return
      const { subject, origin } = anchor
      const route = relationPath(subject.id)
      // 只预取一张关系页；续集详情必须等最终候选确认锚点后才查。
      early = { origin, route, request: fetchSubject(origin, route, earlySignal).catch(() => null) }
    })
    const anchor = result && !earlySignal.aborted ? bangumiSeasonAnchor(keyword, requested, result) : null
    if (!anchor) {
      stop.abort()
      return { result, related: null }
    }
    if (early && (early.origin !== anchor.origin || early.route !== relationPath(anchor.subject.id))) {
      stop.abort()
      early = null
    }
    const timeout = AbortSignal.timeout(2400)
    const signal = budget ? AbortSignal.any([budget, timeout]) : timeout
    const related = readBangumiSequel(requested, anchor, async (origin, route) => {
      if (early?.origin === origin && early.route === route) {
        const found = await early.request
        if (Array.isArray(found)) return found
      }
      return fetchSubject(origin, route, signal)
    }).finally(() => stop.abort())
    return { result, related }
  } catch (error) {
    stop.abort()
    throw error
  }
}

export async function enrichBangumiMatches(result, recovery, enrich) {
  if (!recovery) return Promise.all(result.map((entry) => enrich(entry, false)))

  const limit = 12
  // 续集最多占一个候选位，尾项等名单定下来再补全。
  const ready = new Map(result.slice(0, limit - 1).map((entry) => [entry, enrich(entry, false)]))
  // 同 ID 的已核验续集可能取代原条目；不等待被替换的旧任务。
  void Promise.allSettled(ready.values())
  const related = await recovery
  const matches = related ? [related, ...result.filter(({ subject }) => subject.id !== related.subject.id)].slice(0, limit) : result
  return Promise.all(matches.map((entry) => ready.get(entry) ?? enrich(entry, entry === related)))
}

function fillSubjectFields(subject, other) {
  const extra = {}
  if (!bgmCover(subject) && bgmCover(other)) extra.images = other.images
  const count = bgmCount(other.eps_count) ?? bgmCount(other.eps)
  if (!(bgmCount(subject.eps_count) ?? bgmCount(subject.eps)) && count) extra.eps_count = count
  if (!Array.isArray(subject.tags) && Array.isArray(other.tags)) {
    extra.tags = other.tags
    if (!Array.isArray(subject.meta_tags) && Array.isArray(other.meta_tags)) extra.meta_tags = other.meta_tags
  }
  if (!subject.platform && typeof other.platform === 'string' && other.platform.trim()) extra.platform = other.platform
  if (!readCatalogAliases(subject.infobox).length && readCatalogAliases(other.infobox).length) extra.infobox = other.infobox
  return Object.keys(extra).length ? { ...subject, ...extra } : subject
}

export function mergeBangumiPages(pages, limit) {
  const ordered = pages.slice().sort((a, b) => a.priority - b.priority)
  const depth = Math.max(0, ...ordered.map((page) => page.matches.length))
  const picked = new Map()
  // 从每个已返回的接口轮流取候选，镜像重复的 ID 不占额外名额。
  for (let rank = 0; rank < depth && picked.size < limit; rank++) {
    for (const { origin, matches } of ordered) {
      const subject = matches[rank]
      const id = Number(subject?.id)
      if (!subject || picked.has(id)) continue
      picked.set(id, { subject, origin })
      if (picked.size === limit) break
    }
  }
  // 同一目录的 ID 已核对，复用已返回的资料；保留选中的标题和来源。
  for (const { matches } of ordered) {
    for (const other of matches) {
      const hit = picked.get(Number(other.id))
      if (hit && hit.subject !== other) hit.subject = fillSubjectFields(hit.subject, other)
    }
  }
  return [...picked.values()]
}
