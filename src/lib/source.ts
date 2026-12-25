import type { Season } from '@/types'
export type Source = 'bili' | 'bgm' | 'iqiyi'
export type SourceSlot = Source | 'tencent' | 'youku'

/**
 * Bangumi 网页镜像。
 *
 * 注意：`bgmapi.anibt.net` / `api.bgmapi.com` 是 API 镜像，`/subject/{id}`
 * 返回的是 JSON，不是网页。网页入口必须用真正的网页镜像。
 * 默认用当前可访问的 bgm.lat，可用 VITE_BANGUMI_WEB_BASE 覆盖。
 */
const DEFAULT_BANGUMI_WEB_BASE = 'https://bgm.lat'

export function bangumiWebBase(): string {
  const configured = (import.meta.env.VITE_BANGUMI_WEB_BASE || '').trim()
  return (configured || DEFAULT_BANGUMI_WEB_BASE).replace(/\/+$/, '')
}

export function bangumiHomeUrl(): string {
  return `${bangumiWebBase()}/`
}

/** Bangumi 条目页；没有 subject id 时不给假链接 */
export function bangumiSubjectUrl(id: number | null | undefined): string | null {
  if (id == null || !Number.isFinite(id) || id <= 0) return null
  return `${bangumiWebBase()}/subject/${Math.trunc(id)}`
}

/** 老数据没有 source 字段时按 B 站处理 */
export function sourceOf(x: { source?: Source | null }): Source {
  return x.source ?? 'bili'
}

export function sourceItemKey(item: { source?: Source | null; seasonId: number; pageUrl?: string | null }): string {
  const cid = sourceOf(item) === 'iqiyi' ? tencentCidOf(item.pageUrl) : null
  return cid ? `tencent:${cid}` : `${sourceOf(item)}:${item.seasonId}`
}

/**
 * 一个季在自己数据源里的条目 id。
 * 新数据读 sourceId；老数据没有时回退 biliSeasonId。
 */
export function sourceIdOf(s: { sourceId?: number | null; biliSeasonId?: number | null }): number | null {
  return s.sourceId ?? s.biliSeasonId ?? null
}

export function primarySourceKey(s: Pick<Season, 'sourceId' | 'biliSeasonId' | 'source' | 'pageUrl'>): string | null {
  const id = sourceIdOf(s)
  return id != null && id > 0 ? sourceItemKey({ source: s.source, seasonId: id, pageUrl: s.pageUrl }) : null
}

/** 统一的「是不是同一个外部条目」判断：来源和 id 都要对上 */
export function sameSourceItem(
  a: { source?: Source | null; sourceId?: number | null; biliSeasonId?: number | null; pageUrl?: string | null },
  b: { source?: Source | null; seasonId: number; pageUrl?: string | null }
): boolean {
  const id = sourceIdOf(a)
  if (id == null || sourceOf(a) !== sourceOf(b)) return false
  if (sourceOf(a) === 'iqiyi') {
    const left = tencentCidOf(a.pageUrl), right = tencentCidOf(b.pageUrl)
    if (left && right) return left === right
  }
  return id === b.seasonId
}

/**
 * 「按数据源找详情」的路径。
 * 优酷 / 腾讯 / 爱奇艺 都走各自的详情接口；其他聚合条目没有分集接口。
 *
 * id 一律走 sourceIdOf：新数据存在 sourceId，只有老数据才回退 biliSeasonId。
 * 这里原来直接读 biliSeasonId，等于把「哪个字段才是 id」又写了一遍——
 * 哪天导入只写 sourceId，详情就静默不刷新了。
 */
export function detailPath(s: {
  source?: Source | null
  sourceId?: number | null
  biliSeasonId?: number | null
  pageUrl?: string | null
}): string | null {
  const id = sourceIdOf(s)
  if (id == null) return null
  const src = sourceOf(s)
  if (src === 'iqiyi') {
    // 聚合里的 pageUrl 决定它其实是优酷、腾讯还是爱奇艺
    const external = youkuDetailPath(s.pageUrl) ?? tencentDetailPath(s.pageUrl)
    if (external) return external
    if (iqiyiPageUrl(s.pageUrl)) return `/api/iqiyi/show?aid=${id}`
    // 没有 pageUrl 的老记录交给 refreshLinkedSeason 去聚合搜索里补链接
    return null
  }
  if (src === 'bgm') return `/api/bgm/subject?id=${id}`
  return `/api/bili/season?id=${id}`
}

