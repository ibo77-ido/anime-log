import type { Destination } from './mediaLaunch'

// 晋江移动站的书名表单使用 GBK。仅在首次打开小说跳转面板时建反向表，
// 不把整个编码库放入 PWA；无法精确回转的字不替换成问号。
let gbk: Map<string, string> | undefined
function characterTable() {
  const bytes = new Uint8Array(126 * 190 * 2)
  let i = 0
  for (let hi = 0x81; hi <= 0xfe; hi++) {
    for (let lo = 0x40; lo <= 0xfe; lo++) {
      if (lo === 0x7f) continue
      bytes[i++] = hi
      bytes[i++] = lo
    }
  }
  const decoded = new TextDecoder('gbk').decode(bytes)
  if (decoded.length * 2 !== bytes.length) throw new Error('当前环境不支持 GBK')
  const table = new Map<string, string>()
  const hex = (n: number) => '%' + n.toString(16).toUpperCase()
  for (let j = 0; j < decoded.length; j++) {
    const ch = decoded[j]
    if (ch !== '\ufffd' && !table.has(ch)) table.set(ch, hex(bytes[2*j]) + hex(bytes[2*j+1]))
  }
  return table
}
export function jinjiangSearch(title: string) {
  const q = title.trim()
  if (!q || /[\x00-\x1f\x7f]|:\/\//.test(q)) return null
  let keyword = ''
  try {
    for (const ch of q) {
      if (ch.charCodeAt(0) < 128) keyword += encodeURIComponent(ch)
      else {
        const code = (gbk ??= characterTable()).get(ch)
        if (!code) return null
        keyword += code
      }
    }
  } catch { return null }
  return `https://m.jjwxc.net/search?version=1&kw=${keyword}&t=1`
}

// 仅识别用户主动提供的公开作品编号，不读取网页，不将原始输入作为书签或搜索词。
export function jinjiangBook(input: string) {
  const id = /^(?:https:\/\/(?:m\.jjwxc\.net\/book2\/|www\.jjwxc\.net\/onebook\.php\?novelid=))?([1-9]\d{0,14})$/.exec(input.trim())?.[1]
  if (!id) return null
  const link: Destination = { level: 'work', label: '晋江文学城 · 自填作品页', url: 'https://m.jjwxc.net/book2/' + id }
  return { sourceRef: 'jjwxc:book:' + id, links: [link] }
}
