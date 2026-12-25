import type { MediaType, Region, SeasonRow } from '@/types'
import { progressBitsForSeason, workPercent, workProgress } from '@/lib/runstate'

/** 列表排序方式 */
export type SortKey = 'recent' | 'title' | 'progress'

export const SORT_LABEL: Record<SortKey, string> = {
  recent: '最近',
  title: '名称',
  progress: '进度',
}

export const SORT_ORDER: SortKey[] = ['recent', 'title', 'progress']

/** 类型筛选：'all' 表示不筛 */
export type TypeFilter = MediaType | 'all'

export const TYPE_ORDER: MediaType[] = ['tv', 'movie', 'ova', 'short', 'comic', 'other']

/**
 * 同一部作品的最新修改时间：记过进度、改过季资料、改过作品资料，三者取最大。
 * 用作品级的聚合值而不是季自己的时间，是为了让同一系列的几季整体挪动、不被打散。
 */
function latestByWork(rows: SeasonRow[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const r of rows) {
    const t = Math.max(
      r.season.lastWatchedAt ?? 0,
      r.season.updatedAt,
      r.work.updatedAt,
    )
    m.set(r.work.id, Math.max(m.get(r.work.id) ?? 0, t))
  }
  return m
}

/**
 * 进度排序的权重：**作品级**的整体百分比，不是单季的。
 *
 * 原来直接拿行上的 percent 比，会破坏「同作品的季必须相邻」：
 * 一部作品 s1 看了 90%、s2 只看了 10%，夹在中间的作品 50% 就会插进两者之间。
 * 比较器一旦不满足传递性，Array.sort 的结果就没保证了。
 * 改成先按作品算一个数，组内再按季号——和封面墙显示的那个百分比也终于是同一个。
 */
function percentByWork(rows: SeasonRow[]): Map<string, number> {
  const groups = new Map<string, SeasonRow[]>()
  for (const r of rows) {
    const arr = groups.get(r.work.id)
    if (arr) arr.push(r)
    else groups.set(r.work.id, [r])
  }
  const m = new Map<string, number>()
  for (const [id, rs] of groups) {
    const p = workPercent(
      workProgress(rs.map((r) => progressBitsForSeason(r.season, r.work.type))),
      rs[0].work.type
    )
    // 算不出进度的排最后，用 -1 表示，别溢到 0% 前面去
    m.set(id, p ?? -1)
  }
  return m
}

/**
 * 名称排序用的键：剥掉开头的标点、符号和数字，落到第一个「能按读音排」的字符。
 *
 * 《【我推的孩子】》《!!女王之刃》《×××HOLiC》这类以符号开头的番名，
 * 直接 localeCompare 会按符号的排序权重挤成一坨、还全压在列表最前；
 * 用户预期的是跳过符号，落到第一个汉字（按拼音）或英文字母上参与排序。
 *
 * 《3月的狮子》会按「月」排——数字不是可读音排序的字符，同样跳过。
 * 剥到底一个字母都没有（《86》这类纯数字、纯符号）就退回原标题，
 * 归进最前面的桶按原文排，不崩也不乱插。
 */
function sortableTitle(title: string): string {
  const stripped = title.replace(/^[^\p{L}]+/u, '')
  return stripped || title
}

/*
 * 拼音首字母锚字。
 *
 * zh-CN 的 collation 里汉字之间确实是拼音序，但**拉丁字母整体排在汉字之后**
 * （实测：HOLiC 会落到「进击」后面），「英文按字母、中文按拼音」的统一 A–Z 序
 * 靠 localeCompare 拼不出来。这里给每个拼音段放一个代表字，
 * 对首字做二分就能定位它属于哪个字母段——零依赖，只比首字符，代价极小。
 * 拼音里没有 I / U / V 开头的常用字，这三段天然为空。
 */
const PINYIN_ANCHORS: [string, string][] = [
  ['阿', 'A'], ['八', 'B'], ['擦', 'C'], ['搭', 'D'], ['额', 'E'], ['发', 'F'],
  ['噶', 'G'], ['哈', 'H'], ['几', 'J'], ['喀', 'K'], ['垃', 'L'], ['妈', 'M'],
  ['拿', 'N'], ['哦', 'O'], ['啪', 'P'], ['七', 'Q'], ['然', 'R'], ['撒', 'S'],
  ['塌', 'T'], ['挖', 'W'], ['西', 'X'], ['压', 'Y'], ['匝', 'Z'],
]
const compareTitle = new Intl.Collator('zh-CN').compare

function latinIndex(ch: string): number {
  const c = ch.charCodeAt(0)
  if (c >= 65 && c <= 90) return c - 65
  if (c >= 97 && c <= 122) return c - 97
  return -1
}

