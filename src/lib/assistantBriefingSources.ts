import { findIdentityConflicts } from '@/lib/backup'
import { hashString } from '@/lib/text'
import { primarySourceKey } from '@/lib/source'
import { domesticKeys, fetchDomesticSnapshot, resolveScheduleIdentities, SCHEDULE_NAMES } from '@/lib/domesticSchedule'
import { beijingDate, fetchBiliTimeline, scheduleOwners, shiftDate, type ScheduleEntry } from '@/lib/updateCalendar'
import { matchesScope, reconcileBriefing, validRule, type BriefingState } from './assistantBriefing'
import { broadcastEvents, DAY, freshSnapshot, isBroadcast, mergeEvents, PLATFORMS, sequelEvents,
  type BriefEvent, type EventKind, type Platform } from './assistantBriefingEvents'
import type { SyncState } from '@/lib/sync'
import type { SeasonRow } from '@/types'
import type { ScheduleResult } from './watchArrangement'

export const wants = (state: BriefingState, kind: EventKind) => !state.paused && state.rules.some(r => r.enabled && r.kinds.includes(kind))
export const selectedRows = (state: BriefingState, rows: SeasonRow[]) => {
  const rules = state.paused ? [] : state.rules.filter(r => validRule(r) && r.enabled && r.kinds.some(isBroadcast))
  return rules.length ? rows.filter(row => rules.some(rule => matchesScope(rule, row))) : []
}

export function deviceEvents(state: BriefingState, rows: SeasonRow[], now: number, sync: SyncState, ready: boolean) {
  if (state.paused) return state
  const events: BriefEvent[] = []
  const date = beijingDate(now)
  let { syncFailure, conflicts, messages } = state
  // 连续失败属同一次故障；重试开始时 error 会被清空，不据此宣布恢复。绝不落盘错误详情或同步码。
  if (wants(state, 'sync') && !sync.running) {
    if (ready && sync.error) {
      syncFailure ??= now
      events.push({ target: '@sync', kind: 'sync', version: String(syncFailure), date, sources: ['sync'] })
    } else {
      syncFailure = undefined
      messages = messages.filter(m => m.kind !== 'sync')
    }
  }
  if (wants(state, 'backup') && state.backupAt && state.backupAt > 0 && state.backupAt <= now - 30 * DAY) {
    events.push({ target: '@backup', kind: 'backup', version: String(state.backupAt), date, sources: ['backup'] })
  }
  if (rows.length && wants(state, 'conflict')) {
    const previous = new Set(conflicts)
    const current = findIdentityConflicts(rows.map(r => r.work), rows.map(r => r.season))
    conflicts = []
    for (const group of current) {
      const ids = [...new Set(group.seasonIds)].sort()
      if (ids.length < 2) continue
      const version = String(hashString(JSON.stringify([group.key, ids])))
      conflicts.push(version)
      // 首次开启只建立基线，不重发历史矛盾。一个冲突选一个授权范围内的定位对象。
      if (!state.conflicts || previous.has(version)) continue
      const target = ids.find(id => state.rules.some(r => r.enabled && r.kinds.includes('conflict') && matchesScope(r, rows.find(row => row.season.id === id))))
      if (target) events.push({ target, kind: 'conflict', version, date, sources: ['library'] })
    }
    const active = new Set(conflicts)
    messages = messages.filter(m => m.kind !== 'conflict' || active.has(m.version))
  }
  return reconcileBriefing({ ...state, syncFailure, conflicts, messages }, rows, events, now)
}

// 只读已核对的源站分集时间，排除手填集数、观看状态、仅星期信息和同名候选。
function catalogEvents(rows: SeasonRow[], owners: ReturnType<typeof scheduleOwners>, now: number, since: string) {
  const today = beijingDate(now)
  const events: BriefEvent[] = []
  for (const { season: s } of rows) {
    const key = primarySourceKey(s)
    const source = PLATFORMS.find(p => key?.startsWith(`${p}:`))
    if (!key || !source || owners.get(key)?.season.id !== s.id || !freshSnapshot(s.syncedAt ?? null, now)) continue
    for (const ep of s.episodes ?? []) {
      if (ep.no > (s.airedEps ?? 0) || !ep.publishedAt || !(ep.publishedAt <= now) || ep.publishedAt > s.syncedAt!) continue
      const date = beijingDate(ep.publishedAt)
      if (date < since || date > today) continue
      const release: BriefEvent = { target: s.id, kind: 'release', version: `ep:${ep.no}`, date, sources: [source] }
      events.push(release)
      if (s.sourceTotalEps === ep.no && s.airedEps === ep.no) events.push({ ...release, kind: 'finish' })
    }
  }
  return events
}

