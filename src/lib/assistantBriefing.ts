import { TYPE_LABEL, type SeasonRow, type Weekday } from '@/types'
import { beijingDate, shiftDate, weekdayOf } from '@/lib/updateCalendar'
import { isWeekday } from '@/lib/weeklyCalendar'
import { DAY, EVENT_KINDS, deviceKind, eventKey, itemKey, mergeEvents,
  type BriefEvent, type EventKind } from './assistantBriefingEvents'

export type Scope = 'watching' | 'all' | 'season' | 'series' | 'type' | 'pinned' | 'device'
export interface BriefRule {
  id: string
  enabled: boolean
  scope: Scope
  value: string
  kinds: EventKind[]
  frequency: 'instant' | 'daily' | 'weekly'
  time: string
  weekday: Weekday
  action: 'show' | 'locate'
}
export interface BriefMessage extends BriefEvent {
  ruleId: string
  foundAt: number
  due: number
  postedAt?: number
  laterUntil?: number
  before?: BriefEvent
}
export interface BriefingState {
  version: 1
  paused: boolean
  quiet: { from: string; to: string } | null
  rules: BriefRule[]
  messages: BriefMessage[]
  seen: string[]
  muted: string[]
  sent: Record<string, string>
  backupAt?: number
  conflicts?: string[]
  syncFailure?: number
  slots: Record<string, string>
  stops: Record<string, string>
  checkedAt?: number
  limited?: boolean
}

export const newRule = (id: string): BriefRule => ({ id, enabled: true, scope: 'watching', value: '',
  kinds: ['change', 'pause'], frequency: 'instant', time: '20:00', weekday: 7, action: 'locate' })
