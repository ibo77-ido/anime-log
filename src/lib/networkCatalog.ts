import type { EdgeKind, Network, WorkNode } from './r7'
import { searchScope } from '../../shared/search-scope.mjs'

// 独立命名空间：原助手关系页已滤掉非动画和原始类型，不能用它来补全跨媒介事实。
const key = 'anime-log-r7-relations-public-v1'
export const freshness = 86_400_000
const limit = 48
const media = { 1: '书籍', 2: '动画', 6: '影视' } as const
type Type = keyof typeof media
interface Link { id: number; type: Type; title: string; relation: string; year?: string; cover?: string }
interface Page { id: number; fetchedAt: number; links: Link[]; partial: boolean; truncated: boolean }
const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0
const clean = (s: unknown) => typeof s === 'string' && s.length <= 200 && !/[<>\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|:\/\/|www\./i.test(s) ? s.trim() : ''

// 关系词描述的是“返回项相对于被查条目”的位置。改编、不同演绎等没有给出来源方向。
// 语义依据：bangumi/common 的 subject_relations.yml。宽泛或反向不唯一的词仅供本人核对。
interface Rule { kind: EdgeKind; reverse?: boolean; uncertain?: boolean; medium?: Type }
const rules: Record<string, Rule> = {
  续集: { kind: 'sequel' }, 前传: { kind: 'prequel', reverse: true },
  番外篇: { kind: 'side', reverse: true }, 外传: { kind: 'side', reverse: true }, 主线故事: { kind: 'side' },
  总集篇: { kind: 'recap', reverse: true }, 全集: { kind: 'recap', uncertain: true },
  原作: { kind: 'adaptation' }, 改编自: { kind: 'adaptation' }, 改编: { kind: 'adaptation', uncertain: true },
  // v0 有时只标明目标媒介。归入待核对，不按书籍优先或年份猜原作。
  书籍: { kind: 'adaptation', medium: 1 }, 动画: { kind: 'adaptation', medium: 2 }, 三次元: { kind: 'adaptation', medium: 6 },
  重制版: { kind: 'remake', reverse: true }, 不同演绎: { kind: 'edition', uncertain: true },
  不同版本: { kind: 'edition', uncertain: true }, 系列: { kind: 'part', uncertain: true },
  单行本: { kind: 'part', reverse: true, uncertain: true }, 衍生: { kind: 'side', reverse: true, uncertain: true },
}

// 关系行不保证有发行日期。只认显式、有效且相互一致的字段，不取标题、HTTP Date 或相邻作品年份。
function releaseYear(year: unknown, date?: unknown) {
  const y = typeof year === 'number' || typeof year === 'string' ? String(year) : ''
  if (y && !/^(?:18|19|20)\d\d$/.test(y)) return ''
  if (date == null || date === '') return y
  if (typeof date !== 'string' || !/^(?:18|19|20)\d\d(?:-(?:0[1-9]|1[0-2])(?:-\d\d)?)?$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date)) return ''
  return !y || date.startsWith(y) ? date.slice(0, 4) : ''
}

// 比图片代理更窄：仅允许官方 HTTPS 封面，文件名须属于该条目；拒绝凭据、参数和占位图。
function officialCover(value: unknown, id: number): value is string {
  if (typeof value !== 'string' || value.length > 180) return false
  const match = /^https:\/\/(?:lain\.)?bgm\.tv\/(?:r\/[1-9]\d{0,3}\/)?pic\/cover\/[lcmsg]\/[\da-f]{2}\/[\da-f]{2}\/([1-9]\d*)(?:_\w{1,32})?\.(?:jpe?g|png|webp)$/.exec(value)
  return match?.[1] === String(id)
}

function parse(data: unknown, id: number, cached: boolean) {
  if (!Array.isArray(data)) throw new Error('Bangumi 未返回可核对的关系表。')
  const result = new Map<string, Link>()
  let partial = data.length > 200
  for (const row of data.slice(0, 200)) {
    const title = cached ? clean(row?.title) : clean(row?.name_cn) || clean(row?.name)
    const relation = clean(row?.relation)
    if (!validId(row?.id) || row.id === id || !title || ![1, 2, 6].includes(row.type) || !Object.hasOwn(rules, relation) ||
        (rules[relation].medium && rules[relation].medium !== row.type)) {
      partial = true
      continue
    }
    const ref = `${row.id}:${row.type}:${relation}`
    if (result.has(ref)) continue
    const year = releaseYear(row.year, cached ? undefined : row.date)
    const images = row.images
    const choices: unknown[] = cached ? [row.cover] : [images?.common, images?.medium, images?.large, images?.small, images?.grid]
    const cover = choices.find((value): value is string => officialCover(value, row.id))
    result.set(ref, { id: row.id, type: row.type, title, relation, ...(year && { year }), ...(cover && { cover }) })
  }
  return { links: [...result.values()], partial, truncated: data.length > 200 }
}

