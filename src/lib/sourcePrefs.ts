import { slotOf, type Source, type SourceSlot } from '@/lib/source'
export { slotOf, type SourceSlot } from '@/lib/source'

/**
 * 默认来源顺序。
 *
 * 为什么不是三个（bili/bgm/iqiyi）：爱奇艺、腾讯、优酷在数据模型里共用一个
 * `source: 'iqiyi'`，靠 pageUrl 才分得开。用户在「我在哪个平台看」这件事上
 * 是有区别的，所以排序按站点分，不按内部枚举分。
 *
 * 为什么 iqiyi 槽要兜底：聚合搜索返回的条目有时没有 pageUrl，推不出是优酷
 * 还是腾讯。这类条目只能落在「爱奇艺」这一格——不是判断错了，是资料不够。
 * 所以界面上它叫「爱奇艺 / 外站」，别让人以为所有外站都是爱奇艺。
 */
export const SLOT_LABEL: Record<SourceSlot, string> = {
  bili: 'B 站',
  iqiyi: '爱奇艺 / 外站',
  tencent: '腾讯视频',
  youku: '优酷',
  bgm: 'Bangumi',
}

/** 改这里的默认值之前先想清楚：外站的总集数经常是「更新至 N 集」，残缺 */
export const DEFAULT_ORDER: SourceSlot[] = ['bili', 'iqiyi', 'tencent', 'youku', 'bgm']

const STORAGE_KEY = 'anime-log:source-order'

/**
 * 读用户设的顺序。
 *
 * 老配置里缺了某一格（以后加新源就会出现）时补到末尾，而不是整份丢掉——
 * 否则用户改过一次顺序，将来加一个源就得重排一遍。
 */
export function getSourceOrder(): SourceSlot[] {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch {
    return [...DEFAULT_ORDER] // 隐私模式 / 无 storage
  }
  if (!raw) return [...DEFAULT_ORDER]
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return [...DEFAULT_ORDER]
    const kept: SourceSlot[] = []
    for (const x of parsed) {
      if (typeof x === 'string' && DEFAULT_ORDER.includes(x as SourceSlot) && !kept.includes(x as SourceSlot)) {
        kept.push(x as SourceSlot)
      }
    }
    for (const s of DEFAULT_ORDER) if (!kept.includes(s)) kept.push(s)
    return kept
  } catch {
    return [...DEFAULT_ORDER]
  }
}

export function setSourceOrder(order: SourceSlot[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(order))
  } catch {
    // 写不进去就算了，本次会话里内存里的顺序仍然是生效的
  }
}

/**
 * 按顺序挑一个默认条目。
 *
 * 同槽位（比如两条都是 B 站）时保留原顺序：调用方传进来的已经是按相关度
 * 排过序的列表，这里不该再自作主张。
 */
export function preferByOrder<T extends { source?: Source | null; pageUrl?: string | null }>(
  items: T[],
  order: SourceSlot[] = getSourceOrder()
): T {
  const rank = new Map(order.map((slot, i) => [slot, i]))
  let best = items[0]
  let bestRank = rank.get(slotOf(best)) ?? order.length
  for (let i = 1; i < items.length; i += 1) {
    const r = rank.get(slotOf(items[i])) ?? order.length
    if (r < bestRank) {
      best = items[i]
      bestRank = r
    }
  }
  return best
}

/** 把顺序里相邻的两格对调；越界时原样返回 */
export function moveSlot(order: SourceSlot[], from: number, delta: number): SourceSlot[] {
  const to = from + delta
  if (from < 0 || from >= order.length || to < 0 || to >= order.length) return order
  const next = [...order]
  const [picked] = next.splice(from, 1)
  next.splice(to, 0, picked)
  return next
}
