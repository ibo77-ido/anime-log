import { DOMESTIC_SOURCES, SCHEDULE_NAMES, type ScheduleNotice } from '@/lib/domesticSchedule'
import { beijingDate, scheduleOwners, shiftDate } from '@/lib/updateCalendar'
import { readSeasonNo } from '@/lib/searchScope'
import type { SeasonRow } from '@/types'
import type { ScheduleResult } from '@/lib/watchArrangement'

// 来自平台的自由文本（含公告、异常、标题）不进入投递数据。只保存可重建的事实。
export const EVENT_NAMES = {
  release: '已更新', change: '改期', pause: '停更', resume: '复播', finish: '完结', sequel: '续作',
  conflict: '来源冲突', sync: '同步失败', backup: '备份维护',
} as const
export type EventKind = keyof typeof EVENT_NAMES
export const EVENT_KINDS = Object.keys(EVENT_NAMES) as EventKind[]
export const PLATFORMS = ['bili', ...DOMESTIC_SOURCES] as const
export type Platform = typeof PLATFORMS[number]
const SOURCE_NAMES = { ...SCHEDULE_NAMES, library: '番库来源关联', sync: '本机同步状态', backup: '本机文件校验' }
export type EvidenceSource = Platform | 'library' | 'sync' | 'backup'
export interface BriefEvent {
  target: string // 季 ID；设备消息为 @sync / @backup
  kind: EventKind
  version: string
  date: string
  sources: EvidenceSource[]
  previousSlot?: string
}
export const DAY = 86_400_000
export const eventKey = (event: BriefEvent) => JSON.stringify([event.target, event.kind, event.version])
export const itemKey = (event: BriefEvent) => JSON.stringify([event.target, event.kind])
export const deviceKind = (kind: EventKind) => kind === 'sync' || kind === 'backup'
export const isBroadcast = (kind: EventKind) => !deviceKind(kind) && kind !== 'conflict'
export const validDate = (value: string) => /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) && shiftDate(value, 0) === value

const validSlot = (slot: string) => typeof slot === 'string' && validDate(slot.slice(0, 10)) && /^T(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot.slice(10))

export function validEvent(event: BriefEvent) {
  if (!event || !EVENT_KINDS.includes(event.kind) || typeof event.target !== 'string' || !event.target ||
      !validDate(event.date) || typeof event.version !== 'string' || !Array.isArray(event.sources) || !event.sources.length) return false
  const { kind, version, sources } = event
  if (deviceKind(kind)) return event.target === `@${kind}` && sources.every(s => s === kind) && /^\d{1,15}$/.test(version)
  if (kind === 'conflict') return sources.every(s => s === 'library') && /^\d+$/.test(version)
  if (!sources.every(s => PLATFORMS.some(platform => platform === s))) return false
  if (kind === 'change' && version.startsWith('slot:')) {
    const slot = version.slice(-16)
    return /^slot:[1-9]\d{0,5}:$/.test(version.slice(0, -16)) && validSlot(slot) && slot.startsWith(event.date) &&
      !!event.previousSlot && validSlot(event.previousSlot) && slot !== event.previousSlot
  }
  if (kind === 'pause' || kind === 'change') return version === 'open' || version === `resume:${event.date}` || version === `delay:${event.date}`
  return /^ep:[1-9]\d{0,5}$/.test(version) || version === `day:${event.date}`
}

export function eventDetail({ kind, date, version, previousSlot }: BriefEvent) {
  if (kind === 'change' || kind === 'pause') {
    if (version.startsWith('slot:') && previousSlot) {
      return `第 ${version.split(':')[1]} 集排期 · ${previousSlot.replace('T', ' ')} → ${version.slice(-16).replace('T', ' ')}`
    }
    if (version === 'open') return '停更公告 · 复播日期待公布'
    if (version.startsWith('delay:')) return `${date} 排期 · 延期播出`
    return `${EVENT_NAMES[kind]}公告 · ${date} 计划复播`
  }
  if (kind === 'sync') return '同步未成功，可在数据设置中查看状态'
  if (kind === 'backup') return `已校验文件的导出日期为 ${beijingDate(Number(version))}，已满 30 天`
  if (kind === 'conflict') return '同一来源条目关联了多个季度'
  if (kind === 'sequel') return `${date} · 续作首集已播出`
  const episode = version.startsWith('ep:') ? ` · 第 ${version.slice(3)} 集` : ''
  return `${date} · ${EVENT_NAMES[kind]}${episode}`
}
export function eventEvidence(event: BriefEvent) {
  return `${event.sources.map(source => SOURCE_NAMES[source]).join('、')} · ${eventDetail(event)}`
}

export function mergeEvents(events: BriefEvent[]) {
  const byKey = new Map<string, BriefEvent>()
  for (const event of events) {
    if (!validEvent(event)) continue
    const key = eventKey(event)
    const old = byKey.get(key)
    byKey.set(key, old ? { ...old, sources: [...new Set([...old.sources, ...event.sources])] } : event)
  }
  return [...byKey.values()]
}

// 服务端快照正常最多缓存 5 分钟。partial 不否定已返回的明确事件；缺失不能当成停更。
export const freshSnapshot = (at: number | null, now: number) => at != null && at > 0 && at <= now + 60_000 && now - at <= 15 * 60_000