// 复用周历的适配器和唯一身份映射；不查与规则无关的平台，也不让单来源 notices Map 覆盖其它平台公告。
export async function collectBroadcasts(state: BriefingState, rows: SeasonRow[], now: number, signal: AbortSignal) {
  const selected = selectedRows(state, rows)
  if (!selected.length) return { events: [], limited: false, slots: {} }
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  await resolveScheduleIdentities(selected, timeout)
  signal.throwIfAborted()
  const owners = scheduleOwners(rows)
  const ids = new Set(selected.map(r => r.season.id))
  const platforms = new Set<Platform>()
  let limited = false
  for (const row of selected) {
    let found = false
    for (const key of domesticKeys(row)) {
      const platform = PLATFORMS.find(p => key.startsWith(`${p}:`))
      if (!platform || owners.get(key)?.season.id !== row.season.id) continue
      platforms.add(platform)
      found = true
    }
    if (!found) limited = true
  }
  const today = beijingDate(now)
  const since = beijingDate(Math.min(now, Math.max(now - 6 * DAY, state.checkedAt ?? now)))
  const days = new Map<string, ScheduleEntry[]>()
  const sources: ScheduleResult['sources'] = []
  function add(date: string, entry: ScheduleEntry) {
    if (date < since || !entry.row || !ids.has(entry.row.season.id)) return
    const entries = days.get(date) ?? []
    entries.push(entry)
    days.set(date, entries)
  }
  await Promise.all([...platforms].map(async source => {
    try {
      const data = source === 'bili' ? await fetchBiliTimeline(timeout) : await fetchDomesticSnapshot(source, timeout)
      if (data.stale || !freshSnapshot(data.fetchedAt, now)) { limited = true; return }
      const partial = !!('partial' in data && data.partial) || !data.dates?.includes(today)
      limited ||= partial
      sources.push({ name: SCHEDULE_NAMES[source], available: true, stale: false, fetchedAt: data.fetchedAt, partial })
      for (const item of data.items) {
        if (!item.date) continue
        const { key, title } = item
        if ('seasonId' in item && source === 'bili') {
          add(item.date, { key, title, bili: item, row: owners.get(`bili:${item.seasonId}`) ?? undefined })
        } else if ('source' in item && item.source === source) {
          add(item.date, { key, title, domestic: item, row: owners.get(`${source}:${item.id}`) ?? undefined })
        }
      }
      if ('notices' in data) for (const notice of data.notices ?? []) {
        if (notice.source !== source) continue
        const key = `${source}:${notice.id}`
        add(today, { key, title: notice.title, notice, row: owners.get(key) ?? undefined })
      }
    } catch { limited = true }
  }))
  signal.throwIfAborted()
  const schedule = { now, sources, entries: [...days].map(([date, entries]) => ({ date, entries })), notices: new Map() }
  const targets = new Set(selected.filter(row => state.rules.some(rule => rule.enabled && rule.kinds.includes('change') && matchesScope(rule, row))).map(row => row.season.id))
  const current = new Map<string, string>()
  const facts = mergeEvents([...broadcastEvents(rows, schedule, { targets, current, previous: state.slots }), ...catalogEvents(selected, owners, now, since)])
  if (wants(state, 'sequel')) facts.push(...sequelEvents(rows, facts))
  // 有本次实播证据才查完结标志，不对整个番库逐季发请求。
  if (wants(state, 'finish')) {
    const latest = new Map<string, BriefEvent>()
    for (const e of facts) {
      if (e.kind !== 'release' || !e.sources.includes('bili')) continue
      const old = latest.get(e.target)
      if (!old || old.date < e.date || old.version.localeCompare(e.version, 'en', { numeric: true }) < 0) latest.set(e.target, e)
    }
    for (const event of latest.values()) {
      const row = selected.find(r => r.season.id === event.target)!
      if (!state.rules.some(r => r.enabled && r.kinds.includes('finish') && matchesScope(r, row)) ||
          facts.some(e => e.kind === 'finish' && e.target === event.target)) continue
      const id = [...domesticKeys(row)].find(k => k.startsWith('bili:'))?.slice(5)
      if (!id || !/^\d+$/.test(id)) continue
      try {
        const reply = await fetch(`/api/bili/season?id=${id}`, { signal: timeout })
        const data = await reply.json()
        if (!reply.ok || !data.ok || data.seasonId !== Number(id)) { limited = true; continue }
        if (data.finished === true && data.airedEps === data.totalEps && event.version === `ep:${data.airedEps}`) {
          facts.push({ ...event, kind: 'finish', sources: ['bili'] })
        }
      } catch { limited = true }
      if (timeout.aborted) break
    }
  }
  signal.throwIfAborted()
  return { events: facts, limited, slots: Object.fromEntries(current) }
}

export function deliverBroadcasts(state: BriefingState, rows: SeasonRow[], facts: BriefEvent[], now: number, limited: boolean) {
  if (state.paused) return state
  const stops: Record<string, string> = {}
  const events = [...facts]
  const rules = state.rules.filter(r => r.enabled && r.kinds.includes('resume'))
  // 计划复播不是已复播：须先见过停播公告，随后又有明确的新集实播证据。
  if (rules.length) for (const row of rows) {
    if (!rules.some(r => matchesScope(r, row))) continue
    const target = row.season.id
    let after = state.stops[target]
    const notice = facts.find(e => e.target === target && (e.kind === 'change' || e.kind === 'pause') && !e.version.startsWith('slot:'))
    if (notice) after = notice.version.startsWith('resume:') ? notice.date : after ?? shiftDate(notice.date, 1)
    if (!after) continue
    const first = facts.find(e => e.target === target && e.kind === 'release' && e.date >= after)
    if (first) events.push({ ...first, kind: 'resume' })
    else stops[target] = after
  }
  return reconcileBriefing({ ...state, stops, limited, checkedAt: now }, rows, events, now)
}
