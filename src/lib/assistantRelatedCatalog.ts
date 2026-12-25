import { bgmCache } from '@/lib/bgmCache'
import type { BgmCard, BgmSubject } from '@/lib/bgmDiscover'
import { DOMESTIC_SOURCES, readDomesticSnapshot, SCHEDULE_NAMES } from '@/lib/domesticSchedule'
import { readBiliTimeline, beijingDate, scheduleOwners } from '@/lib/updateCalendar'
import { freshSnapshot, validDate } from '@/lib/assistantBriefingEvents'
import type { SeasonRow } from '@/types'

// 本机目录只投影公开身份和播出事实，不持有简介、缩略图、分集标题或观看历史。
export interface RelatedCard {
  id: number
  title: string
  date: string | null
  platform: string
  aired: boolean
  fetchedAt: number
  expiresAt: number
}
export type Relation = '前传' | '续集' | '主线故事' | '番外篇' | '总集篇' | '其他关联'
export interface RelatedLink { id: number; title: string; relation: Relation }
export interface RelatedPage { id: number; fetchedAt: number; links: RelatedLink[]; incomplete: boolean }
export interface RelatedCatalog {
  cards: Map<number, RelatedCard>
  pages: Map<number, RelatedPage>
  interrupted: Map<string, string>
  limited: boolean
}
export const emptyRelatedCatalog = (): RelatedCatalog => ({ cards: new Map(), pages: new Map(), interrupted: new Map(), limited: false })
const HOURS = 3600_000
const KEY = 'anime-log-assistant-related-public-v1'
const publicId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0
const clean = (value: unknown) => typeof value === 'string' && value.trim().length <= 200 && !/[\u0000-\u001f<>]/.test(value) ? value.trim() : ''
const known = new Set<Relation>(['前传', '续集', '主线故事', '番外篇', '总集篇', '其他关联'])
export const freshRelations = (page: RelatedPage, now: number) => page.fetchedAt > 0 && page.fetchedAt <= now && now - page.fetchedAt < 24 * HOURS

function readLinks(data: unknown, id: number, cached: boolean) {
  if (!Array.isArray(data)) throw new Error('未取得可核对的关系表')
  const links = new Map<string, RelatedLink>()
  let incomplete = false
  for (const item of data) {
    if (!cached && [1, 3, 4, 6].includes(item?.type)) continue // 图书、音乐、游戏和三次元不能当动画续季
    if ((!cached && item?.type !== 2) || !publicId(item?.id) || item.id === id || !clean(item.relation)) { incomplete = true; continue }
    const title = cached ? clean(item.title) : clean(item.name_cn) || clean(item.name)
    const relation: Relation = known.has(item.relation) ? item.relation : '其他关联'
    if (links.size >= 200) { incomplete = true; break }
    const key = `${item.id}:${relation}`
    if (!links.get(key)?.title) links.set(key, { id: item.id, title, relation })
  }
  return { links: [...links.values()], incomplete }
}

function storedPages(now: number) {
  const pages = new Map<number, RelatedPage>()
  const raw = localStorage.getItem(KEY)
  if (!raw) return pages
  const list = JSON.parse(raw)
  if (!Array.isArray(list)) throw new Error('公开关系缓存无法读取')
  for (const page of list.slice(0, 48)) {
    if (!publicId(page?.id) || !Number.isSafeInteger(page.fetchedAt) || page.fetchedAt > now || now - page.fetchedAt > 30 * 24 * HOURS) continue
    const { links, incomplete } = readLinks(page.links, page.id, true)
    pages.set(page.id, { id: page.id, fetchedAt: page.fetchedAt, links, incomplete: incomplete || page.incomplete === true })
  }
  return pages
}

/** 只接受确认界面给出的单个公开 ID，禁止列表、任意 URL、关键词、远端重定向与自动追查。 */
export async function fetchRelatedPage(id: number, confirmedId: number, signal: AbortSignal) {
  if (!publicId(id) || id !== confirmedId) throw new Error('请单独确认当前 Bangumi 条目 ID')
  signal.throwIfAborted()
  const request = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  const response = await fetch(`https://api.bgm.tv/v0/subjects/${id}/subjects`, {
    method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: request,
  })
  if (!response.ok) throw new Error('公开关系暂不可用')
  const result = readLinks(await response.json(), id, false)
  request.throwIfAborted()
  const page = { id, fetchedAt: Date.now(), ...result }
  let saved = false
  try {
    const pages = storedPages(page.fetchedAt)
    pages.delete(id)
    localStorage.setItem(KEY, JSON.stringify([page, ...pages.values()].slice(0, 48)))
    saved = true
  } catch { /* 本次仍显示，不能承诺已缓存 */ }
  return { page, saved }
}

function cachedInterruptions(rows: SeasonRow[], now: number) {
  const owners = scheduleOwners(rows)
  const today = beijingDate(now)
  const result = new Map<string, string>()
  for (const source of DOMESTIC_SOURCES) {
    const snapshot = readDomesticSnapshot(source)
    if (!snapshot || snapshot.stale || !freshSnapshot(snapshot.fetchedAt, now)) continue
    for (const notice of snapshot.notices ?? []) {
      const row = owners.get(`${source}:${notice.id}`)
      if (!row || notice.source !== source || notice.nextDate && (!validDate(notice.nextDate) || notice.nextDate < today)) continue
      result.set(row.season.id, `${SCHEDULE_NAMES[source]}停更公告 · ${notice.nextDate ? `${notice.nextDate} 计划复播` : '复播日期待公布'}`)
    }
  }
  const timeline = readBiliTimeline()
  if (timeline && !timeline.stale && freshSnapshot(timeline.fetchedAt, now)) for (const event of timeline.items) {
    const row = owners.get(`bili:${event.seasonId}`)
    if (row && event.delayed && validDate(event.date) && event.date >= today) result.set(row.season.id, `B 站 ${event.date} 排期延期`)
  }
  return result
}

export async function readRelatedCatalog(rows: SeasonRow[], now = Date.now()) {
  const result = emptyRelatedCatalog()
  const add = (item: BgmCard | BgmSubject, fetchedAt: number, ttl: number) => {
    if (!publicId(item?.id) || !clean(item.title) || !Number.isSafeInteger(fetchedAt) || fetchedAt <= 0 || fetchedAt > now) return
    const old = result.cards.get(item.id)
    if (old && old.expiresAt >= fetchedAt + ttl) return
    result.cards.set(item.id, { id: item.id, title: clean(item.title), platform: clean(item.platform), fetchedAt,
      expiresAt: fetchedAt + ttl, date: item.date && validDate(item.date) ? item.date : null,
      aired: 'airedEps' in item && Number.isSafeInteger(item.airedEps) && (item.airedEps ?? 0) > 0 })
  }
  try { result.pages = storedPages(now) } catch { result.limited = true }
  try { result.interrupted = cachedInterruptions(rows, now) } catch { result.limited = true }
  const reads = await Promise.allSettled([
    bgmCache.subjects.each(r => { if (r.id === r.subject.id) add(r.subject, r.fetchedAt, HOURS) }),
    bgmCache.browse.each(r => { for (const item of r.items) add(item, r.fetchedAt, 10 * 60_000) }),
    bgmCache.calendars.each(r => {
      for (const day of r.days) for (const item of day.items) add(item, r.sourceFetchedAt ?? r.fetchedAt, 30 * 60_000)
    }),
  ])
  result.limited ||= reads.some(read => read.status === 'rejected')
  return result
}
