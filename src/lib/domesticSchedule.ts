import { useEffect, useState } from 'react'
import { writePref } from '@/lib/prefs'
import { primarySourceKey, slotOf, youkuDetailPath } from '@/lib/source'
import type { SeasonRow, Weekday } from '@/types'

export const DOMESTIC_SOURCES = ['iqiyi', 'tencent', 'youku'] as const
export type DomesticSource = typeof DOMESTIC_SOURCES[number]
export type ScheduleSource = 'all' | 'bili' | 'bgm' | DomesticSource
export const SCHEDULE_NAMES = { all: '全部来源', bili: 'B 站国创', bgm: 'Bangumi', iqiyi: '爱奇艺', tencent: '腾讯视频', youku: '优酷' }

export interface DomesticEvent {
  key: string
  source: DomesticSource
  id: string
  title: string
  date?: string
  weekday?: Weekday
  time?: string
  episode?: string
  tier?: string
  note?: string
  published?: boolean
  cover: string | null
  pageUrl: string | null
}

export interface ScheduleNotice {
  id: string
  source: DomesticSource
  title: string
  note: string
  nextDate: string | null
  pageUrl: string
}

export interface DomesticSnapshot {
  fetchedAt: number
  dates?: string[]
  weekdays?: Weekday[]
  items: DomesticEvent[]
  notices?: ScheduleNotice[]
  partial?: boolean
  stale?: boolean
}

interface SourceState {
  data: DomesticSnapshot | null
  status: 'loading' | 'ready' | 'stale' | 'unavailable'
}

const snapshotKey = (source: DomesticSource) => `anime-log-schedule-${source}`
const emptySource: SourceState = { data: null, status: 'loading' }

export function readDomesticSnapshot(source: DomesticSource): DomesticSnapshot | null {
  try {
    const data = JSON.parse(localStorage.getItem(snapshotKey(source)) ?? 'null')
    return data && Array.isArray(data.items) && Number.isFinite(data.fetchedAt) ? data : null
  } catch { return null }
}

export async function fetchDomesticSnapshot(source: DomesticSource, signal: AbortSignal): Promise<DomesticSnapshot> {
  const response = await fetch(`/api/platform/schedule?source=${source}`, { signal })
  const data = await response.json()
  if (!response.ok || !data?.ok || !Array.isArray(data.items) || !Number.isFinite(data.fetchedAt)) throw new Error('排期读取失败')
  writePref(snapshotKey(source), JSON.stringify(data))
  return data
}

export function useDomesticSchedule(attempt: number, date: string, online = true) {
  const [sources, setSources] = useState<Record<DomesticSource, SourceState>>(() => Object.fromEntries(DOMESTIC_SOURCES.map((source) => {
    const cached = readDomesticSnapshot(source)
    return [source, cached ? { data: cached, status: 'stale' } : emptySource]
  })) as Record<DomesticSource, SourceState>)
  useEffect(() => {
    if (!online) {
      setSources(current => {
        const offline = { ...current }
        for (const source of DOMESTIC_SOURCES) {
          const data = current[source].data
          offline[source] = { data, status: data ? 'stale' : 'unavailable' }
        }
        return offline
      })
      return
    }
    const request = new AbortController()
    for (const source of DOMESTIC_SOURCES) {
      void (async () => {
        try {
          const data = await fetchDomesticSnapshot(source, request.signal)
          if (request.signal.aborted) return
          setSources((current) => ({ ...current, [source]: { data, status: data.stale ? 'stale' : 'ready' } }))
        } catch {
          if (!request.signal.aborted) setSources((current) => ({ ...current, [source]: { ...current[source], status: current[source].data ? 'stale' : 'unavailable' } }))
        }
      })()
    }
    return () => request.abort()
  }, [attempt, date, online])
  return sources
}

const videoId = (url: string) => url.match(/\/id_(X[A-Za-z0-9+_-]+=*)\.html/i)?.[1]
const youkuKey = (id: string) => `anime-log-youku-show-${id}`
function initialShowId(id: string) {
  try { return localStorage.getItem(youkuKey(id)) } catch { return null }
}

