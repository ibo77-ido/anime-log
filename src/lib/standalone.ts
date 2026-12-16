import type { BiliItem } from '@/types'
import { reZeroEntry } from '@/lib/text'

/**
 * 标题里带这些字样，基本就是独立作品，不是正片的一季。
 *
 * 只是兜底：B 站条目没有 tags，只能看标题；Bangumi 条目一律以后端给的
 * standalone 为准（那是按真实 tags 判的，比标题可靠）。
 */
export const STANDALONE_TITLE =
  /番外|外传|外傳|剧场版|劇場版|OVA|OAD|特别篇|特別篇|特典|前传|前傳|总集篇|總集篇|院线电影|劇場|映画|新[编編][集輯]版/i

/**
 * 这条搜索结果是不是独立作品（番外 / 剧场版 / OVA）。
 *
 * 为什么必须判：Bangumi 搜「沧元图」会一起返回《元初山番外篇》《东宁府番外篇》，
 * 它们和正片同名同系列，补季时不挡就会变成「第 4 季」「第 5 季」——
 * 用户库里那些凭空长出来的季就是这么来的。
 *
 * 宁可少收一季，也别把番外塞进正片：番外可以单独收录成一部，塞错了很难看出来。
 */
export function isStandaloneItem(it: Pick<BiliItem, 'title' | 'standalone' | 'sourceTypeLabel'> & { type?: BiliItem['type'] }): boolean {
  if (it.standalone || it.type === 'ova' || it.type === 'movie' || /^(OVA|OAD|SP)$/i.test(it.sourceTypeLabel ?? '')) return true
  return /(?:^|\s)SP\d*$/i.test(it.title) || STANDALONE_TITLE.test(it.title) || !!reZeroEntry(it.title)?.extra
}
