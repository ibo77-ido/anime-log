import { splitMediaYear } from './mediaQuery'
import { mediaTitleKey, rankMedia, type MediaHit, type MediaKind, type MediaResponse } from '../../shared/media-discovery.mjs'

// https://www.tvmaze.com/api — 只存作品级基本事实和来源页，不采纳分集、简介、剧照或 officialSite。
const types: Partial<Record<MediaKind, string[]>> = {
  series: ['Scripted'], documentary: ['Documentary'], variety: ['Variety','Reality','Game Show','Talk Show'],
}
const plain = (v: unknown) => typeof v === 'string' && v.length <= 180 && !/[\x00-\x1f\x7f<>\ufffd\u202a-\u202e\u2066-\u2069]|:\/\//.test(v) ? v.trim() : ''
const api = 'https://api.tvmaze.com/'
const failed = (state: MediaResponse['state']): MediaResponse => ({ state, items: [] })
type Show = { id: number; name: string; type: string; url: string; genres?: unknown[]; premiered?: string | null; language?: string
  network?: { country?: { name?: string } }; webChannel?: { country?: { name?: string } } }
// 明确的异类标签只能否决，不能把该节目转塞进另一个分类；普通题材不参与分流。
function conflicts(genre: string, kind: MediaKind) {
  return /^(?:anime|animation|animated series|cartoon|film|movie)$/i.test(genre) ||
    (kind !== 'documentary' && /^documentary$/i.test(genre)) ||
    (kind !== 'variety' && /^(?:variety|reality|game show|talk show)$/i.test(genre)) ||
    (kind !== 'series' && /^scripted$/i.test(genre))
}
function premiereYear(date: unknown) {
  if (typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) return ''
  return new Date(date).toISOString().slice(0,10) === date ? date.slice(0,4) : ''
}
function candidate(s: Show, kind: MediaKind): MediaHit | null {
  if (!s || !Number.isSafeInteger(s.id) || !plain(s.name) || !plain(s.type) || typeof s.url !== 'string' ||
      /^https:\/\/www\.tvmaze\.com\/shows\/([1-9]\d{0,8})\/[a-z0-9-]+$/.exec(s.url)?.[1] !== String(s.id)) throw Error('节目身份异常')
  if (!types[kind]?.includes(s.type)) return null
  const genres = s.genres ?? []
  if (!Array.isArray(genres) || genres.some(g => !plain(g))) throw Error('节目分类异常')
  if (genres.some(g => conflicts(plain(g),kind))) return null
  const region = plain(s.network?.country?.name) || plain(s.webChannel?.country?.name)
  const title = plain(s.name)
  return { kind, source:'tvmaze', sourceId:String(s.id), sourceType:'show', title, originalTitle:title,
    region, year:premiereYear(s.premiered),
    platform: [s.type,plain(s.language)].filter(Boolean).join(' · '), level:'info', pageUrl:s.url }
}
const season = /第[〇零一二三四五六七八九十百两\d]+季$/u
function isInstallment(text: string) {
  const name = text.normalize('NFKC')
  return /第[〇零一二三四五六七八九十百两\d]+[季集部期]|番外|特[别別]篇|先[导導]片|纯享版|精编版/.test(mediaTitleKey(name)) ||
    /\b(?:season\s*\d+|s\d+(?:e\d+)?|episode\s*\d+|specials?)\b|\s+\d{1,3}$/i.test(name)
}
let blockedUntil = 0
export async function lookupTvmaze(kind: MediaKind, q: string, signal: AbortSignal, titleOnly = false): Promise<MediaResponse> {
  if (!Object.hasOwn(types,kind) || !mediaTitleKey(q) || q.length > 100 || /[\x00-\x1f]|:\/\//.test(q)) return failed('invalid')
  let failure: MediaResponse['state'] = 'network'
  async function read(path: string) {
    if (signal.aborted) throw Error('已取消')
    if (Date.now() < blockedUntil) { failure = 'blocked'; throw Error('稍后再试') }
    failure = 'network'
    const res = await fetch(api + path, { signal, credentials:'omit', redirect:'error', referrerPolicy:'no-referrer' })
    if (res.status !== 200) {
      failure = [401,403,429].includes(res.status) ? 'blocked' : 'http'
      if (res.status === 429) blockedUntil = Date.now() + 10_000
      await res.body?.cancel()
      throw Error('节目服务未返回')
    }
    const text = await res.text()
    failure = 'invalid'
    if (!text.trimStart().startsWith('[') && /captcha|验证码|just a moment/i.test(text)) failure = 'blocked'
    const rows = JSON.parse(text)
    if (!Array.isArray(rows)) throw Error('节目响应异常')
    return rows
  }
  // 年份只作整年限定，不能靠年份命中，也不拆作为完整片名的四位数。
  const {title:nameQuery, year:requestedYear} = titleOnly ? {title:q,year:''} : splitMediaYear(q)
  const requested = mediaTitleKey(nameQuery)
  if (!requested) return failed('invalid')
  const fullQuery = mediaTitleKey(q)
  const matches = (name: string) => name === requested || name === fullQuery
  const verified: MediaHit[] = []
  function accept(hit: MediaHit) {
    // 仅在题名、首播年都核实后保留带年查询，供跨源重排；不替换节目正名或资料页。
    verified.push(requestedYear && mediaTitleKey(hit.title) !== fullQuery ? {...hit, aliases:[...(hit.aliases ?? []),q]} : hit)
  }
  try {
    const rows = await read('search/shows?' + new URLSearchParams({q:nameQuery}))
    const check: MediaHit[] = []
    for (const row of rows) {
      const hit = candidate(row?.show,kind)
      if (!hit || (requestedYear && requestedYear !== hit.year)) continue
      const name = mediaTitleKey(hit.title)
      const ordinarySeason = season.test(name) && name.replace(season,'') === requested.replace(season,'') &&
        rankMedia([hit],kind,nameQuery).length > 0
      if (matches(name) || ordinarySeason) accept(hit)
      // 排序器还接受子串，不能以此确认节目。拒绝此类弱匹配，不把它们改成额外的别名请求。
      else if (!rankMedia([hit],kind,q).length && !isInstallment(nameQuery) && !isInstallment(hit.title)) check.push(hit)
    }
    // 模糊搜索本身不证明别名。至多再查两个同媒介候选，仅接受逐字匹配的公开别名。
    for (const hit of check.slice(0,2)) {
      const names = await read(`shows/${hit.sourceId}/akas`)
      const name = names.map(a => plain(a?.name)).find(a => a && matches(mediaTitleKey(a)))
      if (name) accept({ ...hit, title:name, aliases:[hit.title], summary:hit.title })
    }
  } catch {
    if (signal.aborted) return failed('timeout')
    if (!verified.length) return failed(failure)
    // 某个别名核对失败不应丢掉已经核实的同名版本，同时保留错误状态。
    return { state:failure, items:rankMedia(verified,kind,q) }
  }
  return signal.aborted ? failed('timeout') : { state:verified.length?'ok':'empty',items:rankMedia(verified,kind,q) }
}
