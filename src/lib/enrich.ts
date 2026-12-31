import type { BiliItem, EpisodeMeta } from '@/types'
import { iqiyiPageUrl, tencentDetailPath, youkuDetailPath } from '@/lib/source'

async function fetchDetail(path: string, signal?: AbortSignal, timeoutMs = 18000) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const res = await fetch(path, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  const json: Partial<BiliItem> & { ok?: boolean } = await res.json()
  return { httpOk: res.ok, json }
}

type ReadDetail = (path: string) => ReturnType<typeof fetchDetail>
const previews = new Map<string, { request: ReturnType<typeof fetchDetail>; controller: AbortController; waiters: number }>()

// 仅共享同一详情地址的在途响应。每个调用方仍用自己的搜索条目合并资料。
function previewDetail(path: string, signal: AbortSignal, timeoutMs?: number): ReturnType<typeof fetchDetail> {
  let active = previews.get(path)
  if (!active) {
    const controller = new AbortController()
    const request = fetchDetail(path, controller.signal, timeoutMs).finally(() => {
      if (previews.get(path)?.controller === controller) previews.delete(path)
    })
    active = { controller, request, waiters: 0 }
    previews.set(path, active)
  }

  const entry = active
  entry.waiters++
  return new Promise((resolve, reject) => {
    const abort = () => {
      if (--entry.waiters === 0 && previews.get(path) === entry) {
        previews.delete(path)
        entry.controller.abort()
      }
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    entry.request.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** 同一条目的补全响应不能抹掉已有分集或标题。 */
export function keepKnownEpisodes(current: EpisodeMeta[] | null | undefined, incoming: EpisodeMeta[] | undefined): EpisodeMeta[] {
  if (!Array.isArray(incoming) || !incoming.length) return current ?? []
  const episodes = new Map(current?.map((ep) => [ep.no, ep]))
  for (const ep of incoming) {
    const previous = episodes.get(ep.no)
    episodes.set(ep.no, { ...previous, ...ep, title: ep.title?.trim() ? ep.title : previous?.title ?? ep.title })
  }
  return [...episodes.values()].sort((a, b) => a.no - b.no)
}

/**
 * Bangumi 的搜索结果只给总集数，分集和「已播到第几集」要单独查条目详情。
 * 添加或重新检索之前补一次；查不到就用原样，不阻塞。
 */
export function enrichBiliItem(it: BiliItem, signal?: AbortSignal): Promise<BiliItem> {
  return enrichBangumi(it, path => fetchDetail(path, signal))
}

function sameSubject(it: BiliItem, detail: Partial<BiliItem>) {
  if (detail.source !== 'bgm' || detail.seasonId !== it.seasonId) return false
  const title = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  if (detail.title !== undefined && title(it.title) !== title(detail.title)) return false
  if (detail.type && detail.type !== it.type) return false
  return !detail.yearSeason || !it.yearSeason || detail.yearSeason.slice(0, 4) === it.yearSeason.slice(0, 4)
}

async function enrichBangumi(it: BiliItem, read: ReadDetail, requireIdentity = false): Promise<BiliItem> {
  if (it.source !== 'bgm') return it
  if (!requireIdentity && it.cover && it.totalEps && it.airedEps != null && (it.episodes?.filter((ep) => ep.title?.trim()).length ?? 0) >= it.airedEps) return it

  try {
    const { httpOk, json } = await read('/api/bgm/subject?id=' + it.seasonId)
    if (!json?.ok || (json.seasonId != null && json.seasonId !== it.seasonId)) return it
    // 从发现页直接收藏时，不能把未声明来源或缺少编号的响应当作原条目已核实。
    if (requireIdentity && (!httpOk || !sameSubject(it, json))) return it
    return {
      ...it,
      detailsCheckedAt: Date.now(),
      sourceTypeLabel: json.sourceTypeLabel ?? it.sourceTypeLabel,
      type: json.type ?? it.type,
      cover: json.cover ?? it.cover,
      totalEps: json.totalEps === undefined ? it.totalEps : json.totalEps,
      indexShow: json.totalEps === undefined ? it.indexShow : json.totalEps ? `共 ${json.totalEps} 话` : '',
      // 服务端按分集日期算出来的「已播」：没有它，连载番永远显示不了「落后 N 集」
      airedEps: json.airedEps ?? it.airedEps ?? null,
      /*
       * 产地要「有新的才换」。
       * Bangumi 旧详情接口没有 tags，对纯汉字原名的国产番永远返回 null——
       * 直接赋值会把搜索时已经判出来的「国产」冲成空。
       */
      region: json.region ?? it.region ?? null,
      episodes: keepKnownEpisodes(it.episodes, json.episodes),
    }
  } catch {
    return it
  }
}

/**
 * 聚合条目的详情补全：优酷 / 腾讯 / 爱奇艺 各走自己的详情接口。
 *
 * 聚合搜索给的「更新至 N 集」经常滞后（《沧元图》写 60，优酷实际 105；
 * 《仙逆》写 141，腾讯实际 169）。所以收录/认领前按 pageUrl 找对源站，
 * 能拿到真实 total/aired/分集就覆盖，拿不到就保留聚合值，不自己推算。
 */
export function enrichExternalItem(it: BiliItem, signal?: AbortSignal, searchOnly = false): Promise<BiliItem> {
  return enrichExternal(it, path => fetchDetail(path, signal), searchOnly)
}

async function enrichExternal(it: BiliItem, read: ReadDetail, searchOnly = false): Promise<BiliItem> {
  if (it.source !== 'iqiyi' || it.externalVerified || (it.upcoming && searchOnly)) return it

  const tencent = tencentDetailPath(it.pageUrl)
  const summary = !!tencent && searchOnly
  const path = youkuDetailPath(it.pageUrl)
    ?? (summary ? `${tencent}&summary=1` : tencent)
    ?? (it.site === '爱奇艺' || iqiyiPageUrl(it.pageUrl)
      ? `/api/iqiyi/show?aid=${it.seasonId}&kw=${encodeURIComponent(it.title)}`
      : null)
  if (!path) return it

  // 优酷旧逻辑：聚合总数可能是滞后的 60，查不到详情时不能沿用
  const unverified = youkuDetailPath(it.pageUrl) ? { ...it, totalEps: null } : it

  try {
    const { json: j } = await read(path)
    if (!j?.ok || !Array.isArray(j.episodes)) return unverified

    const nativeIqiyi = path.startsWith('/api/iqiyi/show?')
    const total = nativeIqiyi && j.totalEps === undefined ? it.totalEps : j.totalEps ?? null
    const aired = j.airedEps ?? null
    if (it.upcoming && !aired && !j.episodes.length) return it
    const unit = youkuDetailPath(it.pageUrl) ? '话' : '集'
    return {
      ...it,
      ...(it.upcoming && { upcoming: undefined }),
      totalEps: total,
      airedEps: aired,
      ...(!summary && { externalVerified: true, detailsCheckedAt: Date.now() }),
      youkuVerified: !!youkuDetailPath(it.pageUrl),
      episodes: keepKnownEpisodes(it.episodes, j.episodes),
      indexShow: total && aired === total ? `全 ${total} ${unit}`
        : aired ? `更新至 ${aired} ${unit}${total && total > aired ? ` · 共 ${total} ${unit}` : ''}`
        : /^\d{4}-\d{2}-\d{2}期$/.test(it.indexShow) ? it.indexShow
        : total ? `共 ${total} ${unit}` : '',
    }
  } catch {
    return unverified
  }
}

/**
 * 收录 / 认领前的统一补全。
 *
 * 分两步：Bangumi 查分集（它搜索只给总数），聚合条目查源站详情
 * （优酷/腾讯/爱奇艺的真实集数与分集）。
 * 任何一步失败都退回原样，不让补全拖垮收录。
 */
export async function enrichItem(it: BiliItem, signal?: AbortSignal): Promise<BiliItem> {
  return it.source === 'iqiyi'
    ? enrichExternalItem(it, signal)
    : enrichBiliItem(it, signal)
}

export async function previewSearchItem(it: BiliItem, signal: AbortSignal, requireIdentity = false): Promise<BiliItem> {
  if (it.detailsCheckedAt || signal.aborted) return it
  if (it.source === 'iqiyi' || it.source === 'bgm') {
    const read: ReadDetail = path => previewDetail(path, signal)
    const result = it.source === 'iqiyi' ? await enrichExternal(it, read) : await enrichBangumi(it, read, requireIdentity)
    return signal.aborted ? it : result
  }

  try {
    const { httpOk, json } = await previewDetail(`/api/bili/season?id=${it.seasonId}`, signal, 15000)
    if (signal.aborted || !httpOk || !json?.ok || (json.seasonId != null && json.seasonId !== it.seasonId)) return it
    return {
      ...it,
      detailsCheckedAt: Date.now(),
      cover: json.cover ?? it.cover,
      totalEps: json.totalEps === undefined ? it.totalEps : json.totalEps,
      airedEps: json.airedEps ?? it.airedEps,
      region: json.region ?? it.region ?? null,
      episodes: keepKnownEpisodes(it.episodes, json.episodes),
    }
  } catch {
    return it
  }
}

/** 兼容旧调用名：优酷只走通用聚合补全里的优酷分支 */
export async function enrichYoukuItem(it: BiliItem, signal?: AbortSignal): Promise<BiliItem> {
  return enrichExternalItem(it, signal)
}
