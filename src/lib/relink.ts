import { activeSourceSeasons, db } from '@/db'
import { setTotalEps } from '@/lib/progress'
import { airedOfItem, mergeWorksInto, seasonLabelOf } from '@/lib/series'
import { keepKnownEpisodes } from '@/lib/enrich'
import { libraryItem, sourceMetadata } from '@/lib/libraryIdentity'
import { matchSearchItems, compareEpisodeRange } from '@/lib/crossSource'
import { primarySourceKey, sameSourceItem, sourceItemKey } from '@/lib/source'
import { nextSourceLinkAt } from '@/lib/sourceLink'
import { normalizeTitle, solidChars } from '@/lib/text'
import type { BiliItem, Work } from '@/types'

/**
 * 用检索到的条目刷新某一季的资料。
 * - 只更新传入的那一季，不会误伤别的季
 * - 如果更新的是主季（order 最小），顺便更正作品标题和封面
 * - 非主季的话，季名也按新标题重算（「第二季」→「柱训练篇」）
 * - 总集数交给 setTotalEps 处理，它会顺带钳制进度、同步状态
 * - 不动观看进度本身
 */
export async function relinkWork(
  workId: string,
  seasonId: string,
  item: BiliItem
): Promise<void> {
  await db.transaction('rw', db.works, db.seasons, async () => {
    const work = await db.works.get(workId)
    if (!work || work.deletedAt) throw new Error('作品不存在或已删除，请刷新后重试。')

    const target = await db.seasons.get(seasonId)
    if (!target || target.workId !== workId) throw new Error('指定的季度不存在或已变化，请刷新后重试。')

    const seasons = await db.seasons.where('workId').equals(workId).toArray()
    const sorted = [...seasons].sort((a, b) => a.order - b.order)
    const oldItem = libraryItem(work, target)
    const currentKey = primarySourceKey(target)
    const pageUrl = item.pageUrl ?? (sameSourceItem(target, item) ? target.pageUrl : null)
    const key = sourceItemKey({ ...item, pageUrl })
    const same = currentKey === key
    const owner = (await activeSourceSeasons()).get(key)
    if (owner && owner.id !== target.id) {
      throw new Error(`候选来源已绑定到其他季度（第 ${owner.order} 季），不能重复绑定。`)
    }

    const oldRange = compareEpisodeRange(oldItem, item)
    const newRange = compareEpisodeRange(item, oldItem)
    if (oldRange && oldRange !== 'unverified') {
      throw new Error(`候选条目是当前季度合集中的分篇（第 ${oldRange.start}–${oldRange.end} 集），为保护观看进度和续看点，未重新绑定。`)
    }
    if (newRange && newRange !== 'unverified') {
      throw new Error(`候选条目是覆盖当前季度的跨季合集（当前季度对应第 ${newRange.start}–${newRange.end} 集），为保护观看进度和续看点，未重新绑定。`)
    }

    const linked = target.sourceLinks?.find((link) => link.key === key)
    if (linked && (linked.start != null || linked.end != null)) {
      throw new Error('候选来源只对应当前季度的一段内容，不能作为整季重新绑定。')
    }
    const verifiedSame = !same && matchSearchItems([oldItem, item]).has(item)
    const sameContent = same || !!linked || verifiedSame
    const sameTitle = solidChars(normalizeTitle(oldItem.title)).toLowerCase() === solidChars(normalizeTitle(item.title)).toLowerCase()
    const differentSize = sameTitle && target.totalEps != null && item.totalEps != null && item.totalEps !== target.totalEps
    if (!sameContent && (target.watchedEps > 0 || target.resume || target.status === 'done') &&
        (differentSize || oldRange === 'unverified' || newRange === 'unverified')) {
      throw new Error('候选集数范围不同或分集资料不足，尚未核实是否为跨季合集；为保护观看进度、看完状态和续看点，未重新绑定。')
    }
    if (target.sourceLinks?.length && !sameContent) {
      throw new Error('当前季度已有备用来源，但候选内容尚未核实一致；为保护已确认的来源关系，请先核对。')
    }

    const now = Date.now()
    const previousSwitchAt = target.sourceSwitch?.key === currentKey ? target.sourceSwitch.at : 0
    const linkAt = same ? undefined
      : nextSourceLinkAt(target, Math.max(now, previousSwitchAt + 1), key, ...(currentKey ? [currentKey] : []))
    let sourceLinks = target.sourceLinks
    let sourceLinkAt = target.sourceLinkAt
    if (linkAt !== undefined) {
      if (!sameContent) sourceLinkAt = undefined
      else {
        sourceLinks = (sourceLinks ?? []).filter((link) => link.key !== key)
        sourceLinkAt = { ...sourceLinkAt, [key]: linkAt }
        if (currentKey && !sourceLinks.some((link) => link.key === currentKey)) {
          sourceLinks.push({ key: currentKey, title: oldItem.title })
          sourceLinkAt[currentKey] = linkAt
        }
      }
    }

    const adoptTotal = target.totalEpsManual !== true && item.totalEps != null && item.totalEps >= target.watchedEps
    const isPrimary = target.id === sorted[0]?.id

    const workPatch: Partial<Work> = { updatedAt: now }
    if (isPrimary) {
      workPatch.title = item.title
      workPatch.coverUrl = item.cover
      // 外站的 qipuId 不是 B 站 id，别写进 biliSeasonId
      workPatch.biliSeasonId = item.source === 'iqiyi' ? null : item.seasonId
      workPatch.type = item.type
      workPatch.yearSeason = item.yearSeason
      if (work.title !== item.title && !work.aliases.includes(work.title)) {
        workPatch.aliases = [...work.aliases, work.title]
      }
    }
    await db.works.update(workId, workPatch)

    /*
     * 季资料和总集数一起写：setTotalEps 会拿新总集数钳进度、同步状态，
     * 而 airedEps 就在同一笔里落地。分成两次写的话，钳制看的是旧 aired，
     * 中间失败还会留下半新半旧的季。
     *
     * 搜索结果的 totalEps/airedEps 经常是 null（连载番、无 index_show 的条目），
     * 直接传进去会把已知的总集数抹掉——setTotalEps 拿到 null 会判定「没有终点」，
     * 顺手把「看完」退回「在追」并清掉 finishedAt。所以只在拿到真实值时覆盖。
     */
    await setTotalEps(target.id, adoptTotal ? item.totalEps : target.totalEps, {
      ...sourceMetadata(item),
      ...(sourceLinks ? { sourceLinks } : {}),
      ...(!same ? { sourceLinkAt } : {}),
      airedEps: airedOfItem(item) ?? (same ? target.airedEps : null),
      biliSeasonId: item.source === 'iqiyi' ? null : item.seasonId,
      sourceId: item.seasonId,
      coverUrl: item.cover,
      source: item.source ?? 'bili',
      pageUrl,
      sourceTypeLabel: item.sourceTypeLabel ?? (same ? target.sourceTypeLabel : null),
      syncedAt: item.detailsCheckedAt ?? (same ? target.syncedAt : null),
      totalEpsManual: adoptTotal ? false : target.totalEpsManual,
      sourceTotalEps: item.totalEps ?? (same ? target.sourceTotalEps : null),
      episodes: keepKnownEpisodes(same ? target.episodes : null, item.episodes),
      // 季名一律按新标题重算，否则会出现「作品叫第二季、季名还写第 1 季」的错乱
      label: seasonLabelOf(item.title),
    })
    // setTotalEps 使用自己的时钟；换主来源至少要比旧版本新，不改进度轴。
    if (linkAt !== undefined) {
      await db.seasons.update(target.id, saved => {
        saved.updatedAt = Math.max(saved.updatedAt, linkAt)
        saved.sourceSwitch = { key, at: linkAt, ...(sameContent && currentKey ? { from: currentKey } : {}) }
        saved.progressAt ??= target.updatedAt
      })
    }
  })
}

/**
 * 手动合并兜底：把指定的几个作品并到一个主作品下。
 * 和自动的 mergeSameSeries 不同——这里由人来决定谁和谁合，不靠标题猜。
 *
 * 但「怎么并」必须是同一套：同一个外部条目已经在主作品里的，只并进度、
 * 不再搬一个副本进来。原来这里也是无条件搬 + order += 1，
 * 手动合并几次就能把一部三季番并成十季。
 */
export async function mergeWorks(primaryId: string, otherIds: string[]): Promise<number> {
  return mergeWorksInto(primaryId, otherIds)
}
