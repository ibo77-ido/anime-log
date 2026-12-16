import { pinyin } from 'pinyin-pro'
import { typoTitleParts } from '../shared/search-typo.mjs'
import { toSimplified } from './search-script.mjs'

const words = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const read = char => pinyin(char, { toneType: 'num', nonZh: 'removed' })
let homophones

async function groupByPronunciation() {
  const groups = new Map()
  for (let code = 0x4e00; code <= 0x9fff; code++) {
    // 首次生成分批执行，其他请求仍可处理。
    if (code % 512 === 0) await new Promise(resolve => setImmediate(resolve))
    const char = String.fromCodePoint(code)
    if (toSimplified(char) !== char) continue
    const tone = read(char)
    if (!tone) continue
    const group = groups.get(tone)
    if (group) group.push(char)
    else groups.set(tone, [char])
  }
  return groups
}

export async function markedTitleCorrection(keyword) {
  const parts = typoTitleParts(keyword)
  if (!parts || !/^[!?∫]+$/u.test(parts.suffix) || parts.stem.length !== 4) return null
  const { stem, suffix } = parts
  const split = [...words.segment(stem)]
  const singles = split.filter((word, i) => word.segment.length === 1 &&
    (split[i - 1]?.segment.length === 1 || split[i + 1]?.segment.length === 1))
  if (!singles.length) return null

  const groups = await (homophones ??= groupByPronunciation())
  let corrected = null
  for (const { segment, index } of singles) {
    for (const char of groups.get(read(segment)) ?? []) {
      if (char === segment) continue
      const candidate = stem.slice(0, index) + char + stem.slice(index + 1)
      if (![...words.segment(candidate)].some(word => word.segment.length >= 2 &&
        word.index <= index && word.index + word.segment.length > index)) continue
      if (corrected != null && corrected !== candidate) return null
      corrected = candidate
    }
  }
  if (corrected == null) return null
  return {
    term: corrected + suffix,
    matches(title) {
      const candidate = typoTitleParts(title)
      return candidate?.stem === corrected && candidate.suffix === suffix
    },
  }
}
