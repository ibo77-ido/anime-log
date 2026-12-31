import { bookSearchBase, mediaRef, mediaTerms, rankMedia, requestMedia, type MediaHit, type MediaKind, type MediaResponse, type MediaSource } from '../../shared/media-discovery.mjs'
import { filterCandidate, mediaQuery, publicQueryIssue } from './mediaQuery'
import { lookupTvmaze } from './mediaTvmaze'
import { lookupLibrary } from './mediaOpenLibrary'
export type SourceUpdate = MediaResponse & { rejected?: string[]; excludedRefs?: string[]; source: MediaSource; partial: boolean; aliases: string[]; firstState?: MediaResponse['state']; bookBase?: string }
export const staticMedia = import.meta.env.MODE === 'mobile-pwa'
export function availableSources(kind: MediaKind): MediaSource[] {
  const base: MediaSource[] = ['bgm', 'wikidata', 'wikipedia']
  if (['series','variety','documentary'].includes(kind)) base.push('tvmaze')
  if (kind === 'novel' || kind === 'manga') base.push('openlibrary')
  if (staticMedia) return base
  if (kind === 'novel') return [...base, 'wereadNovel', 'weread']
  if (kind === 'manga') return [...base, 'weread']
  return ['bgm', 'iqiyi', ...base.slice(1)]
}
// 搜索源按设备、品类保存；新加的来源必须显式勾选，不能因切换页面恢复全选。
const sourcesKey = (kind: MediaKind) => 'anime-log:media:sources:1:' + kind
export function selectedSources(kind: MediaKind): MediaSource[] {
  const available = availableSources(kind)
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(sourcesKey(kind)) || 'null')
    if (Array.isArray(saved)) return available.filter(s => saved.includes(s))
  } catch { /* 存储不可用时保留原有来源。 */ }
  return available.filter(s => s === 'bgm' || s === 'iqiyi')
}
export function saveSources(kind: MediaKind, sources: MediaSource[]) {
  try { localStorage.setItem(sourcesKey(kind), JSON.stringify(sources)); return true }
  catch { return false }
}
// 镜像是同一资料库的另一条线路，不能与官方同时发送、合并或算成两个来源。
const mirrorKey = (kind: MediaKind) => 'anime-log:media:bgm-route:1:' + kind
export function mirrorSelected(kind: MediaKind) {
  try { return localStorage.getItem(mirrorKey(kind)) === 'anibt' } catch { return false }
}
export function setMirror(kind: MediaKind, enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(mirrorKey(kind),'anibt')
    else localStorage.removeItem(mirrorKey(kind))
    return true
  } catch { return false }
}
const biliKey = (kind: MediaKind) => 'anime-log:media:check-bili:1:' + kind
export function biliSelected(kind: MediaKind) {
  if (staticMedia || kind === 'novel' || kind === 'manga') return false
  try { return localStorage.getItem(biliKey(kind)) === '1' } catch { return false }
}
export function setBiliCheck(kind: MediaKind, enabled: boolean) {
  try { localStorage.setItem(biliKey(kind),enabled ? '1' : '0'); return true } catch { return false }
}
async function load(kind: MediaKind, query: string, source: MediaSource, signal: AbortSignal, mirror = false, bili = false, checkDetails = false, byBook = false): Promise<MediaResponse> {
  if (source === 'tvmaze') return lookupTvmaze(kind, query, signal, true)
  if (source === 'openlibrary') return lookupLibrary(kind, query, signal, true)
  const route = source === 'bgm' && byBook ? (mirror ? 'bgmMirrorBook' : 'bgmBook')
    : source === 'bgm' && mirror ? 'bgmMirror'
    : source === 'wikidata' && (kind === 'novel' || kind === 'manga') ? (checkDetails ? 'wikidataAuthor' : source)
    : source === 'wikidata' && !staticMedia && bili ? 'wikidataBili'
    : source === 'wikidata' && checkDetails ? 'wikidataYear' : source
  if (staticMedia) return requestMedia(kind, query, route, signal)
  try {
    const res = await fetch('/api/media/search?' + new URLSearchParams({ kind, q: query, source: route }), { signal, cache: 'no-store', redirect: 'error',
      headers: source === 'weread' || source === 'wereadNovel' ? { 'X-Anime-Log-Source': 'weread' } : undefined })
    if (!res.ok) return { state: [401,403,429].includes(res.status) ? 'blocked' : 'http', items: [] }
    const data = await res.json()
    if (!Array.isArray(data?.items) || !['ok', 'empty', 'blocked', 'invalid', 'network', 'timeout', 'http', 'unconfigured'].includes(data.state)) return { state: 'invalid', items: [] }
    return data
  } catch { return { state: signal.aborted ? 'timeout' : 'network', items: [] } }
}
// 各站共享一次首屏期限，但不互相等待。只有有效空响应才会在同一预算内尝试公开别名。
export async function searchMedia(kind: MediaKind, query: string, selected: MediaSource[], cancel: AbortSignal,
  publish: (update: SourceUpdate) => void, lookup = load, mirror = false, bili = false) {
  if (cancel.aborted || publicQueryIssue(kind, query)) return
  const criteria = mediaQuery(kind, query)
  const { title: q, year, author } = criteria
  const checkDetails = kind === 'novel' || kind === 'manga' ? !!author : !!year
  const controller = new AbortController()
  let deadlineResolve!: (response: MediaResponse) => void
  const deadline = new Promise<MediaResponse>(resolve => { deadlineResolve = resolve })
  const stop = () => { controller.abort(); deadlineResolve({ state: 'timeout', items: [] }) }
  const timer = setTimeout(stop, 5000)
  cancel.addEventListener('abort', stop, { once: true })
  try {
    await Promise.all(availableSources(kind).filter(source => selected.includes(source)).map(async source => {
      const lookupSource = async (): Promise<{ response: MediaResponse & Pick<SourceUpdate, 'rejected' | 'excludedRefs'>; aliases: string[] }> => {
        let response = await lookup(kind, q, source, controller.signal, mirror, bili, checkDetails)
        const aliases: string[] = []
        if (source !== 'tvmaze' && source !== 'openlibrary' && source !== 'weread' && source !== 'wereadNovel' && response.state === 'empty' && !controller.signal.aborted) {
          for (const term of mediaTerms(kind, q).slice(1)) {
            aliases.push(term)
            response = await lookup(kind, term, source, controller.signal, mirror, bili, checkDetails)
            if (response.state !== 'empty' || controller.signal.aborted) break
          }
        }
        const rejected = new Set<string>()
        const items = response.items.filter(filterCandidate(criteria, rejected))
        const excludedRefs = response.items.filter(row => !items.includes(row)).map(mediaRef)
        if (items.length !== response.items.length) response = { ...response, items, state: !items.length && response.state === 'ok' ? 'empty' : response.state }
        return { response: excludedRefs.length ? { ...response, rejected: [...rejected], excludedRefs } : response, aliases }
      }
      const result = await Promise.race([lookupSource(), deadline.then(response => ({ response, aliases: [] }))])
      if (!cancel.aborted) publish({ ...result.response, source, aliases: result.aliases, partial: (!!author && !!result.response.supplementFailed) || (result.response.state !== 'ok' && result.response.state !== 'empty') })
    }))
  } finally { clearTimeout(timer); cancel.removeEventListener('abort', stop) }
}