// 浏览器禁止读写或配额不足时，仅当次会话可用。读取时仍按公开响应的白名单重新校验。
const session = new Map<number, Page>()
function pages(now: number) {
  const result = new Map<number, Page>()
  try {
    const raw = localStorage.getItem(key)
    const entries: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(entries)) for (const page of entries.slice(0, limit)) {
      if (!validId(page?.id) || !validId(page.fetchedAt) || page.fetchedAt > now || now - page.fetchedAt > 30 * freshness ||
          typeof page.partial !== 'boolean' || typeof page.truncated !== 'boolean' || !Array.isArray(page.links) || result.has(page.id)) continue
      const data = parse(page.links, page.id, true)
      result.set(page.id, { id: page.id, fetchedAt: page.fetchedAt, links: data.links,
        partial: data.partial || page.partial || page.truncated, truncated: page.truncated || data.truncated })
    }
  } catch { /* 无存储权限或损坏时，不影响本地关联。 */ }
  for (const page of session.values()) {
    if (page.fetchedAt <= now && now - page.fetchedAt <= 30 * freshness && page.fetchedAt > (result.get(page.id)?.fetchedAt ?? 0)) result.set(page.id, page)
  }
  return result
}

function save(page: Page) {
  const all = pages(page.fetchedAt)
  all.delete(page.id)
  const list = [page, ...all.values()].slice(0, limit)
  try {
    localStorage.setItem(key, JSON.stringify(list))
    session.clear()
    return true
  } catch {
    session.set(page.id, page)
    if (session.size > limit) session.delete(session.keys().next().value!)
    return false
  }
}

function report(page: Page) {
  if (page.partial) return `仅部分可核对：${page.links.length} 条。已跳过不支持的类型、未知关系或无效项，不能认定目录完整。`
  return page.links.length ? `本次范围有 ${page.links.length} 条关系线索，方向不明时需手动核对。` : '本次来源未返回关联，不代表作品之间没有关系。'
}

const pending = new Map<number, symbol>()
/** 只能从核对单个公开 ID 的明确操作调用。本地库、用户输入、当前 URL 都不进请求。 */
export async function lookupNetwork(id: number, confirmedId: number, signal: AbortSignal): Promise<string> {
  if (!validId(id) || id !== confirmedId) throw new Error('请单独确认当前 Bangumi 条目 ID。')
  signal.throwIfAborted()
  const now = Date.now()
  const old = pages(now).get(id)
  if (old && !old.truncated && now - old.fetchedAt < freshness) return `已使用 24 小时内的本机缓存。${report(old)}`
  const ticket = Symbol()
  const request = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  pending.set(id, ticket)
  try {
    let response: Response
    try {
      response = await fetch(`https://api.bgm.tv/v0/subjects/${id}/subjects`, {
        method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: request,
      })
    } catch {
      throw new Error('Bangumi 暂时无法连接，本地关系和旧缓存未改变。')
    }
    if (response.status === 400) throw new Error('Bangumi 不接受此查询，请核对公开条目 ID。')
    if (response.status === 429) throw new Error('Bangumi 查询被限流，请稍后再试。')
    if (response.status === 401 || response.status === 403) throw new Error('Bangumi 未开放此次匿名查询，已停止，不尝试登录。')
    if (response.status === 404) throw new Error('Bangumi 未找到此公开条目，不能据此判定没有关联。')
    if (![200, 206].includes(response.status) || response.redirected) throw new Error('Bangumi 关系暂不可用，未更换来源。')
    const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
    if (mime && mime !== 'application/json') throw new Error('Bangumi 关系表读取不完整，响应不是 JSON。')
    let data: unknown
    try { data = await response.json() } catch { throw new Error('Bangumi 关系表读取不完整，请稍后重试。') }
    request.throwIfAborted()
    if (pending.get(id) !== ticket) throw new Error('已有更新的查询，本次响应已丢弃。')
    const page = { id, fetchedAt: Date.now(), ...parse(data, id, false) }
    page.truncated ||= response.status === 206
    page.partial ||= page.truncated
    if (page.partial && !page.links.length) return report(page) + ' 未覆盖旧缓存。'
    return report(page) + (save(page) ? ' 已在本机缓存。' : ' 存储不可用，仅本次会话可用。')
  } catch (error) {
    signal.throwIfAborted()
    if (request.aborted) throw new Error('Bangumi 关系查询超时，旧缓存未改变。')
    throw error
  } finally {
    if (pending.get(id) === ticket) pending.delete(id)
  }
}

