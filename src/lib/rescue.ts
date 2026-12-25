import { db } from '@/db'
import { searchFallback } from '@/lib/query'
import { addSeriesToLibrary, groupBySeries, seriesKey } from '@/lib/series'
import type { BiliItem } from '@/types'

export interface RescueResult {
  ok: boolean
  message: string
  newWorkId?: string
}

/**
 * 换源重收：把一条「外站残缺条目」换成直连源（Bangumi 优先）的正片系列。
 *
 * 为什么「重新检索」救不了它：那条的标题本身就是《沧元图 动画版》，
 * 拿它去搜还是搜到同一个优酷条目。必须先按系列名剥掉「动画版 / 动态漫画」
 * 这类版本后缀，再去搜直连源，才找得到三季正片。
 *
 * 旧作品是「软删进回收站」，7 天内可恢复；进度按第一季尽量搬过去。
 */
export async function rescueWork(workId: string): Promise<RescueResult> {
  const work = await db.works.get(workId)
  if (!work || work.deletedAt) return { ok: false, message: '找不到这条作品' }

  const oldSeasons = await db.seasons.where('workId').equals(workId).toArray()
  const watched = oldSeasons.reduce((n, s) => Math.max(n, s.watchedEps), 0)

  const kw = seriesKey(work.title) || work.title

  // 直连源优先：Bangumi 的分集和季结构最全，B 站只在它没结果时兜底
  let items: BiliItem[] = []
  for (const endpoint of ['/api/bgm/search', '/api/bili/search']) {
    const out = await searchFallback(endpoint, kw)
    if (out.items.length) {
      items = out.items
      break
    }
  }
  if (!items.length) return { ok: false, message: `按「${kw}」没搜到直连条目（检查梯子？）` }

  const key = seriesKey(kw)
  const groups = groupBySeries(items)
  const hit =
    groups.find((g) => g.key === key) ??
    groups.find((g) => g.key.startsWith(key) || key.startsWith(g.key)) ??
    groups[0]
  if (!hit) return { ok: false, message: '没找到能对上的系列' }

  // 先把直连结果收进来；这一步失败就原样返回，旧数据一点都不动
  const res = await addSeriesToLibrary(hit.items)

  // 进度搬到第一季：装得下才搬，装不下宁可不搬也不猜
  const first = await db.seasons
    .where('workId')
    .equals(res.workId)
    .and((s) => s.order === 1)
    .first()
  let moved = false
  if (first && watched > 0 && first.totalEps != null && watched <= first.totalEps) {
    await db.seasons.update(first.id, {
      watchedEps: watched,
      lastWatchedAt: Date.now(),
      status: 'watching',
      updatedAt: Date.now(),
    })
    moved = true
  }

  // 旧的进回收站（可恢复），不写墓碑——它还要同步给别的设备看
  await db.works.update(workId, { deletedAt: Date.now(), updatedAt: Date.now() })

  return {
    ok: true,
    newWorkId: res.workId,
    message:
      `换成「${hit.key}」${res.count} 季` +
      (moved ? `，进度 ${watched} 集搬到第一季` : '') +
      '；旧条目在回收站里，7 天内可恢复',
  }
}