// 空结果、访问限制、异常格式和授权问题不提示立即重试。署名或平台补查失败也不是标题检索失败。
export function canRetrySource({ state }: SourceUpdate) {
  return state === 'timeout' || state === 'network' || state === 'http'
}

export function availableBookBase(kind: MediaKind, query: string, previous?: SourceUpdate) {
  if (publicQueryIssue(kind, query) || previous?.source !== 'bgm' || previous.state !== 'empty' || previous.items.length || previous.bookBase) return ''
  return bookSearchBase(kind, mediaQuery(kind, query).title)
}

// 仅限明确点选的补查；原有单源重试若是补查超时，重试相同的主书名和线路。
export async function searchBookBase(kind: MediaKind, query: string, previous: SourceUpdate, cancel: AbortSignal,
  publish: (update: SourceUpdate) => void, mirror = false) {
  const base = availableBookBase(kind, query, previous)
  const retry = previous.source === 'bgm' && canRetrySource(previous) && previous.bookBase
  if (!base && !retry) return
  await searchMedia(kind, query, ['bgm'], cancel, update => {
    publish({ ...update, firstState: previous.firstState ?? previous.state, bookBase: base || previous.bookBase })
  }, (k, title, source, signal) => load(k, title, source, signal, mirror, false, false, true))
}
export async function retryMediaSource(kind: MediaKind, query: string, previous: SourceUpdate, cancel: AbortSignal,
  publish: (update: SourceUpdate) => void, mirror = false) {
  if (!canRetrySource(previous)) return
  if (previous.bookBase) return searchBookBase(kind, query, previous, cancel, publish, mirror)
  // 沿用原 Bangumi 线路；单源操作不附带 B 站补查，不读取或修改常用来源。
  await searchMedia(kind, query, [previous.source], cancel, update => {
    // 例如 TVmaze 核对别名中途失败时，已经核实的候选仍然有效。
    const fresh = new Set([...update.items.map(mediaRef), ...(update.excludedRefs ?? [])])
    const kept = previous.items.filter(hit => !fresh.has(mediaRef(hit)))
    publish({ ...update, firstState: previous.firstState ?? previous.state,
      items: [...update.items, ...kept],
      aliases: kept.length ? [...new Set([...update.aliases, ...previous.aliases])] : update.aliases })
  }, undefined, mirror)
}
export function combinedResults(kind: MediaKind, query: string, updates: SourceUpdate[], offline: MediaHit[] = []) {
  // 同一身份只占一位；离线命中可先展示，但前缀匹配不能压过稍后到达的精确题名。
  const {title:q, matches} = mediaQuery(kind, query)
  // 本次已明确排除的同源编号也要从离线候选移除。清空本轮查询后仍可单独查看目录。
  const excluded = new Set(updates.flatMap(update => update.excludedRefs ?? []))
  const pool: MediaHit[] = offline.filter(hit => hit.kind === kind && !excluded.has(mediaRef(hit)) && matches(hit))
  if (!q) return pool.slice(0, 10)
  // 交错放入相同名次，不能因网络快慢改变终排，别名命中保留原词。
  const ordered = availableSources(kind).map(s => updates.find(u => u.source === s)).filter(x => x !== undefined)
  const count = Math.max(0, ...ordered.map(r => r.items.length))
  for (let i = 0; i < count; i++) for (const r of ordered) {
    const hit = r.items[i]
    if (!hit || hit.source !== r.source || hit.kind !== kind || !matches(hit)) continue
    if (r.aliases.length && !rankMedia([hit], kind, q).length) {
      const exact = r.aliases.some(term => [hit.title, hit.originalTitle, ...(hit.aliases ?? [])].includes(term))
      if (exact) pool.push({ ...hit, aliases: [...(hit.aliases ?? []), q] })
    } else pool.push(hit)
  }
  return rankMedia(pool, kind, q)
}