function unresolvedYoukuPaths(rows: SeasonRow[]) {
  return [...new Set(rows.flatMap(({ season }) => {
    const paths = [season.pageUrl]
    return paths.flatMap((url) => {
      const path = youkuDetailPath(url)
      return path && url && videoId(url) && !initialShowId(videoId(url)!) ? [path] : []
    })
  }))].sort()
}

async function resolveYoukuPaths(queue: string[], signal: AbortSignal, onResolved?: () => void) {
  const resolve = async () => {
    while (queue.length && !signal.aborted) {
      const path = queue.shift()!
      const url = new URLSearchParams(path.slice(path.indexOf('?') + 1)).get('u')
      const id = url && videoId(url)
      if (!id || initialShowId(id)) continue
      try {
        const response = await fetch(`${path}&identity=1`, { signal })
        const data = await response.json()
        if (!signal.aborted && response.ok && /^[a-f0-9]{16,32}$/i.test(data?.showId)) {
          writePref(youkuKey(id), data.showId)
          onResolved?.()
        }
      } catch { /* 未确认的数据继续按候选处理。 */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, resolve))
}

export function resolveScheduleIdentities(rows: SeasonRow[], signal: AbortSignal) {
  return resolveYoukuPaths(unresolvedYoukuPaths(rows), signal)
}

export function useYoukuShowIds(rows: SeasonRow[], attempt: number, online = true) {
  const requests = unresolvedYoukuPaths(rows).join('\n')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!online || !requests) return
    const request = new AbortController()
    void resolveYoukuPaths(requests.split('\n'), request.signal, () => refresh(n => n + 1))
    return () => request.abort()
  }, [requests, attempt, online])
  return revision
}

export function domesticKeys(row: SeasonRow) {
  const primary = primarySourceKey(row.season)
  const links = row.season.sourceLinks?.filter((link) => link.start === undefined && link.end === undefined) ?? []
  const keys = new Set([primary, ...links.map((link) => link.key)].filter((key): key is string => Boolean(key)))
  const url = row.season.pageUrl
  const id = url && youkuDetailPath(url) && videoId(url)
  const showId = id && initialShowId(id)
  if (showId) keys.add(`youku:${showId}`)
  return keys
}

export function possibleYoukuOwners(rows: SeasonRow[], items: readonly DomesticEvent[]) {
  const byTitle = new Map<string, SeasonRow | null>()
  for (const row of rows) {
    if (slotOf(row.season) !== 'youku') continue
    const title = (row.season.sourceTitle || row.work.title).trim()
    byTitle.set(title, byTitle.has(title) ? null : row)
  }
  const ids = new Map<string, Set<string>>()
  for (const item of items) {
    if (item.source !== 'youku') continue
    const seen = ids.get(item.title) ?? new Set<string>()
    seen.add(item.id)
    ids.set(item.title, seen)
  }
  return new Map([...ids].flatMap(([title, ids]) => {
    const row = byTitle.get(title)
    if (!row || ids.size !== 1 || [...domesticKeys(row)].some((key) => key.startsWith('youku:'))) return []
    return [[[...ids][0], row] as const]
  }))
}

/** Some event-limited seasons still carry aired < total after the platform closed them. */
export function useBiliCompletionChecks(ids: number[], attempt: number) {
  const [finished, setFinished] = useState<ReadonlySet<number>>(() => new Set())
  const key = [...new Set(ids)].sort((a, b) => a - b).join(',')
  useEffect(() => {
    if (!key) return
    const request = new AbortController()
    const queue = key.split(',').map(Number)
    const check = async () => {
      while (queue.length && !request.signal.aborted) {
        const id = queue.shift()!
        try {
          const response = await fetch(`/api/bili/season?id=${id}`, { signal: request.signal })
          const data = await response.json()
          if (!request.signal.aborted && response.ok && data.ok && data.finished === true) {
            setFinished((current) => current.has(id) ? current : new Set([...current, id]))
          }
        } catch { /* Keep unresolved seasons in view when the platform cannot be reached. */ }
      }
    }
    void Promise.all(Array.from({ length: Math.min(3, queue.length) }, check))
    return () => request.abort()
  }, [key, attempt])
  return finished
}
