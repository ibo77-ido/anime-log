import type { BiliItem } from '@/types'
import { parseSearchEdition, searchItemScope } from '@/lib/searchScope'
import { catalogAliasMatches, knownBilingualTitle, literalTitle, titleMatchGrade } from '../../shared/search-title.mjs'

function originalTitleMatches(input: string, item: BiliItem) {
  return !!item.originalTitle && titleMatchGrade(input, { title: item.originalTitle }) >= 2
}

export function alternateTitleGrade(input: string, item: BiliItem) {
  if (originalTitleMatches(input, item) || catalogAliasMatches(input, item)) return 2
  return knownBilingualTitle(input, item) ? 1 : 0
}

const threeHan = /^\p{Script=Han}{3}$/u

export function shortTypoAnchor(title: string, omit: 1 | 2) {
  const text = title.normalize('NFKC').trim()
  return threeHan.test(text) ? [...text].filter((_, i) => i !== omit).join('') : null
}

// 三字候选需在回退中通过同音核验才可用作排序证据。
export function shortTypoEvidence(input: string, item: BiliItem) {
  return !!item.fromTypoProbe && !!item.shortTypoQuery && item.shortTypoQuery === literalTitle(input)
}

// 两端各至少保留两个字，只允许省略一段有限的中间文字；不折叠片名中的数字或续作符号。
export function shortTitleEvidence(input: string, item: BiliItem) {
  const query = literalTitle(input)
  if (!/^\p{Script=Han}{4,8}$/u.test(query)) return 0
  const version = parseSearchEdition(item.title)
  const title = literalTitle(version?.audio && !version.year ? version.title : item.title)
  if (!/^\p{Script=Han}+$/u.test(title) || title.length <= query.length || title.length - query.length > 4) return 0
  const scope = searchItemScope(item)
  if (scope.season != null || scope.part != null) return 0
  for (let i = 2; i <= query.length - 2; i++) {
    if (title.startsWith(query.slice(0, i)) && title.endsWith(query.slice(i))) return version?.audio ? 1 : 2
  }
  return 0
}
