import { removed, type ShelfRecord } from './mediaShelf'
import { splitMediaYear } from './mediaQuery'
import { mediaRef, mediaTitleKey, rankMedia, type MediaHit, type MediaKind, type MediaResponse } from '../../shared/media-discovery.mjs'

// 仅低频、用户发起的作品检索，桌面和 PWA 都由当前页面直连。无站点代理、预取或批量下载。
// API: https://openlibrary.org/dev/docs/api/search 。一条作品可能关联多语种版本。
const fields = 'key,title,author_name,first_publish_year,subject,editions,editions.key,editions.title,editions.isbn'
const editionKey = /^\/books\/OL[1-9]\d{0,14}M$/
type Book = {
  key?: string; title?: string; author_name?: unknown[]; first_publish_year?: number; subject?: unknown[]
  editions?: { numFound?: number; start?: number; numFoundExact?: boolean; docs?: { key?: string; title?: string; isbn?: unknown[] }[] }
}
function plain(value: unknown) {
  if (typeof value !== 'string') return ''
  // 部分作者名为十进制 HTML 字符引用。只解码字符，不解析或渲染 HTML。
  const text = value.replace(/&#(\d{1,7});/g, (_, n) => {
    const code = Number(n)
    return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code)
  }).trim()
  return /[\x00-\x1f\x7f<>\ufffd\u202a-\u202e\u2066-\u2069]|:\/\//.test(text) || text.length > 180 ? '' : text
}
// 搜索可能只展开多个版次中的第一条。仅为唯一同名版次提供提示，不作为作品标识。
function editionIsbn(editions: Book['editions'], title: string) {
  if (editions?.docs?.length !== 1 || (editions.numFound !== undefined && editions.numFound !== 1) ||
    (editions.start !== undefined && editions.start !== 0) || editions.numFoundExact === false) return ''
  const [edition] = editions.docs
  if (typeof edition?.key !== 'string' || !editionKey.test(edition.key) || plain(edition.title) !== title || !Array.isArray(edition.isbn)) return ''
  const isbn = edition.isbn.find((v): v is string => typeof v === 'string' && /^97[89]\d{10}$/.test(v))
  if (!isbn || [...isbn].reduce((sum, n, i) => sum + Number(n) * (i % 2 ? 3 : 1), 0) % 10 !== 0) return ''
  if (edition.isbn.every(v => v === isbn)) return isbn
  // Open Library 常同时列出同一本的 ISBN-10；只允许与 978 版次对应的完整号码。
  if (!isbn.startsWith('978')) return ''
  const stem = isbn.slice(3,12)
  const check = [...stem].reduce((sum, n, i) => sum + Number(n) * (i + 1), 0) % 11
  const isbn10 = stem + (check === 10 ? 'X' : check)
  return edition.isbn.every(v => v === isbn || v === isbn10) ? isbn : ''
}
// subject 也会描述研究对象、改编关系等。只认完整的体裁标签，不凭题材词强行归类。
const comicForm = /^(?:(?:japanese )?manga|manhua|manhwa|webtoons?|webcomics?|comics(?: (?:&|and) (?:manga|graphic novels?))?|comic books?(?:, strips, etc)?|graphic (?:novels?|memoirs?)|(?:日本|中国|中國|韩国|韓國|网络|網路|網絡)?漫[画畫]|[图圖]像小[说說])$/i
const novelForm = /^(?:(?:light |web |historical |fantasy )?novels?|(?:轻|輕|网络|網絡|網路|长篇|長篇)?小[说說])$/i
const otherForm = /\b(?:criticism|study guides?|periodicals?|magazines?|screenplays?|adaptations?|how to draw|motion pictures?|television programs?|animation|anime)\b|研究|评论|評論|改[编編]|[杂雜][志誌]|[动動][画畫]|[电電]影|[电電][视視][剧劇]/i
const volume = /第\s*([\d零〇一二三四五六七八九十百两]+)\s*[卷巻册冊部]|(?:\bvol(?:ume)?\.?|\bbook|#)\s*(\d+)(?=$|[\s,:;()])|\s+(\d{1,3})$/i
function partOf(name: string) {
  const normalized = name.normalize('NFKC')
  const match = volume.exec(normalized)
  if (!match) return {base:mediaTitleKey(normalized), number:''}
  const number = (match[1] || match[2] || match[3]).replace(/^0+(?=\d)/,'')
  return {base:mediaTitleKey(normalized.slice(0,match.index)), number}
}
// 译名可用于核对作品，但不能把改编、修订本或另一分册的题名挂在原作上。
const adaptation = /[动動][画畫]版|[电電]影版|修[订訂]版|\b(?:adaptation|revised edition)\b/i
const comicEdition = /漫[画畫]版|[图圖]像小[说說]|\b(?:graphic novel|manga)\b/i
const novelEdition = /(?<![图圖]像)小[说說]版|\blight novel\b/i
export function parseLibrary(data: { docs?: Book[]; start?: number; numFound?: number; error?: unknown }, kind: MediaKind, q: string, titleOnly = false) {
  if (!data || data.error || !Array.isArray(data.docs) || data.start !== 0 || !Number.isSafeInteger(data.numFound) ||
    data.numFound! < data.docs.length || (!data.docs.length && data.numFound !== 0)) throw Error('书目结构异常')
  if (kind !== 'novel' && kind !== 'manga') return []
  const {title:nameQuery, year:requestedYear} = titleOnly ? {title:q,year:''} : splitMediaYear(q)
  const requested = mediaTitleKey(nameQuery)
  if (!requested) return []
  const fullQuery = mediaTitleKey(q)
  const opposite = kind === 'novel' ? comicEdition : novelEdition
  const hits: MediaHit[] = []
  for (const book of data.docs) {
    const id = typeof book?.key === 'string' && /^\/works\/(OL[1-9]\d{0,14}W)$/.exec(book.key)?.[1]
    const title = plain(book?.title)
    if (!id || !title) throw Error('书目标识异常')
    const year = Number.isInteger(book.first_publish_year) && /^[1-9]\d{3}$/.test(String(book.first_publish_year)) ? String(book.first_publish_year) : ''
    if (requestedYear && requestedYear !== year) continue
    const subjects = (book.subject ?? []).map(s => plain(s).normalize('NFKC').replace(/\s+/g,' ').replace(/\.$/,''))
    if (subjects.some(s => /pornograph|erotica|成人漫[画畫]|色情/i.test(s))) continue
    const comic = subjects.some(s => comicForm.test(s))
    const novel = subjects.some(s => novelForm.test(s))
    if ((comic && !novel && kind === 'novel') || (novel && !comic && kind === 'manga')) continue
    const work = partOf(title)
    const aliases = (book.editions?.docs ?? []).filter(e => typeof e?.key === 'string' && editionKey.test(e.key))
      .map(e => plain(e.title)).filter(t => t && t !== title && !adaptation.test(t) && !opposite.test(t) && partOf(t).number === work.number)
      .slice(0,10)
    const names = [title,...aliases]
    const keys = names.map(mediaTitleKey)
    const exact = keys.includes(requested) || keys.includes(fullQuery)
    // 系列词可以找到漫画分卷；反过来不能用第 10 卷满足第 1 卷，也不能拿小说分册充整本。
    if (!exact && !(kind === 'manga' && work.number && names.some(n => partOf(n).base === requested))) continue
    if (requestedYear && exact && !keys.includes(fullQuery)) aliases.push(q)
    const author = (book.author_name ?? []).map(plain).filter(Boolean).slice(0,4).join('、').slice(0,180)
    const conflict = subjects.some(s => otherForm.test(s)) || otherForm.test(title) ||
      opposite.test(title) || adaptation.test(title) || (kind === 'novel' && subjects.some(s => /^non[- ]?fiction$/i.test(s)))
    const reviewKind = novel === comic || conflict
    const missingForm = !novel && !comic && !conflict
    const isbn = exact && (!reviewKind || missingForm) ? editionIsbn(book.editions, title) : ''
    hits.push({ kind, source:'openlibrary', sourceType:'work', sourceId:id, title, author, aliases, year,
      ...(isbn && { summary:'版次 ISBN ' + isbn }),
      reviewKind, missingForm, platform:'Open Library 书目', level:'info', pageUrl:'https://openlibrary.org/works/' + id })
  }
  return rankMedia(hits, kind, q)
}

// 来源本身仍为待核对。只指回用户核对并收藏过的同一本，不生成新身份，也不把人工结果计作在线命中。
export function previouslyReviewed(hit: MediaHit, records: ShelfRecord[]) {
  if (hit.source !== 'openlibrary' || !hit.reviewKind || !hit.missingForm || !hit.author || !hit.title) return []
  const ref = mediaRef(hit)
  return records.filter(r => !removed(r) && r.kind === hit.kind && r.sourceRef === ref &&
    r.title === hit.title && r.author === hit.author && r.year === (hit.year || '') &&
    r.edition === (hit.edition || '') && r.links.some(l => l.level === 'info' && l.url === hit.pageUrl))
}

// 同页相邻重复搜索只复用短时的公开候选，不跨标签、用户或重启持久化。
let last = 0
let recent: { kind: MediaKind; q: string; titleOnly: boolean; until: number; response: MediaResponse } | undefined
export async function lookupLibrary(kind: MediaKind, q: string, signal: AbortSignal, titleOnly = false): Promise<MediaResponse> {
  if (!['novel','manga'].includes(kind) || !q.trim() || q.length > 100 || /[\x00-\x1f]|:\/\//.test(q)) return {state:'invalid',items:[]}
  if (signal.aborted) return {state:'timeout',items:[]}
  if (recent && recent.kind === kind && recent.q === q && recent.titleOnly === titleOnly && recent.until > Date.now()) return recent.response
  if (Date.now() - last < 1100) return {state:'blocked',items:[]}
  last = Date.now()
  const params = new URLSearchParams({ title:titleOnly ? q : splitMediaYear(q).title, fields, limit:'10', lang:'zh' })
  try {
    const res = await fetch('https://openlibrary.org/search.json?' + params, {
      credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal, headers:{ Accept:'application/json' },
    })
    if (res.status !== 200) {
      await res.body?.cancel()
      return {state:[401,403,429].includes(res.status)?'blocked':'http',items:[]}
    }
    const text = await res.text()
    if (signal.aborted) return {state:'timeout',items:[]}
    if (!text.trimStart().startsWith('{')) return {state:/captcha|验证码|just a moment/i.test(text)?'blocked':'invalid',items:[]}
    try {
      const items = parseLibrary(JSON.parse(text),kind,q,titleOnly)
      const response: MediaResponse = {state:items.length?'ok':'empty',items}
      recent = {kind,q,titleOnly,until:Date.now()+60000,response}
      return response
    } catch { return {state:'invalid',items:[]} }
  } catch { return {state:signal.aborted?'timeout':'network',items:[]} }
}
