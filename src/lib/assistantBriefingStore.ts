import { useEffect, useState, useSyncExternalStore } from 'react'
import { initialBriefing, validRule, validTime, type BriefingState, type BriefMessage } from './assistantBriefing'
import { validEvent } from './assistantBriefingEvents'

export const BRIEFING_KEY = 'anime-log-assistant-briefing-v1'
const LEGACY_KEY = 'anime-log-assistant-follow-up'
const strings = (list: unknown): list is string[] => Array.isArray(list) && list.every(v => typeof v === 'string')
const dictionary = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value) && strings(Object.values(value))

// 新格式即使损坏也不能按旧 on 重新授权。消息使用结构化字段，不恢复旧版文案。
export function parseBriefing(raw: string | null, legacy: string | null = null): BriefingState {
  if (raw === null) return initialBriefing(legacy)
  try {
    const data: BriefingState = JSON.parse(raw)
    if (data?.version !== 1 || typeof data.paused !== 'boolean' || !Array.isArray(data.rules) ||
        (data.quiet !== null && (!validTime(data.quiet.from) || !validTime(data.quiet.to) || data.quiet.from === data.quiet.to))) return initialBriefing()
    const rules = data.rules.filter(validRule)
    if (new Set(rules.map(rule => rule.id)).size !== rules.length) return initialBriefing()
    const messages = Array.isArray(data.messages) ? data.messages.filter((m: BriefMessage) => validEvent(m) &&
      rules.some(r => r.id === m.ruleId && r.kinds.includes(m.kind)) && Number.isFinite(m.foundAt) && Number.isFinite(m.due) &&
      (!m.before || validEvent(m.before)) && (!m.postedAt || Number.isFinite(m.postedAt)) && (!m.laterUntil || Number.isFinite(m.laterUntil))) : []
    return { ...initialBriefing(), rules, paused: data.paused, quiet: data.quiet, messages,
      seen: strings(data.seen) ? data.seen : [], muted: strings(data.muted) ? data.muted : [],
      slots: dictionary(data.slots) ? data.slots : {},
      sent: dictionary(data.sent) ? data.sent : {}, stops: dictionary(data.stops) ? data.stops : {},
      conflicts: strings(data.conflicts) ? data.conflicts : undefined,
      backupAt: Number.isSafeInteger(data.backupAt) ? data.backupAt : undefined,
      syncFailure: Number.isSafeInteger(data.syncFailure) ? data.syncFailure : undefined,
      checkedAt: Number.isFinite(data.checkedAt) ? data.checkedAt : undefined, limited: data.limited === true }
  } catch { return initialBriefing() }
}

let current: BriefingState | undefined
let lastRaw: string | null | undefined
let volatile = false
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(listener => listener())
export function briefingState() {
  if (volatile && current) return current
  try {
    const raw = localStorage.getItem(BRIEFING_KEY)
    if (current && raw === lastRaw) return current
    const legacy = raw == null ? localStorage.getItem(LEGACY_KEY) : null
    current = parseBriefing(raw, legacy)
    lastRaw = raw
    if (legacy != null) {
      const migrated = JSON.stringify(current)
      localStorage.setItem(BRIEFING_KEY, migrated)
      lastRaw = migrated
      localStorage.removeItem(LEGACY_KEY)
    }
  } catch {
    current ??= initialBriefing()
    volatile = true
  }
  return current
}
export function temporaryBriefing() { return volatile }
export function changeBriefing(change: (state: BriefingState) => BriefingState) {
  const previous = briefingState()
  const next = change(previous)
  if (next === previous) return
  const raw = JSON.stringify(next)
  if (raw === lastRaw) return
  current = next
  try {
    localStorage.setItem(BRIEFING_KEY, raw)
    lastRaw = raw
    volatile = false
  } catch {
    // 空间不足时优先保住「关闭」和取消授权，不能悄悄恢复上次的规则。
    volatile = true
    try { localStorage.removeItem(LEGACY_KEY); localStorage.removeItem(BRIEFING_KEY) } catch { /* 仅本次会话 */ }
  }
  notify()
}
function onStorage(event: StorageEvent) {
  if (event.key === BRIEFING_KEY || event.key === null) { lastRaw = undefined; notify() }
}
function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) window.removeEventListener('storage', onStorage)
  }
}
export function useBriefing() { return useSyncExternalStore(subscribe, briefingState, briefingState) }

export function useBriefingTime(state: BriefingState) {
  const [, tick] = useState(0)
  const active = !state.paused && !!state.rules.length
  useEffect(() => {
    if (!active) return
    const advance = () => { if (document.visibilityState !== 'hidden') tick(n => n + 1) }
    const timer = window.setInterval(advance, 30_000)
    document.addEventListener('visibilitychange', advance)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', advance) }
  }, [active])
  return Date.now()
}
