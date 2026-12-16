import { bangumiSubjectUrl } from '@/lib/source'

export interface BgmCard {
  id: number
  title: string
  cover: string | null
  score: number | null
  date: string | null
  totalEps: number | null
  /** 条目平台：TV / 剧场版 / OVA / WEB */
  platform: string | null
  /** 只保留适合当分类看的标签，避免把监督名、年份全塞进卡片 */
  tags: string[]
  rank: number | null
  collection: number | null
  watching?: number
  heroCover?: string | null
  summary?: string | null
}

export interface BgmCalendarDay {
  id: number
  label: string
  items: BgmCard[]
}

export interface BgmEpisode {
  no: number
  title: string
}

export interface BgmSubject extends BgmCard {
  summary: string | null
  tags: string[]
  airedEps: number | null
  episodes: BgmEpisode[]
}

export interface BgmBrowsePage {
  total: number
  offset: number
  items: BgmCard[]
}

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
const num = (value: unknown): number | null => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** 卡片上优先展示这些“能当分类用”的标签 */
const CARD_TAGS = new Set([
  'TV', '剧场版', 'OVA', 'WEB', 'ONA',
  '奇幻', '科幻', '恋爱', '日常', '悬疑', '推理', '机战', '治愈',
  '热血', '搞笑', '校园', '战斗', '冒险', '后宫', '百合',
  '音乐', '运动', '美食', '历史', '武侠', '仙侠', '玄幻',
  '国产', '日本', '原创', '漫画改', '游戏改', '轻小说改',
])

function cardOf(raw: Record<string, any>): BgmCard {
  const title = text(raw.name_cn) || text(raw.name) || text(raw.title) || `#${raw.id}`
  // 卡片和本地详情都只需要几十到几百像素，优先取 400px 图，别把 2MB 原图当缩略图
  const cover = text(raw.images?.common) || text(raw.images?.medium) || text(raw.images?.large) || text(raw.cover) || null
  const date = text(raw.date) || text(raw.air_date) || text(raw.airDate) || (/^\d{4}$/.test(text(raw.yearSeason)) ? raw.yearSeason : null)
  const totalEps = num(raw.eps_count) ?? num(raw.total_episodes) ?? num(raw.eps) ?? num(raw.totalEps)
  const allTags = tagList(raw)
  const usefulTags = allTags.filter((tag) => CARD_TAGS.has(tag))
  const collection = raw.collection && typeof raw.collection === 'object'
    ? Object.values(raw.collection as Record<string, unknown>).reduce<number>((sum, n) => sum + (Number(n) || 0), 0)
    : 0
  return {
    id: Number(raw.id ?? raw.seasonId),
    title,
    cover,
    score: num(raw.rating?.score) ?? num(raw.score),
    date,
    totalEps,
    platform: text(raw.platform) || text(raw.sourceTypeLabel) || null,
    tags: (usefulTags.length ? usefulTags : allTags).slice(0, 4),
    rank: num(raw.rating?.rank) ?? num(raw.rank),
    collection: collection > 0 ? collection : null,
    watching: Number.isSafeInteger(raw.collection?.doing) && raw.collection.doing >= 0 ? raw.collection.doing : undefined,
    heroCover: text(raw.images?.large) || null,
    summary: text(raw.summary) || null,
  }
}

function tagList(raw: Record<string, any>): string[] {
  const values = Array.isArray(raw.tags) ? raw.tags : Array.isArray(raw.meta_tags) ? raw.meta_tags : []
  return [...new Set(values.map((tag) => typeof tag === 'string' ? tag : tag?.name).filter(Boolean))]
    .slice(0, 12)
}

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, { signal })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.ok) throw new Error(json?.error || 'Bangumi 数据没读到')
  return json
}

export async function fetchBgmCalendar(signal?: AbortSignal): Promise<BgmCalendarDay[]> {
  return (await fetchBgmCalendarSnapshot(signal)).days
}

export async function fetchBgmCalendarSnapshot(signal?: AbortSignal): Promise<{ days: BgmCalendarDay[]; fetchedAt: number | null }> {
  const json = await getJson('/api/bgm/calendar', signal)
  const days = (Array.isArray(json.days) ? json.days : [])
    .map((day: any) => ({
      id: Number(day.weekday?.id) || 0,
      label: text(day.weekday?.cn) || text(day.weekday?.en) || '',
      items: (Array.isArray(day.items) ? day.items : []).map(cardOf).filter((it: BgmCard) => it.id > 0),
    }))
    .filter((day: BgmCalendarDay) => day.id > 0)
  const fetchedAt = Number.isSafeInteger(json.fetchedAt) && json.fetchedAt > 0 ? Number(json.fetchedAt) : null
  return { days, fetchedAt }
}

export async function fetchBgmBrowse(
  sort: 'rank' | 'date',
  offset: number,
  signal?: AbortSignal
): Promise<BgmBrowsePage> {
  const json = await getJson(`/api/bgm/browse?sort=${sort}&offset=${Math.max(0, offset)}`, signal)
  return {
    total: Number(json.total) || 0,
    offset: Number(json.offset) || offset,
    items: (Array.isArray(json.items) ? json.items : []).map(cardOf).filter((it: BgmCard) => it.id > 0),
  }
}

export async function fetchBgmTags(
  tags: readonly string[],
  offset: number,
  signal?: AbortSignal
): Promise<BgmBrowsePage> {
  const query = new URLSearchParams({ sort: 'heat', offset: String(Math.max(0, offset)) })
  for (const tag of tags) query.append('tag', tag)
  const json = await getJson(`/api/bgm/browse?${query}`, signal)
  if (json.limit !== 20 || json.offset !== Math.max(0, offset) || !Array.isArray(json.tags) || tags.some(tag => !json.tags.includes(tag))) {
    throw new Error('当前番账服务不支持新版目录分页，请重启电脑端番账服务后重试。')
  }
  return {
    total: Number(json.total) || 0,
    offset: json.offset,
    items: (Array.isArray(json.items) ? json.items : []).map(cardOf).filter((it: BgmCard) => it.id > 0),
  }
}

export async function fetchBgmSearch(keyword: string, signal?: AbortSignal): Promise<BgmBrowsePage> {
  const json = await getJson(`/api/bgm/search?kw=${encodeURIComponent(keyword)}`, signal)
  const items = (Array.isArray(json.items) ? json.items : []).map(cardOf).filter((it: BgmCard) => it.id > 0)
  return { total: items.length, offset: 0, items }
}

export async function fetchBgmSubject(id: number, signal?: AbortSignal): Promise<BgmSubject> {
  const json = await getJson(`/api/bgm/subject?id=${encodeURIComponent(id)}`, signal)
  const card = cardOf({ ...json, images: { large: json.cover } })
  return {
    ...card,
    summary: text(json.summary) || null,
    tags: tagList(json),
    airedEps: num(json.airedEps),
    episodes: (Array.isArray(json.episodes) ? json.episodes : [])
      .map((ep: any) => ({ no: Number(ep.no) || 0, title: text(ep.title) }))
      .filter((ep: BgmEpisode) => ep.no > 0),
  }
}

export function bgmExternalUrl(id: number): string | null {
  return bangumiSubjectUrl(id)
}
