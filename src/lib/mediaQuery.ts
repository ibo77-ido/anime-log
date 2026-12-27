import { mediaTitleKey, type MediaKind } from '../../shared/media-discovery.mjs'

// 只在本机解释限定词，来源仍收到作品标题。单独的四位数字（如书名）不拆。
export function splitMediaYear(text: string) {
  const match = /^(.+?)(?:\s+((?:1\d|20)\d{2})|\s*[（(]((?:1\d|20)\d{2})[）)])$/u.exec(text.trim().replace(/[０-９]/g, c => c.normalize('NFKC')))
  const title = match?.[1]?.trim()
  if (!title || !mediaTitleKey(title)) return { title:text.trim(), year:'' }
  return { title, year:match![2] || match![3] }
}
export function mediaQuery(kind: MediaKind, text: string) {
  const reading = kind === 'novel' || kind === 'manga'
  // 《》显式标出题名，避免把片名中的年份或“作者：”字样当成限定条件。
  const literal = /^《(.+)》(?:\s+((?:1\d|20)\d{2}))?(?:\s+作者[:：]\s*(.+))?$/u.exec(text.trim())
  const quoted = literal && mediaTitleKey(literal[1]) && (reading || !literal[3]) ? literal : null
  const authorMatch = !quoted && reading && /^(.+?)\s+作者[:：]\s*(.+)$/u.exec(text.trim())
  const author = quoted ? (quoted[3] || '').trim() : authorMatch ? authorMatch[2].trim() : ''
  const { title, year } = quoted ? {title:quoted[1].trim(), year:quoted[2] || ''} : splitMediaYear(authorMatch ? authorMatch[1] : text)
  const matches = (hit: { year?: string; author?: string }) => (!year || year === hit.year) &&
    (!author || !!hit.author?.split(/[、;；]/u).some(a => !!mediaTitleKey(a) && mediaTitleKey(a) === mediaTitleKey(author)))
  return { title, year, author, matches }
}