export const initialBriefing = (legacy?: string | null): BriefingState => ({
  version: 1, paused: false, quiet: null, rules: legacy === 'on' ? [newRule('legacy')] : [],
  messages: [], seen: [], muted: [], sent: {}, stops: {}, slots: {},
})
export const validTime = (time: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
export function validRule(rule: BriefRule) {
  if (!rule || typeof rule.id !== 'string' || !/^[\w-]{1,80}$/.test(rule.id) || typeof rule.enabled !== 'boolean' ||
      !['instant', 'daily', 'weekly'].includes(rule.frequency) || !['show', 'locate'].includes(rule.action) ||
      !isWeekday(rule.weekday) || !validTime(rule.time) || !Array.isArray(rule.kinds) || !rule.kinds.length ||
      !rule.kinds.every(kind => EVENT_KINDS.includes(kind) && deviceKind(kind) === (rule.scope === 'device'))) return false
  if (rule.scope === 'season' || rule.scope === 'series') return typeof rule.value === 'string' && !!rule.value.trim()
  if (rule.scope === 'type') return Object.hasOwn(TYPE_LABEL, rule.value)
  return ['all', 'watching', 'pinned', 'device'].includes(rule.scope) && rule.value === ''
}

export function matchesScope(rule: BriefRule, row: SeasonRow | undefined) {
  if (rule.scope === 'device') return !row
  if (!row || row.work.deletedAt != null) return false
  switch (rule.scope) {
    case 'all': return true
    case 'watching': return row.season.status === 'watching'
    case 'pinned': return row.work.pinned
    case 'season': return row.season.id === rule.value
    case 'series': return row.work.id === rule.value
    case 'type': return (row.season.mediaType ?? row.work.type) === rule.value
    default: return false
  }
}

// 排期和汇总统一用北京时间。静默区间左闭右开，允许跨午夜。
const atTime = (date: string, time: string) => Date.parse(`${date}T${time}:00+08:00`)
export function isQuiet(quiet: BriefingState['quiet'], now: number) {
  if (!quiet) return false
  const time = new Date(now + 8 * 3600_000).toISOString().slice(11, 16)
  const { from, to } = quiet
  return from < to ? time >= from && time < to : time >= from || time < to
}
function dueAt(rule: BriefRule, now: number, last?: string) {
  if (rule.frequency === 'instant') return now
  const today = beijingDate(now)
  const weekly = rule.frequency === 'weekly'
  let date = weekly ? shiftDate(today, (7 + rule.weekday - weekdayOf(today)) % 7) : today
  if (last === date) date = shiftDate(date, weekly ? 7 : 1)
  return atTime(date, rule.time)
}

const expired = (event: BriefEvent, now: number) => (event.kind === 'pause' || event.kind === 'change') &&
  event.version !== 'open' && event.date < beijingDate(now)

export function updateRule(state: BriefingState, id: string, rule?: BriefRule): BriefingState {
  if (rule && (!validRule(rule) || rule.id !== id)) return state
  const old = state.rules.find(current => current.id === id)
  if (rule && old && JSON.stringify({ ...old, enabled: rule.enabled }) === JSON.stringify(rule)) {
    return { ...state, rules: state.rules.map(r => r.id === id ? rule : r) }
  }
  const rules = state.rules.filter(current => current.id !== id)
  if (rule) rules.push(rule)
  // 编辑频率/范围时保留授权内的历史；待投消息重新按新时间排队，由投影复核范围。
  const messages = state.messages.flatMap(m => {
    if (m.ruleId !== id) return [m]
    if (!rule || !rule.kinds.includes(m.kind)) return []
    return m.postedAt ? [m] : [{ ...m, due: dueAt(rule, m.foundAt) }]
  })
  const sent = { ...state.sent }
  delete sent[id]
  return { ...state, rules, sent, messages, slots: {},
    ...(rules.some(r => r.kinds.includes('conflict')) ? {} : { conflicts: undefined }),
    ...(rules.some(r => r.kinds.includes('sync')) ? {} : { syncFailure: undefined }),
    ...(rules.some(r => r.kinds.includes('backup')) ? {} : { backupAt: undefined }),
    ...(rules.some(r => r.kinds.includes('resume')) ? {} : { stops: {} }) }
}

export function manageMessage(state: BriefingState, message: BriefMessage, action: 'later' | 'ignore' | 'mute' | 'restore', now: number): BriefingState {
  const key = eventKey(message)
  if (action === 'later' || action === 'restore') return { ...state, messages: state.messages.map(m => eventKey(m) === key
    ? { ...m, laterUntil: action === 'later' ? now + 3600_000 : undefined } : m) }
  if (action === 'ignore') return { ...state, messages: state.messages.filter(m => eventKey(m) !== key) }
  const item = itemKey(message)
  return { ...state, muted: [...new Set([...state.muted, item])], messages: state.messages.filter(m => itemKey(m) !== item) }
}

function context(state: BriefingState, rows: SeasonRow[]) {
  const index = new Map(rows.map(row => [row.season.id, row]))
  const muted = new Set(state.muted)
  const rules = state.rules.filter(validRule)
  const matches = (rule: BriefRule, event: BriefEvent) => rule.kinds.includes(event.kind) &&
    !muted.has(itemKey(event)) && matchesScope(rule, index.get(event.target))
  return { rules, matches }
}

/** 所有入口都在提交时按当前授权重新判断，不能用请求开始时的旧开关投递。 */
export function reconcileBriefing(state: BriefingState, rows: SeasonRow[], events: BriefEvent[], now: number): BriefingState {
  if (state.paused || !state.rules.length) return state
  const { rules, matches } = context(state, rows)
  const messages = new Map<string, BriefMessage>()
  const seen = new Set(state.seen)
  const sent = { ...state.sent }
  for (const m of state.messages) {
    // 宿主初始读取 IndexedDB 期间也会传 []，不能据此丢弃已排队的摘要。
    if (!rows.length && !deviceKind(m.kind)) { messages.set(eventKey(m), m); continue }
    if (now - m.foundAt < DAY * (m.postedAt ? 30 : 8) && !expired(m, now) && rules.some(r => r.id === m.ruleId && matches(r, m))) {
      messages.set(eventKey(m), m)
    }
  }
  for (const event of mergeEvents(events)) {
    if (expired(event, now)) continue
    const key = eventKey(event)
    const existing = messages.get(key)
    if (existing) {
      messages.set(key, { ...existing, sources: [...new Set([...existing.sources, ...event.sources])] })
      continue
    }
    if (seen.has(key)) continue
    const rule = rules.filter(r => r.enabled && matches(r, event)).sort((a, b) =>
      dueAt(a, now, sent[a.id]) - dueAt(b, now, sent[b.id]))[0]
    if (!rule) continue
    const message: BriefMessage = { ...event, ruleId: rule.id, foundAt: now, due: dueAt(rule, now, sent[rule.id]) }
    // 订正替换原公告；仅保留上一版结构化依据，不串联历史快照。
    if (event.kind === 'change' || event.kind === 'pause') {
      for (const [id, old] of messages) {
        if (event.version.startsWith('slot:') || old.version.startsWith('slot:')) {
          if (old.target === event.target && old.version === `slot:${event.version.split(':')[1]}:${event.previousSlot}` &&
              event.sources.some(s => old.sources.includes(s))) messages.delete(id)
          continue
        }
        if (itemKey(old) !== itemKey(event) || !event.sources.some(s => old.sources.includes(s))) continue
        const { target, kind, version, date, sources } = old
        message.before = { target, kind, version, date, sources }
        messages.delete(id)
      }
    }
    messages.set(key, message)
    seen.add(key)
  }
  // 恢复应用时只合并真实待投事件，不按错过的天数生成摘要，也不重新投递已显示消息。
  if (!isQuiet(state.quiet, now)) {
    for (const [key, message] of messages) {
      if (message.postedAt || message.due > now || (!rows.length && !deviceKind(message.kind))) continue
      const rule = rules.find(r => r.id === message.ruleId && r.enabled)
      if (!rule) continue
      messages.set(key, { ...message, postedAt: now })
      if (rule.frequency !== 'instant') sent[rule.id] = beijingDate(now)
    }
  }
  return { ...state, sent, messages: [...messages.values()].slice(-500), seen: [...seen].slice(-4000) }
}

export function visibleMessages(state: BriefingState, rows: SeasonRow[], now: number, later = false) {
  if (state.paused || !state.rules.length) return []
  const { rules, matches } = context(state, rows)
  return state.messages.filter(m => m.postedAt && !expired(m, now) && now - m.postedAt < 30 * DAY &&
    ((m.laterUntil ?? 0) > now) === later && rules.some(r => r.enabled && r.id === m.ruleId && matches(r, m)))
    .sort((a, b) => b.postedAt! - a.postedAt! || b.date.localeCompare(a.date))
}
