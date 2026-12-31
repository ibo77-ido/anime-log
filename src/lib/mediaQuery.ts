import { mediaTitleKey, mediaVersionConflict, type MediaHit, type MediaKind } from '../../shared/media-discovery.mjs'

// 只在本机解释限定词，来源仍收到作品标题。单独的四位数字（如书名）不拆。
export function splitMediaYear(text: string) {
  const match = /^(.+?)(?:\s+((?:1\d|20)\d{2})|\s*[（(]((?:1\d|20)\d{2})[）)])$/u.exec(text.trim().replace(/[０-９]/g, c => c.normalize('NFKC')))
  const title = match?.[1]?.trim()
  if (!title || !mediaTitleKey(title)) return { title:text.trim(), year:'' }
  return { title, year:match![2] || match![3] }
}
// 发现、分类页及动画快捷入口共用同一条外发边界。路径也可能藏在书名号中。
export function queryIssue(query: string) {
  if (!query.trim()) return '请输入作品标题。'
  if (query.length > 100) return '搜索词请控制在 100 字以内。'
  // 仅用解码副本检查地址。合法题名的原始数字、标点与大小写不受影响。
  let value = query.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/gu, '')
  for (let i = 0; i < 2; i++) value = value.replace(/%[\da-f]{2}/giu, c => String.fromCharCode(parseInt(c.slice(1), 16)))
  const address = /[\x00-\x1f]|:\/\/|\\|\/\/|\b(?:www\.|mailto:|data:|file:|[a-z]:\/|localhost\b|(?:\d{1,3}\.){3}\d{1,3}\b)|(?:^|[\s《「【('"=:])(?:\.{1,2}|~)?\/|@[^\s@]+\.|(?:[\w-]+\.)+[a-z]{2,}[:/?#]/iu
  // 裸地址还可能混用大小写。保留长大写单词间的点号，以便按英文作品原名搜索。
  const domain = /(?:[\w-]+\.)+[a-z]{2,}\b/u
  const commonHost = /(?:[\p{L}\d-]+\.)+(?:[a-z]{2,3}|info|site|online|shop|cloud|tech|example|test|local|internal|website|email|link|home|dev|work|xyz|name|live|world|space)\b/iu
  const credential = /(?:^|[^a-z\d])(?:[\w.-]*?(?:token|key|secret|password|passwd|auth|credential|signature|session|cookie)(?:[_-]?id)?|code|pwd|sig)\s*(?:=|:)|\bbearer\s+\S+/iu
  return address.test(value) || domain.test(value) || commonHost.test(value) || credential.test(value) ? '只可搜索公开标题，请勿发送网址、路径或私人信息。' : ''
}

export function authorKeys(value?: string) {
  return value?.split(/[、;；,，]/u).map(mediaTitleKey).filter(Boolean) ?? []
}

// 先隔离整段书名，再识别书名号外的条件。多词前置署名的分界不可靠，需先改写或明确按字面搜索。
export function mediaQuery(kind: MediaKind, text: string) {
  const raw = text.trim()
  const reading = kind === 'novel' || kind === 'manga'
  let name = raw, author = '', ambiguous = false
  if (reading) {
    const prefix = /^作者(?:\s*[:：]\s*|\s+)([^\s《》:：]+)(?:\s*(《.+》.*)|\s+(.+))?$/u.exec(raw)
    const suffix = /^(.+?)(\s*作者\s*[:：]\s*|\s+作者\s+)([^《》]+)$/u.exec(raw)
    if (prefix) {
      author = prefix[1]
      name = prefix[2] || prefix[3] || ''
      ambiguous = !prefix[2] && (/\s/u.test(splitMediaYear(name).title) || /^(?:1\d|20)\d{2}$/u.test(name.normalize('NFKC')))
    } else if (suffix) {
      name = suffix[1].trim()
      author = suffix[3].trim()
      ambiguous = !/^\s/u.test(suffix[2]) && !name.endsWith('》')
    }
    if (/作者(?:\s*[:：]|\s+)/u.test(author) || (author && !mediaTitleKey(author))) ambiguous = true
  }
  const literal = /^《(.+)》(?:\s*((?:[1１][\d０-９]|[2２][0０])[\d０-９]{2}))?$/u.exec(name)
  // 书名号必须完整包住一部作品。「整句作为题名」允许嵌套，但两个并列书名不能吞掉中间的条件。
  if (/[《》]/u.test(name)) {
    let depth = 0
    if (!literal || !literal[1].trim()) ambiguous = true
    for (const c of literal?.[1] ?? '') {
      if (c === '《') depth++
      if (c === '》' && --depth < 0) ambiguous = true
    }
    if (depth !== 0) ambiguous = true
  } else if (reading && /作者(?:\s*[:：]|\s+)/u.test(name)) ambiguous = true
  const { title, year } = literal ? { title: literal[1].trim(), year: literal[2]?.normalize('NFKC') || '' } : splitMediaYear(name)
  const authorKey = mediaTitleKey(author)
  const matches = (hit: { year?: string; author?: string }) => (!year || year === hit.year) &&
    (!author || (!!authorKey && authorKeys(hit.author).includes(authorKey)))
  return { title, year, author, matches, ambiguous }
}

// 版次可能作为独立字段保存。既能查题名和作者，也能用「题名 + 版次」选中唯一一版。
export function matchesLocalShelf(criteria: ReturnType<typeof mediaQuery>, row: { title: string; year: string; author: string; edition: string }) {
  if (!criteria.matches(row)) return false
  const key = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
  const needle = key(criteria.title)
  if (!needle) return !!criteria.author
  const named = [row.title, row.author, row.edition].some(s => key(s).includes(needle)) || key(row.title + row.edition) === needle
  return named && !mediaVersionConflict(row, criteria.title)
}

// 仅展示少量不匹配的公开字段，绝不把排除项传入收藏或重试。
export function filterCandidate(criteria: ReturnType<typeof mediaQuery>, rejected?: Set<string>) {
  return (hit: MediaHit) => {
    const matches = criteria.matches(hit)
    if (!matches && (!rejected || rejected.size >= 3)) return false
    const reason = !matches ? [
      criteria.year && criteria.year !== hit.year && (hit.year ? '年份不同' : '缺少年份'),
      criteria.author && !authorKeys(hit.author).includes(mediaTitleKey(criteria.author)) && (hit.author ? '作者不同' : '缺少作者'),
    ].filter(Boolean).join('、') : criteria.title && mediaVersionConflict(hit, criteria.title)
    if (!reason) return matches
    if (rejected && rejected.size < 3) rejected.add([hit.title, hit.edition, hit.year, hit.author, reason].filter(Boolean).join(' · '))
    return false
  }
}

export function publicQueryIssue(kind: MediaKind | 'anime', text: string) {
  const problem = queryIssue(text)
  if (problem) return problem
  const criteria = mediaQuery('novel', text)
  if (criteria.ambiguous || (text.includes('《') !== text.includes('》'))) return '请用《》标明完整题名，作者可写在书名后。'
  if (criteria.author && kind !== 'novel' && kind !== 'manga') return '当前范围不支持作者限定，请只输入标题或年份。'
  if (!criteria.title) return '作者仅在本机查找，请补充题名再搜索公开资料。'
  return ''
}

// 作品库、书架和足迹使用各自的本地索引，不扩大可检索字段；仅在显式限定时拆解条件。
// 普通多词仍可跨字段匹配，例如“别名 版次 2024”，也不截断“夏天 1999”一类标题。
export function localMediaQuery(text: string) {
  const query = text.normalize('NFKC').toLowerCase().trim()
  const criteria = mediaQuery('novel', query)
  const qualified = !!criteria.author || query.startsWith('《') || (!!criteria.year && query.endsWith(')'))
  const terms = (qualified ? criteria.title : query).split(/\s+/).filter(Boolean)
  return (index: string, year?: string | null, author?: string) => terms.every(t => index.includes(t)) &&
    (!qualified || criteria.matches({ year: year?.normalize('NFKC').slice(0, 4), author }))
}
