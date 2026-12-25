import Dexie, { type Table } from 'dexie'
import type { BgmCalendarDay, BgmCard, BgmSubject } from '@/lib/bgmDiscover'

interface CalendarRecord {
  key: string
  fetchedAt: number
  days: BgmCalendarDay[]
  sourceFetchedAt?: number | null
}

interface BrowseRecord {
  key: string
  fetchedAt: number
  total: number
  items: BgmCard[]
}

interface SubjectRecord {
  id: number
  fetchedAt: number
  subject: BgmSubject
}

/**
 * 单独一个库，避免把发现页缓存塞进番账主库的备份/同步范围。
 * 这里只缓存公开的 Bangumi 数据；丢了随时能重拉。
 */
class BgmCacheDb extends Dexie {
  calendars!: Table<CalendarRecord, string>
  browse!: Table<BrowseRecord, string>
  subjects!: Table<SubjectRecord, number>

  constructor() {
    super('anime-log-bgm-cache')
    this.version(1).stores({
      calendars: 'key',
      browse: 'key',
      subjects: 'id, fetchedAt',
    })
  }
}

export const bgmCache = new BgmCacheDb()

const CALENDAR_TTL = 30 * 60_000
const BROWSE_TTL = 10 * 60_000
const SUBJECT_TTL = 60 * 60_000

export async function readCalendarCache(): Promise<{ days: BgmCalendarDay[]; fresh: boolean; sourceFetchedAt: number | null } | null> {
  try {
    const row = await bgmCache.calendars.get('calendar')
    if (!row) return null
    const sourceFetchedAt = row.sourceFetchedAt ?? null
    return { days: row.days, fresh: Date.now() - (sourceFetchedAt ?? row.fetchedAt) < CALENDAR_TTL, sourceFetchedAt }
  } catch {
    return null
  }
}

export async function writeCalendarCache(days: BgmCalendarDay[], sourceFetchedAt: number | null): Promise<void> {
  try {
    await bgmCache.calendars.put({ key: 'calendar', fetchedAt: Date.now(), days, sourceFetchedAt })
  } catch { /* 缓存失败不影响在线数据 */ }
}

export async function readBrowseCache(
  key: string
): Promise<{ total: number; items: BgmCard[]; fresh: boolean } | null> {
  try {
    const row = await bgmCache.browse.get(key)
    if (!row) return null
    return { total: row.total, items: row.items, fresh: Date.now() - row.fetchedAt < BROWSE_TTL }
  } catch {
    return null
  }
}

export async function writeBrowseCache(
  key: string,
  total: number,
  items: BgmCard[]
): Promise<void> {
  try {
    await bgmCache.browse.put({ key, fetchedAt: Date.now(), total, items })
  } catch { /* 缓存失败不影响在线数据 */ }
}

export async function readSubjectCache(id: number): Promise<{ subject: BgmSubject; fresh: boolean } | null> {
  try {
    const row = await bgmCache.subjects.get(id)
    if (!row) return null
    return { subject: row.subject, fresh: Date.now() - row.fetchedAt < SUBJECT_TTL }
  } catch {
    return null
  }
}

export async function writeSubjectCache(subject: BgmSubject): Promise<void> {
  try {
    await bgmCache.subjects.put({ id: subject.id, fetchedAt: Date.now(), subject })
    // 只保留最近 120 条，避免长期浏览把库撑大
    const count = await bgmCache.subjects.count()
    if (count > 120) {
      const old = await bgmCache.subjects.orderBy('fetchedAt').limit(count - 120).primaryKeys()
      await bgmCache.subjects.bulkDelete(old)
    }
  } catch { /* 缓存失败不影响在线数据 */ }
}
