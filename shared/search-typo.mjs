import { searchScope } from './search-scope.mjs'
import { oneTitleEdit } from './search-title.mjs'

const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh-CN', { granularity: 'word' }) : null
const qualifier = /剧场版|劇場版|电影版|電影版|动画版|動畫版|精编版|精編版|总集篇|總集篇|合集篇|番外篇|动态漫画|動態漫畫|配音版|国语版|國語版/

function subtitleParts(text) {
  const title = text.normalize('NFKC').trim()
  if (qualifier.test(title)) return null
  const parts = /^(\p{Script=Han}{4,12})(?:\s*[:\-–—]\s*|\s+)(\p{Script=Han}{4,12})$/u.exec(title)
  if (!parts) return null
  const { season, part } = searchScope(title)
  return season == null && part == null ? parts : null
}

export function subtitleTypoProbe(keyword) {
  return subtitleParts(keyword)?.[1] ?? null
}

export function subtitleTypoMatches(keyword, title) {
  const input = subtitleParts(keyword), candidate = subtitleParts(title)
  if (!input || !candidate || input[1] !== candidate[1]) return false
  const from = [...input[2]], to = [...candidate[2]]
  return from.length === to.length && from.filter((char, i) => char !== to[i]).length === 1
}

export function typoTitleParts(text) {
  if (typeof text !== 'string') return null
  const title = text.normalize('NFKC').trim()
  const match = /^(\p{Script=Han}{4,12})(?:\s*(\d{1,4}|!{2,}|\?{2,}|[\u222b\u222c]+))?$/u.exec(title)
  if (!match || (!match[2] && [...match[1]].length < 5) || qualifier.test(match[1])) return null
  const { season, part } = searchScope(match[1])
  return season == null && part == null ? { stem: match[1], suffix: (match[2] ?? '').replace(/\u222c/g, '\u222b\u222b') } : null
}

export function numberedTypoProbe(keyword) {
  const parts = typoTitleParts(keyword)
  if (!parts || !/^\d{1,2}$/.test(parts.suffix)) return null
  const chars = [...parts.stem]
  return chars.slice(-Math.ceil(chars.length / 2)).join('') + parts.suffix
}

export function typoProbe(keyword, fromStart = false) {
  const parts = typoTitleParts(keyword)
  if (!parts || /^\d/.test(parts.suffix)) return null
  const { stem, suffix } = parts
  const chars = [...stem]
  if (fromStart) return chars.slice(0, Math.ceil(chars.length / 2)).join('') + suffix
  const segments = words ? Array.from(words.segment(stem), ({ segment }) => segment) : []
  const head = segments[0], tail = segments.at(-1)
  // 两个完整词之间的单字可能是错字；保持两个锚点，不枚举整本字典。
  if (segments.length >= 3 && segments.length <= 4 && [...head].length >= 2 && [...tail].length >= 2 &&
      segments.slice(1, -1).every((segment) => [...segment].length === 1)) return `${head} ${tail}${suffix}`
  return chars.slice(-Math.ceil(chars.length / 2)).join('') + suffix
}

export function typoTitleMatches(keyword, title, requireSuffix = false) {
  const input = typoTitleParts(keyword), candidate = typoTitleParts(title)
  // 版本标记必须先严格相同，才允许片名主体有一处编辑差异。
  return !!(input && candidate && (!requireSuffix || input.suffix) && input.suffix === candidate.suffix &&
    oneTitleEdit(input.stem + input.suffix, candidate.stem + candidate.suffix))
}