function typeOf(node: WorkNode): Type {
  return node.category === 'anime' ? 2 : node.category === 'screen' ? 6 : 1
}

function wrongScope(node: WorkNode, link: Link) {
  if (typeOf(node) !== link.type) return true
  const title = node.title + ' ' + node.edition
  const local = searchScope(title), remote = searchScope(link.title)
  const split = (s: string) => s.match(/[上下](?:篇|编|卷|部|册)|第\s*[\d一二三四五六七八九十]+\s*[卷册]/)?.[0]
  return local.part !== remote.part || split(title) !== split(link.title) ||
    (local.season !== null && remote.season !== null && local.season !== remote.season)
}

function external(link: Link): WorkNode {
  const { id, type, title } = link
  return { id: `bgm:${id}`, bgmId: id, title, media: media[type], level: 'external',
    category: type === 1 ? 'book' : type === 2 ? 'anime' : 'screen', year: link.year ?? '', edition: '',
    ...(link.cover && { cover: link.cover }),
    collected: false, started: false, done: false, position: '' }
}

/** 只投影从当前可见身份到达的已查页面。多重归属时保留线索，不选择“第一条”写进本地身份。 */
export function cachedNetwork(nodes: WorkNode[], now: number): Network {
  const result: Network = { nodes: [], edges: [] }
  const catalog = pages(now)
  if (!catalog.size) return result
  const owners = new Map<number, WorkNode | null>()
  const queue = new Set<number>()
  const warnings = new Set<string>()
  for (const node of nodes) {
    if (!validId(node.bgmId)) continue
    owners.set(node.bgmId, owners.has(node.bgmId) ? null : node)
    queue.add(node.bgmId)
  }
  const remote = new Map<number, WorkNode>()
  const mismatched = new Set<number>()
  for (const id of queue) {
    const page = catalog.get(id)
    if (!page) continue
    const anchor = owners.get(id) ?? remote.get(id)
    if (!anchor || owners.get(id) === null) {
      warnings.add('一个公开 ID 对应多条记录，需先核对具体版本。')
      continue
    }
    if (page.partial) warnings.add('部分来源项未能核对，不能据此判断系列完整性。')
    for (const link of page.links) {
      const local = owners.get(link.id)
      let target = local ?? remote.get(link.id)
      if (local === null || target && wrongScope(target, link)) {
        mismatched.add(link.id)
        warnings.add('有公开条目与本地媒介、分篇或版本范围不一致，已停止自动匹配。')
        target = remote.get(link.id)
      }
      if (!target) {
        target = external(link)
        remote.set(link.id, target)
        result.nodes.push(target)
      }
      const { kind, reverse, uncertain, medium } = rules[link.relation]
      const [from, to] = reverse ? [target, anchor] : [anchor, target]
      const same = typeOf(from) === typeOf(to) && (from.category === to.category || from.category === 'book' || to.category === 'book')
      const expiresAt = page.fetchedAt + freshness
      // 影视与动画可互为「不同演绎」，这不等于二者是同一媒介的版本，更不证明改编方向。
      const crossMedia = kind === 'adaptation' || kind === 'remake' || link.relation === '不同演绎'
      const incompatible = medium ? typeOf(anchor) === medium : !same && !crossMedia
      const candidate = medium !== undefined || uncertain || page.truncated
      const status = expiresAt <= now ? 'expired' : incompatible ? 'conflict' : candidate ? 'candidate' : 'confirmed'
      const caveat = medium ? ' · 仅标明关联媒介，未证明是否改编及方向' : uncertain ? ' · 来源未确定具体方向或关系' : ''
      result.edges.push({ id: `bgm:${id}:${link.id}:${link.relation}`, from: from.id, to: to.id, kind, status, source: 'bgm',
        evidence: `Bangumi #${id} →「${link.relation}」#${link.id}${caveat}${page.truncated ? ' · 部分响应' : ''}`,
        updatedAt: page.fetchedAt, expiresAt })
      if (status === 'confirmed' && !mismatched.has(link.id)) queue.add(link.id)
    }
  }
  if (mismatched.size) {
    const ids = new Set([...nodes, ...result.nodes].filter(n => n.bgmId && mismatched.has(n.bgmId)).map(n => n.id))
    for (const e of result.edges) if (e.status !== 'expired' && (ids.has(e.from) || ids.has(e.to))) e.status = 'conflict'
  }
  if (warnings.size) result.notice = [...warnings].join(' ')
  return result
}
