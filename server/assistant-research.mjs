import { bangumiResearchOffset } from './bgm-episode-number.mjs'
import { randomUUID } from 'node:crypto'
import { parseResearchCall } from '../shared/assistant-tools.mjs'

const shorten = (text, n) => typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, n) : ''
const words = input => input?.split(/[,，]/).map(s => s.trim()).filter(Boolean) ?? []
const plain = input => shorten(input, 800).replace(/<[^>]*>/g, '').replace(/&(?:amp|quot|lt|gt|#39);/g, s => ({ '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&#39;': "'" })[s])
const positiveId = n => Number.isInteger(n) && n > 0
const pageSize = 100
const candidateLimit = 8
const matchKey = text => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const latinDigitToken = /^[\p{Script=Latin}\p{N}_]+$/u
const latinDigitBefore = /[\p{Script=Latin}\p{N}\p{M}_]$/u
const latinDigitAfter = /^[\p{Script=Latin}\p{N}\p{M}_]/u

function episodeClues(input) {
  const distinct = new Set(input?.split(/[,，、]/u).map(term => matchKey(term).trim()).filter(term => /[\p{L}\p{N}]/u.test(term)))
  return [...distinct].map(key => {
    const weight = [...key].length
    // Keep short CJK terms such as a single kanji. Short Latin terms should not hit inside words.
    return { key, weight, needsBoundary: weight <= 3 && latinDigitToken.test(key) }
  })
}

function findClues(text, clues) {
  return clues.flatMap(clue => {
    let at = text.indexOf(clue.key)
    while (at >= 0) {
      const end = at + clue.key.length
      if (!clue.needsBoundary || (!latinDigitBefore.test(text.slice(Math.max(0, at - 2), at)) && !latinDigitAfter.test(text.slice(end, end + 2)))) {
        return [{ ...clue, at }]
      }
      at = text.indexOf(clue.key, at + 1)
    }
    return []
  })
}

function originalRange(original, normalized, hit) {
  const end = hit.at + hit.key.length
  if (normalized === original) return [hit.at, end]
  // Width folding and combining marks may change offsets. Map back to source graphemes
  // and verify the selected span before using it as the anchor of a verbatim quote.
  let length = 0, previousSpace = false, start
  for (const { segment, index } of graphemes.segment(original)) {
    const key = matchKey(segment)
    const size = key.length - Number(previousSpace && key.startsWith(' '))
    previousSpace = key.endsWith(' ')
    if (!size) continue
    if (start === undefined && length + size > hit.at) start = index
    length += size
    if (length >= end) {
      const stop = index + segment.length
      return matchKey(original.slice(start, stop)).includes(hit.key) ? [start, stop] : null
    }
  }
  return null
}

function episodeExcerpt(overview, normalized, anchor) {
  if (!overview) return { quote: '', preview: '', anchored: false }
  const range = anchor && originalRange(overview, normalized, anchor)
  const segments = graphemes.segment(overview)
  // Downstream may shorten the excerpt. Put the strongest term near the front.
  const context = range ? Math.max(0, Math.min(36, 120 - (range[1] - range[0]))) : 0
  const start = range ? segments.containing(Math.max(0, range[0] - context)).index : 0
  const end = segments.containing(start + 325)?.index ?? overview.length
  const quote = overview.slice(start, end).trim()
  return { quote, preview: `${start ? '…' : ''}${shorten(quote, 325)}${end < overview.length ? '…' : ''}`,
    anchored: !!range && range[1] <= end }
}

function episodeCandidate(row, clues, requestedClues) {
  const overview = typeof row.desc === 'string' ? row.desc.trim() : ''
  const normalized = matchKey(overview)
  const hits = findClues(normalized, clues)
  const titleKeys = [row.name_cn, row.name].filter(name => typeof name === 'string').map(matchKey)
  const titleHits = new Set(titleKeys.flatMap(title => findClues(title, clues).map(hit => hit.key))).size
  const anchor = hits.reduce((best, hit) => !best || hit.weight > best.weight || hit.weight === best.weight && hit.at < best.at ? hit : best, null)
  const { quote, preview, anchored } = episodeExcerpt(overview, normalized, anchor)
  const plot = (!requestedClues || anchored) && (quote.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 6 ? quote : ''
  return { row, plot, preview, hits: hits.length, titleHits,
    strength: hits.reduce((sum, hit) => sum + hit.weight, 0),
    rank: hits.length ? (plot ? 3 : 2) : titleHits ? 1 : 0 }
}

function readCatalogPage(data, limit) {
  if (!data || data.error || !Array.isArray(data.data)) throw new Error('资料接口未返回有效结果')
  return { records: data.data.slice(0, limit), total: Number.isInteger(data.total) && data.total >= 0 ? data.total : null }
}

export function createAssistantResearch({ fetchCatalog, fetchWeb = fetch, webKey, clock = Date.now }) {
  const cache = new Map()
  // Only opaque IDs travel back to the server; the model never sees these receipts.
  const evidence = new Map()
  function issue(tool, fact, turnId) {
    if (evidence.size >= 1024) evidence.delete(evidence.keys().next().value)
    const receipt = randomUUID()
    evidence.set(receipt, { tool, fact, turnId, until: clock() + 3 * 60_000 })
    const { plot, ...visible } = fact
    return { ...visible, receipt }
  }
  function resolveFact(tool, receipt, turnId) {
    const item = evidence.get(receipt)
    return item?.tool === tool && item.turnId === turnId && item.until > clock() ? item.fact : null
  }
  const canonical = s => s?.normalize('NFC').replace(/\s+/g, ' ').trim() ?? ''
  // Store public upstream records, not personalized answers or lookup clues.
  async function cached(key, ttl, fetcher, signal) {
    signal.throwIfAborted()
    const item = cache.get(key)
    if (item && item.until > clock()) {
      cache.delete(key)
      cache.set(key, item)
      return { ...item.data, hit: true }
    }
    cache.delete(key)
    const data = await fetcher()
    signal.throwIfAborted()
    if (cache.size >= 96) cache.delete(cache.keys().next().value)
    cache.set(key, { data, until: clock() + (data.records.length ? ttl : Math.min(ttl, 45_000)) })
    return { ...data, hit: false }
  }
  async function run(input, signal, turnId) {
    const call = parseResearchCall(input, !!webKey)
    if (!call) throw Object.assign(new Error('未启用这个资料源，或检索参数不正确'), { status: 400 })
    const { kind, args } = call
    const budget = AbortSignal.any([signal, AbortSignal.timeout(11_000)])
    try {
      let facts, note
      if (kind === 'catalog' || kind === 'browse') {
        const tags = [...new Set(words(args.tags).map(canonical))].sort()
        const keyword = canonical(args.keyword).replace(/^《(.+)》$/, '$1')
        async function lookup(selected) {
          return cached(JSON.stringify(['catalog', keyword, selected]), keyword ? 30 * 60_000 : 5 * 60_000, async () => {
            const data = await fetchCatalog('/v0/search/subjects?limit=8', budget, {
              keyword, sort: keyword ? 'match' : 'heat', filter: { type: [2], nsfw: false, ...(selected.length ? { tag: selected } : {}) },
            })
            return readCatalogPage(data, candidateLimit)
          }, budget)
        }
        let { records, total, hit } = await lookup(tags)
        let broader = ''
        if (!records.length && tags.length > 1) {
          // Tag conjunction can be too strict. Widen to a single tag and state the new scope.
          const first = canonical(words(args.tags)[0])
          ;({ records, total, hit } = await lookup([first]))
          broader = `组合标签本次未返回候选；已改查单标签「${first}」。`
        }
        facts = records.filter(row => positiveId(row?.id)).flatMap(row => {
          const title = shorten(row.name_cn, 140) || shorten(row.name, 140)
          return title ? [{ title, subject: row.id, url: `https://bgm.tv/subject/${row.id}`,
            detail: [row.platform, row.date ?? row.air_date, row.eps > 0 ? `共 ${row.eps} 集` : '',
              shorten(row.name, 60), shorten(row.summary, 245),
              Array.isArray(row.tags) ? row.tags.slice(0, 9).map(t => shorten(t?.name, 24)).filter(Boolean).join('、') : '',
            ].filter(Boolean).join(' · ').slice(0, 455),
          }] : []
        })
        const coverage = total > records.length ? `（源站报告 ${total} 条）` : ''
        note = (hit ? '复用近期目录缓存。' : '') + broader + (facts.length
          ? `仅展示本页 ${facts.length} 条可用目录候选${coverage}；简介和标签不代表符合全部偏好。`
          : records.length ? '本页有返回，但没有可用的作品条目；不代表目录中没有作品。'
            : 'Bangumi 目录本次未返回匹配；可改用更少标签、别名或公开网页。')
      } else if (kind === 'episodes') {
        const pageAt = offset => cached(`episodes:${args.subject}:${offset}`, 10 * 60_000, async () =>
          readCatalogPage(await fetchCatalog(`/v0/episodes?subject_id=${args.subject}&type=0&limit=${pageSize}&offset=${offset}`, budget), pageSize), budget)
        const { records: rows, total, hit } = await pageAt(args.offset)
        const match = row => row?.subject_id === args.subject && row.type === 0 && positiveId(row.id) && Number.isFinite(row.sort) && row.sort > 0
        const valid = rows.filter(match)
        let first = [], firstUnavailable = false
        if (args.offset === 0) first = rows
        else if (valid.length) {
          try { first = (await pageAt(0)).records }
          catch { signal.throwIfAborted(); firstUnavailable = true }
        }
        const offset = bangumiResearchOffset(first, first.filter(match), valid)
        const clues = episodeClues(args.clues)
        const candidates = valid.map(row => episodeCandidate(row, clues, args.clues !== null))
          .sort((a, b) => b.rank - a.rank || b.strength - a.strength || b.hits - a.hits || b.titleHits - a.titleHits || a.row.sort - b.row.sort)
        facts = candidates.slice(0, candidateLimit).map(({ row, plot, preview, hits, titleHits }) => {
          const episode = offset !== null && row.sort > offset ? row.sort - offset : undefined
          const label = episode === undefined ? `累计编号 ${row.sort}（条目内编号未知）` : `第 ${episode} 集`
          const name = shorten(row.name_cn, 95) || shorten(row.name, 95)
          return { title: `${label}${name ? ` · ${name}` : ''}`,
            url: `https://bgm.tv/ep/${row.id}`, subject: args.subject, episode, plot,
            detail: [`Bangumi 条目 ${args.subject}${episode !== undefined && episode !== row.sort ? ` · 源站累计编号 ${row.sort}` : ''}`,
              hits ? `简介匹配 ${hits} 个线索词` : titleHits ? `仅标题匹配 ${titleHits} 个线索词` : '',
              preview || '未收录分集剧情简介'].filter(Boolean).join(' · '),
          }
        })
        let coverage
        if (!rows.length) coverage = '本页未返回分集；不代表其他页没有资料。'
        else if (!valid.length) coverage = '本页无可用的本条目正片（已忽略其他条目或无效记录）。'
        else if (!clues.length) coverage = `${args.clues === null ? '未提供剧情线索' : '未提供可用的剧情线索'}；列出的分集仅供浏览。`
        else {
          const descriptionHits = candidates.filter(candidate => candidate.hits).length
          const titleOnly = candidates.filter(candidate => !candidate.hits && candidate.titleHits).length
          const quotable = facts.filter(fact => fact.plot && fact.episode !== undefined).length
          coverage = descriptionHits || titleOnly
            ? `本页简介命中 ${descriptionHits} 条，仅标题线索命中 ${titleOnly} 条；${quotable ? `展示中有 ${quotable} 条带编号和可引用摘录` : '展示中无可引用的剧情摘录和编号组合'}，词面命中不等于确认情节。`
            : '本页简介和标题均未命中；列出的分集仅供浏览，不能据此断定集号。'
        }
        const nextOffset = args.offset + pageSize
        const next = nextOffset <= 9900 && (total !== null ? total > nextOffset : rows.length === pageSize)
          ? ` ${total === null ? '总数未知，可尝试' : ''}下一页偏移 ${nextOffset}。` : ''
        note = `${hit ? '复用近期分集资料；按本轮线索重新匹配。' : ''}仅查 Bangumi 条目 ${args.subject}（偏移 ${args.offset}，本页 ${valid.length} 条可用正片，仅展示 ${facts.length} 条）。${coverage}${firstUnavailable ? '首页编号依据未取得，季内编号暂不确定。' : ''}${next}`
      } else {
        const url = new URL('https://api.search.brave.com/res/v1/web/search')
        const query = canonical(args.query)
        url.search = new URLSearchParams({ q: query, count: '6', safesearch: 'strict', text_decorations: 'false' }).toString()
        // General search caching is not assumed to be allowed by the configured provider plan.
        const records = await (async () => {
          const response = await fetchWeb(url, { signal: budget, redirect: 'error', headers: { Accept: 'application/json', 'X-Subscription-Token': webKey } })
          if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new Error('搜索接口未返回结果') }
          const data = await response.json()
          if (!data || data.error || (data.type != null && data.type !== 'search')) throw new Error('搜索响应异常')
          if (Array.isArray(data.web?.results)) return data.web.results.slice(0, 6)
          if (data.type === 'search' && data.web == null) return []
          throw new Error('搜索响应异常')
        })()
        facts = records.flatMap(row => {
          let link
          try { link = new URL(row?.url) } catch { return [] }
          if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password || link.href.length > 1000) return []
          const snippet = plain(row.description).slice(0, 385)
          return [{ title: plain(row.title).slice(0, 140) || link.hostname,
            detail: `${link.hostname} · ${snippet ? `网页搜索摘要：${snippet}` : '此候选未返回网页摘要'}`, url: link.href }]
        })
        note = (facts.length ? `展示本次返回的 ${facts.length} 条可用网页候选（最多 6 条）。`
          : records.length ? '搜索有返回，但没有可用的网页链接。' : '本次搜索未返回网页候选；不代表网上没有相关资料。')
          + '只读取公开网页搜索摘要，没有阅读网页全文。摘要可提示候选，不作为查证集号的单独依据。'
      }
      signal.throwIfAborted()
      return { ok: true, facts: facts.map(fact => issue(kind, fact, turnId)), note }
    } catch {
      signal.throwIfAborted()
      return { ok: true, facts: [], unavailable: true, note: `${kind === 'web' ? '网页搜索' : 'Bangumi 资料'}暂时无法取得；这不等于没有匹配。` }
    }
  }
  return { run, resolveFact }
}
