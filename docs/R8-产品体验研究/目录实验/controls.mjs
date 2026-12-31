import { mediaQuery } from '../../../src/lib/mediaQuery.ts'
import { mediaTitleKey as key, rankMedia } from '../../../shared/media-discovery.mjs'

// B 仅空结果时试显式“作者”。单独作者没有题名，不伪造别名，单独列作品。
function authorForm(raw) {
  const front = /^作者(?:\s*[:：]\s*|\s+)(\S+)(?:\s+(.+))?$/u.exec(raw)
  if (front) return { author: front[1], title: front[2] ?? '' }
  const end = /^(.+?)\s*作者(?:\s*[:：]\s*|\s+)(.+)$/u.exec(raw)
  if (end && !/^《.+》$/u.test(raw)) return { title: end[1].trim(), author: end[2].trim() }
}
const ids = rows => rows.slice(0, 10).map(r => r.sourceId)
const flatten = s => key(s).replace(/[.\/()]/gu, '')
const hasAuthor = (r, name) => !!key(name) && r.author.split(/[、,，;；]/u).some(x => key(x) === key(name))

// D 是放宽边界的压力对照，不是推荐规则。只在 C 为空时增加候选。
async function loose(query, kind, rows, local) {
  const q = mediaQuery(kind, query)
  if (!q.author && !q.year && !query.includes('作者') && !query.includes('《')) {
    const byAuthor = rows.filter(r => hasAuthor(r, query))
    if (byAuthor.length) return ids(byAuthor)
    const parts = query.split(/\s+/u)
    if (parts.length === 2) {
      for (const [title, name] of [parts, [...parts].reverse()]) {
        if (!rows.some(r => hasAuthor(r, name))) continue
        const results = await local(kind, title + ' 作者:' + name)
        if (results.length) return results
      }
    }
  }
  if (q.author) {
    const title = key(q.title)
    return ids(rows.filter(r => !!title && (!q.year || r.year === q.year) && hasAuthor(r, q.author) && key(r.title) === title))
  }
  // 限定非卷号词，忽略点、斜杠与括号，精确比整名，不用通配末尾。
  const flat = flatten(q.title)
  if (flat.length < 2 || /[0-9第卷巻册冊]/u.test(flat)) return []
  return ids(rows.filter(r => q.matches(r) && [r.title, r.originalTitle, ...r.aliases].some(n => flatten(n) === flat)))
}

export async function compare({ kind, query }, catalog, local) {
  const rows = catalog.filter(r => r.kind === kind)
  const a = await local(kind, query)
  let b = a
  let effective = query
  const form = authorForm(query)
  if (!a.length && form?.author && key(form.author)) {
    if (form.title) {
      effective = form.title + ' 作者:' + form.author
      if (effective !== query) b = await local(kind, effective)
    } else {
      const predicate = mediaQuery(kind, '占位 作者:' + form.author).matches
      b = ids(rows.filter(predicate))
    }
  }
  // C 仅替换候选产生过程。保留正式作者/年份过滤与原样排名，不实现产品索引。
  const q = mediaQuery(kind, effective)
  const term = key(q.title)
  const scan = !b.length && !(!form?.title && form?.author) && /^[\p{L}]{3,}$/u.test(term)
  const c = scan ? ids(rankMedia(rows.filter(q.matches), kind, q.title)) : b
  const d = c.length ? c : await loose(effective, kind, rows, local)
  return { effective, title: q.title, year: q.year, author: q.author, scan, A: a, B: b, C: c, D: d }
}
