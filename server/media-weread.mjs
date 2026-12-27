import { rankMedia } from '../shared/media-discovery.mjs'

// 只走官方个人授权的书城检索，不读取书架、历史、正文或账号资料。仅供本机服务调用。
const endpoint = 'https://i.weread.qq.com/api/agent/gateway'
const field = s => typeof s === 'string' && s.length <= 180 && !/[\x00-\x1f]|:\/\//.test(s) ? s.trim() : ''
const fail = state => ({ state, items: [] })
export function wereadBooks(data, kind, query, source = 'weread') {
  if (!Array.isArray(data?.results)) throw Error('无效书目')
  // 请求 scope=10 时返回的电子书组可以为 17。同一标签也可有多个分组。
  const books = data.results.flatMap(group => {
    if (!Array.isArray(group?.books)) throw Error('无效检索分组')
    return group.books
  })
  const items = []
  for (const entry of books) {
    const book = entry?.bookInfo
    const id = typeof book?.bookId === 'string' ? book.bookId : Number.isSafeInteger(book?.bookId) ? String(book.bookId) : ''
    const title = field(book?.title), author = field(book?.author)
    if (!/^[1-9]\d{0,25}$/.test(id) || !title) throw Error('无效作品')
    if (!author) continue
    const soldout = [true,1,'1'].includes(book.soldout)
    // 不根据简介、关键词或书名中的“漫画/小说”猜分类。缺少分类证据的书目需人工确认。
    const category = field(book.category)
    const novel = source === 'wereadNovel' || /^(?:网络|长篇|短篇|科幻|悬疑|言情|历史)?小说(?:$|[·/ >])/u.test(category)
    const comic = /^(?:漫画|动漫漫画)(?:$|[·/ >])/u.test(category)
    if (novel && kind !== 'novel' || comic && kind !== 'manga' || novel && comic) continue
    const typed = kind === 'novel' ? novel : comic
    // 只接受书目自己给出的规范书页，绝不由数字 ID 反推网址、拼接章节或保留参数。
    const pageUrl = !soldout && [book.readerLink, book.deepLink].find(s => typeof s === 'string' &&
      /^https:\/\/weread\.qq\.com\/(?:web\/(?:reader|bookDetail)\/|book-detail\?type=1&v=)[a-z0-9]{20,40}$/.test(s))
    const aliases = title.match(/^(.{1,100})[（(][^（）()]*[）)]$/u)?.slice(1) || []
    items.push({ kind, source, sourceType:'book', sourceId:id, title, aliases, author,
      platform:'微信读书', edition:field(book.publisher),
      summary:[soldout && '已下架',category, Number.isInteger(entry.newRating) && entry.newRating >= 0 && entry.newRating <= 100 && ('评分 ' + entry.newRating + '/100'),
        Number.isSafeInteger(entry.readingCount) && entry.readingCount >= 0 && (entry.readingCount + ' 人在读')].filter(Boolean).join(' · '), ...(!typed && { reviewKind:true }), ...(pageUrl && { pageUrl,level:'work' }) })
  }
  return rankMedia(items, kind, query)
}
export async function requestWeread(kind, query, signal, env, request = fetch, source = 'weread') {
  if (source !== 'weread' && !(source === 'wereadNovel' && kind === 'novel')) return fail('invalid')
  if (!['novel','manga'].includes(kind) || typeof query !== 'string' || !query.trim() || query.length > 100 || /[\x00-\x1f]|:\/\//.test(query)) return fail('invalid')
  if (env.ANIME_LOG_WEREAD !== '1' || !env.WEREAD_API_KEY?.trim()) return fail('unconfigured')
  try {
    const res = await request(endpoint, { method:'POST', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal,
      headers:{ Authorization:`Bearer ${env.WEREAD_API_KEY.trim()}`, 'Content-Type':'application/json' },
      body:JSON.stringify({ api_name:'/store/search', skill_version:'1.0.7', keyword:query, context:query, scope:source === 'wereadNovel' ? 16 : 10 }) })
    if (!res.ok) { await res.body?.cancel(); return fail([401,403,429].includes(res.status)?'blocked':'http') }
    let json
    try { json = await res.json() } catch { return fail(signal?.aborted ? 'timeout' : 'invalid') }
    if ([401,403,429].includes(json?.errcode)) return fail('blocked')
    if (!json || (json.errcode != null && json.errcode !== 0) || json.error) return fail('invalid')
    try {
      const items = wereadBooks(json.data ?? json,kind,query,source)
      return {state:items.length?'ok':'empty',items}
    } catch { return fail('invalid') }
  } catch (err) { return fail(signal?.aborted || err?.name === 'TimeoutError' ? 'timeout':'network') }
}