/** 首字符的字母位：拉丁直接取，汉字二分锚字定位段。返回 0..25，识别不出是 -1 */
function letterIndexOf(stripped: string): number {
  const ch = stripped[0]
  if (!ch) return -1
  const latin = latinIndex(ch)
  if (latin >= 0) return latin

  let lo = 0
  let hi = PINYIN_ANCHORS.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (compareTitle(ch, PINYIN_ANCHORS[mid][0]) >= 0) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  // 比「阿」还小的字几乎没有；真有就归进 A 段，别把它甩到列表最前面
  return ans >= 0 ? latinIndex(PINYIN_ANCHORS[ans][1]) : 0
}

/**
 * 排序。三条不变式，任何排序方式都得守：
 * 1. 置顶的永远在最前
 * 2. 同一部作品的季必须相邻，且按季号升序
 * 3. 组与组之间才轮到具体的排序方式
 *
 * 三种排序的语义：
 * - recent   最近修改：记进度、改季资料、改作品资料，任一发生就往前挪
 * - title    名称：中文按拼音、英文按字母，升序；开头的符号/数字跳过再比
 * - progress 进度：已看/总集数 的百分比降序，总集数未知的排最后
 */
export function sortRows(rows: SeasonRow[], key: SortKey): SeasonRow[] {
  const latest = key === 'title' ? null : latestByWork(rows)
  const percent = key === 'progress' ? percentByWork(rows) : null
  const titles = new Map<string, { title: string; initial: number }>()
  const titleKey = (title: string) => {
    const cached = titles.get(title)
    if (cached) return cached
    const stripped = sortableTitle(title)
    const entry = { title: stripped, initial: letterIndexOf(stripped) }
    titles.set(title, entry)
    return entry
  }

  return [...rows].sort((a, b) => {
    if (a.work.pinned !== b.work.pinned) return a.work.pinned ? -1 : 1
    if (a.work.id === b.work.id) return a.season.order - b.season.order

    let cmp = 0
    switch (key) {
      case 'title': {
        /*
         * 两层比较：
         * ① 首字母位（拉丁取字母、汉字二分拼音段）——让英文和中文真正融进同一个 A–Z；
         *    识别不出首字符的（纯数字/纯符号）在 -1 桶，排最前按原文排
         * ② 同段内 localeCompare(zh-CN) 保持拼音/字母细序；
         *    还平局（剥光了）就按原标题
         */
        const aTitle = titleKey(a.work.title)
        const bTitle = titleKey(b.work.title)
        cmp = aTitle.initial - bTitle.initial
        if (cmp) break
        cmp = compareTitle(aTitle.title, bTitle.title) || compareTitle(a.work.title, b.work.title)
        break
      }
      case 'progress': {
        // 进度未知的排最后，别让它跑到看了一半的前面
        const pa = percent?.get(a.work.id) ?? -1
        const pb = percent?.get(b.work.id) ?? -1
        cmp = pb - pa
        if (cmp) break
        cmp = (latest?.get(b.work.id) ?? 0) - (latest?.get(a.work.id) ?? 0)
        break
      }
      default:
        cmp = (latest?.get(b.work.id) ?? 0) - (latest?.get(a.work.id) ?? 0)
    }

    /*
     * 兜底：让比较器成为**全序**，任何情况下都不返回 0。
     *
     * 两个不同作品若排序键完全相等（批量导入同毫秒创建、进度都是 0% 等），
     * 上面会算出 0，只能靠 Array.sort 的稳定性保留输入顺序。
     * 平时 rows 按作品分组构造（A1 A2 B1）确不出事，但输入一旦被打乱成
     * A1 B1 A2，同一作品的季就被 B 隔开——违反「同作品的季必须相邻」。
     *
     * 用 work.id 收口后，比较结果只取决于作品自身，与输入顺序无关，
     * 相邻不变式在任何输入下都成立。同 id 的季在上面已按 order 排好，不会走到这里。
     */
    return cmp || a.work.id.localeCompare(b.work.id)
  })
}

/** 类型筛选：'all' 或某个具体类型 */
export function filterByType(rows: SeasonRow[], filter: TypeFilter): SeasonRow[] {
  return filter === 'all' ? rows : rows.filter((r) => (r.season.kind === 'extra' ? r.season.mediaType ?? r.work.type : r.work.type) === filter)
}

/** 'none' = 数据源没给产地的那批，单独列出来，别混进「其他」 */
export type RegionFilter = Region | 'none' | 'all'

export function filterByRegion(rows: SeasonRow[], filter: RegionFilter): SeasonRow[] {
  if (filter === 'all') return rows
  if (filter === 'none') return rows.filter((r) => !r.work.origin)
  return rows.filter((r) => r.work.origin === filter)
}

/**
 * 把「库里已有」的几行提到最前面。
 *
 * 只挪这一类，其余保持原序：搜索结果的相关度是主排序，
 * 「我记过这部」是唯一值得插队的理由。
 * sort 在现代引擎里是稳定的，所以同一档里相关度顺序不变。
 */
export function putLibraryFirst<T>(rows: T[], isLib: (row: T) => boolean): T[] {
  return [...rows].sort((a, b) => Number(isLib(b)) - Number(isLib(a)))
}