export function youkuDetailPath(pageUrl?: string | null): string | null {
  if (!pageUrl || !/^https:\/\/[vm]\.youku\.com\/(?:v_show|video)\/id_/i.test(pageUrl)) return null
  return `/api/youku/show?u=${encodeURIComponent(pageUrl)}`
}

/**
 * 腾讯专辑 cid。
 *
 * 聚合返回的腾讯链接可能被包了一层爱奇艺跳转：
 * https://www.iqiyi.com/common/redirect.html?url=https%3A%2F%2Fv.qq.com%2Fx%2Fcover%2F<cid>%2F...
 * 这里只认跳转参数里的 v.qq.com 地址，不把任意 URL 当详情入口。
 */
export function tencentCidOf(pageUrl?: string | null): string | null {
  let raw = pageUrl
  for (let depth = 0; depth < 3 && raw; depth += 1) {
    let u: URL
    try {
      u = new URL(raw)
    } catch {
      return null
    }
    if (/(^|\.)iqiyi\.com$/i.test(u.hostname)) {
      const inner = u.searchParams.get('url')
      if (!inner) return null
      raw = inner
      continue
    }
    if (!/^(?:v|m)\.qq\.com$|^m\.v\.qq\.com$/i.test(u.hostname)) return null
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return u.pathname.match(/^\/x\/cover\/([A-Za-z0-9]{5,40})(?:\.html)?(?:\/|$)/)?.[1] ?? null
  }
  return null
}

export function tencentDetailPath(pageUrl?: string | null): string | null {
  const cid = tencentCidOf(pageUrl)
  return cid ? `/api/tencent/show?cid=${cid}` : null
}

/** 爱奇艺自己的详情页（不是聚合跳转，也不是优酷/腾讯） */
export function iqiyiPageUrl(pageUrl?: string | null): boolean {
  if (!pageUrl) return false
  try {
    const u = new URL(pageUrl)
    if (!/(^|\.)iqiyi\.com$/i.test(u.hostname)) return false
    // common/redirect.html 是去腾讯/优酷的中转，不算爱奇艺详情
    if (/\/common\/redirect/.test(u.pathname)) return false
    return /^\/(?:v_|a_)/i.test(u.pathname)
  } catch {
    return false
  }
}

/** 这个 pageUrl 是不是某个外站的详情页（用于搜索分组时排除外站条目） */
export function externalPage(pageUrl?: string | null): boolean {
  return !!(youkuDetailPath(pageUrl) || tencentCidOf(pageUrl) || iqiyiPageUrl(pageUrl))
}

/** 腾讯和优酷沿用聚合来源字段，按平台链接区分。 */
export function slotOf(item: { source?: Source | null; pageUrl?: string | null }): SourceSlot {
  const src = sourceOf(item)
  if (src !== 'iqiyi') return src
  if (tencentCidOf(item.pageUrl)) return 'tencent'
  if (youkuDetailPath(item.pageUrl)) return 'youku'
  return 'iqiyi'
}

/**
 * 一部作品自己的源。
 *
 * 取「有条目 id 的季」里最多的那个：手动添加的季没有 source，不能拿它投票。
 * 一条 id 都没有（纯手动加的作品）时返回 null——那叫「还没定源」，
 * 跟「定成了 B 站」是两件事，混源判定必须分得开。
 */
export function homeSourceOf(seasons: LinkedSource[]): SourceSlot | null {
  const tally = new Map<SourceSlot, number>()
  for (const s of seasons) {
    if (sourceIdOf(s) == null) continue
    const src = slotOf(s)
    tally.set(src, (tally.get(src) ?? 0) + 1)
  }
  let best: SourceSlot | null = null
  let max = 0
  for (const [src, n] of tally) {
    if (n > max) {
      max = n
      best = src
    }
  }
  return best
}

type LinkedSource = {
  source?: Source | null
  sourceId?: number | null
  biliSeasonId?: number | null
  pageUrl?: string | null
}

/** 这部作品的季一共用到了几个源；>1 就是混了 */
export function mixedSourcesOf(seasons: LinkedSource[]): SourceSlot[] {
  const set = new Set<SourceSlot>()
  for (const s of seasons) {
    if (sourceIdOf(s) == null) continue
    set.add(slotOf(s))
  }
  return [...set]
}

/** 源的中文名，给界面用 */
export function sourceName(s: Source): string {
  if (s === 'bgm') return 'Bangumi'
  if (s === 'iqiyi') return '外站聚合'
  return 'B 站'
}
