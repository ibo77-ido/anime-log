/**
 * 标题归一化：检索放宽、系列归组、季名提取共用的那套规则，集中在这里。
 *
 * 以前同一套标点表在三个文件里各写一遍（DECOR / PUNCT_RE / KEEP），
 * 加一个符号要改三处，还容易漏。现在只留下面两个字符类。
 */

import { searchScope, withoutSearchScope } from '../../shared/search-scope.mjs'

/** 标点与符号（Unicode P* 与 S*）：删掉不会改变「这是哪部片」 */
const PUNCT = /[\p{P}\p{S}]/gu

/** 只留文字与数字。注意 \p{L} 包含假名长音符 ー、带音调的拉丁字母 */
const NON_SOLID = /[^\p{L}\p{N}]/gu

/** 全角 ASCII（！～）与全角空格转半角 */
export function toHalfWidth(s: string): string {
  return s
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
}

/** 去标点，保留空格（搜索接口对空格是友好的） */
export function stripPunct(s: string): string {
  return s.replace(PUNCT, '')
}

/** 只留字与数字，连空格都不要 */
export function solidChars(s: string): string {
  return s.replace(NON_SOLID, '')
}

/** 统一入口：全角转半角 + 收掉多余空格 */
export function normalizeTitle(s: string): string {
  return toHalfWidth(s).replace(/\s+/g, ' ').trim()
}

const RE_ZERO = 'Re:从零开始的异世界生活'
const RE_ZERO_PREFIX = /^Re\s*:\s*(?:[从從]零[开開]始的[异異]世界生活|ゼロから始める異世界生活)/i

/** 不带通用「番外/剧场版」字样的独立篇名，只在确认过的系列中识别。 */
export function reZeroEntry(title: string): { title: string; label: string; extra: boolean } | null {
  const raw = normalizeTitle(title)
  const prefix = raw.match(RE_ZERO_PREFIX)?.[0]
  if (!prefix) return null
  const label = raw.slice(prefix.length).replace(/^[\s:·・\-—]+/, '')
  const suffix = solidChars(label)
  const extra = /^(?:[冰氷][结結][之の][绊絆]|MemorySnow|新[编編][集輯]版)$/i.test(suffix)
  const scope = searchScope(label)
  if (suffix && !extra && (!(scope.season || scope.part) || solidChars(withoutSearchScope(label)))) return null
  return { title: RE_ZERO, label, extra }
}

/** 库内归组可以纳入分篇和版本；搜缺季时不能拿它们冒充完整的一季。 */
export function librarySeriesKey(title: string): string {
  const reZero = reZeroEntry(title)
  if (reZero) return solidChars(reZero.title)
  let text = normalizeTitle(title)
  const { season, part } = searchScope(text)
  if (season && part) text = withoutSearchScope(text)
  return seriesKey(text.replace(/\s*新[编編][集輯]版\s*$/, '')) || title
}

/**
 * 把同一个系列的不同季/篇归到同一个名字上。
 * 「鬼灭之刃 柱训练篇」「鬼灭之刃 剧场版 无限列车篇」「鬼灭之刃」→ 都是「鬼灭之刃」
 */
export function seriesKey(title: string): string {
  let s = normalizeTitle(title)
  // 只剥圆括号/方括号里的备注。「【我推的孩子】」这种书名号是标题本体，不能剥
  s = s.replace(/[（(][^）)]*[）)]/g, ' ')
  s = s.replace(/[[［][^\]］]*[\]］]/g, ' ')
  // 第 N 季 / 期 / 部 / 章，Season N，S2
  // 注意：替换成空格而不是空串，否则前后的词会粘在一起，害得后面的「XX篇」多删词
  s = s.replace(/\s*(第\s*[一二三四五六七八九十百\d]+\s*[季期部章]|Season\s*\d+|S\d+)\s*/gi, ' ')
  // 最终季
  s = s.replace(/\s*最终季\s*/g, ' ')
  // 剧场版 / 电影版
  s = s.replace(/\s*(剧场版|劇場版|电影版)\s*/g, ' ')
  // 配音/版本后缀不是新的一季，剥掉但保留归组。
  // 「动画版」「动态漫画」是外站聚合条目最常带的后缀（优酷《沧元图 动画版》），
  // 不剥的话它永远归不到正片那个系列里，体检也就合并不了。
  s = s.replace(
    /\s*(中配版|粤配版|台配版|国语版|日语版|普通话版|动画版|動畫版|动态漫画|動態漫畫|动态漫|TV版)\s*/gi,
    ' '
  )
  // 结尾的「XX篇」，如「柱训练篇」「刀匠村篇」
  s = s.replace(/[\s·・]*\p{Script=Han}{2,6}篇\s*$/u, '')
  // 剩下的标点与空白全删：「【我推的孩子】」→「我推的孩子」，才能和裸标题比
  return solidChars(s)
}
/** FNV-1a：用于颜色和变化检测，不用于凭证。 */
export function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