interface ScheduleBaseline {
  targets: Set<string>
  previous: Record<string, string>
  current: Map<string, string>
}

export function broadcastEvents(rows: SeasonRow[], schedule: ScheduleResult, slots?: ScheduleBaseline): BriefEvent[] {
  const { now, sources } = schedule
  const today = beijingDate(now)
  const owners = scheduleOwners(rows)
  const trusted = (source: Platform) => PLATFORMS.includes(source) && sources.some(info => info.name === SCHEDULE_NAMES[source] &&
    info.available && !info.stale && !info.reference && freshSnapshot(info.fetchedAt, now))
  const facts: BriefEvent[] = []
  const candidates = new Map<string, BriefEvent>()
  const announcement = (target: string, notice: ScheduleNotice) => {
    const { source, id, nextDate } = notice
    if (!DOMESTIC_SOURCES.includes(source) || !trusted(source) || owners.get(`${source}:${id}`)?.season.id !== target ||
        (nextDate !== null && (!validDate(nextDate) || nextDate < today))) return
    const kind = !nextDate || /暂停|停更|休播/.test(notice.note) ? 'pause' : 'change'
    facts.push({ target, kind, date: nextDate ?? today, version: nextDate ? `resume:${nextDate}` : 'open', sources: [source] })
  }
  for (const [target, notice] of schedule.notices) announcement(target, notice)
  const earliest = shiftDate(today, -6)
  for (const { date, entries } of schedule.entries) {
    if (!validDate(date)) continue
    for (const entry of entries) {
      const target = entry.row?.season.id
      if (!target || entry.provisional || entry.undated) continue
      if (entry.notice) announcement(target, entry.notice)
      const item = entry.bili ?? entry.domestic
      if (!item || item.date !== date) continue // 无具体日期、手动星期、Bangumi 周期表均不能触发
      const source = entry.bili ? 'bili' : entry.domestic!.source
      const id = entry.bili?.seasonId ?? entry.domestic?.id
      if (!trusted(source) || owners.get(`${source}:${id}`)?.season.id !== target) continue
      if (entry.bili?.delayed === true) {
        if (date >= today) facts.push({ target, kind: 'change', version: `delay:${date}`, date, sources: [source] })
        continue
      }
      const at = entry.bili?.at ?? (item.time ? Date.parse(`${date}T${item.time}:00+08:00`) : null)
      const ep = /^(?:第\s*)?0*([1-9]\d{0,5})(?:\s*[集话話期])?$/.exec(item.episode?.trim() ?? '')?.[1]
      // 同一平台、条目、集号及会员档位两次明确排期不同才算改期。不同档位及多时段不能互推。
      const slot = `${date}T${item.time}`
      if (slots?.targets.has(target) && ep && item.published === false && at && at > now && validSlot(slot)) {
        const key = JSON.stringify([target, source, id, ep, entry.domestic?.tier ?? ''])
        const previousSlot = slots.previous[key]
        if (slots.current.has(key) && slots.current.get(key) !== slot) {
          slots.current.set(key, '')
          candidates.delete(key)
        } else {
          slots.current.set(key, slot)
          if (previousSlot && previousSlot !== slot) candidates.set(key, { target, kind: 'change', date,
            version: `slot:${ep}:${slot}`, previousSlot, sources: [source] })
        }
      }
      if (item.published !== true || date > today || date < earliest || (at != null && !(at <= now))) continue
      facts.push({ target, kind: 'release', date, version: ep ? `ep:${ep}` : `day:${date}`, sources: [source] })
    }
  }
  // 同一日未给集号的实播只补充证据，不另发一条；同日连播仍保留每个明确集号。
  const events = mergeEvents([...facts, ...candidates.values()])
  const numbered = new Map(events.filter(e => e.kind === 'release' && e.version.startsWith('ep:')).map(e => [`${e.target}:${e.date}`, e]))
  return events.filter(event => {
    const match = numbered.get(`${event.target}:${event.date}`)
    if (!match || !event.version.startsWith('day:')) return true
    match.sources = [...new Set([...match.sources, ...event.sources])]
    return false
  })
}

// 只认来源目录中同上级系列、明确相邻季号的正片，且新季首集确实已播。用户分组、相似标题均不足为据。
export function sequelEvents(rows: SeasonRow[], releases: BriefEvent[]) {
  const byId = new Map(rows.map(row => [row.season.id, row]))
  return releases.flatMap(event => {
    if (event.kind !== 'release' || event.version !== 'ep:1') return []
    const row = byId.get(event.target)
    const s = row?.season
    const number = readSeasonNo(s?.sourceTitle ?? '')
    if (!s?.sourceSeriesTitle?.trim() || s.kind === 'extra' || !number || number < 2 || !s.sourceId) return []
    const previous = rows.find(({ season: p }) => p.workId === s.workId && p.kind !== 'extra' && p.source === s.source && p.sourceId &&
      p.sourceId !== s.sourceId && p.sourceSeriesTitle === s.sourceSeriesTitle && readSeasonNo(p.sourceTitle ?? '') === number - 1)
    return previous ? [{ ...event, kind: 'sequel' as const }] : []
  })
}
