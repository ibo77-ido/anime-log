import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import AssistantFollowUp from '@/components/AssistantFollowUp'
import AssistantSubscriptions from '@/components/AssistantSubscriptions'
import SeasonOverview from '@/components/SeasonOverview'
import { beijingDate, type BiliEvent } from '@/lib/updateCalendar'
import { broadcastEvents, DAY, EVENT_KINDS, eventEvidence, mergeEvents, sequelEvents, type BriefEvent } from './assistantBriefingEvents'
import { initialBriefing, isQuiet, manageMessage, matchesScope, newRule, reconcileBriefing, updateRule, validRule,
  visibleMessages, type BriefRule } from './assistantBriefing'
import { BRIEFING_KEY, briefingState, changeBriefing, parseBriefing } from './assistantBriefingStore'
import { collectBroadcasts, deliverBroadcasts, deviceEvents, selectedRows } from './assistantBriefingSources'
import type { SeasonRow } from '@/types'
import type { ScheduleResult } from './watchArrangement'

const at = (time: string, day = 23) => Date.parse(`2026-12-${day}T${time}:00+08:00`)
const now = at('12:00')
const date = beijingDate(now)
const row: SeasonRow = {
  work: { id: 'w', title: '记录甲', aliases: [], titleOriginal: null, type: 'tv', coverSeed: 'a', coverUrl: null,
    bgmId: null, biliSeasonId: null, yearSeason: null, updatedAt: now, createdAt: now, deletedAt: null, pinned: true },
  season: { id: 's', workId: 'w', order: 1, label: '第一季', watchedEps: 0, airedEps: 100, totalEps: 120, status: 'watching',
    prevStatus: null, startedAt: null, finishedAt: null, updatedAt: now, lastWatchedAt: now - DAY * 182,
    source: 'bili', sourceId: 1, sourceLinks: [{ key: 'tencent:cid', title: '记录甲' }] }, multi: false,
}
const rows = [row]
const rule: BriefRule = { ...newRule('a'), kinds: ['release', 'change', 'pause', 'resume', 'finish', 'sequel', 'conflict'] }
const device: BriefRule = { ...newRule('b'), scope: 'device', kinds: ['sync', 'backup'] }
const start = (...rules: BriefRule[]) => ({ ...initialBriefing(), rules })
const release: BriefEvent = { kind: 'release', date, target: 's', version: 'ep:1', sources: ['bili'] }
const next = { ...release, version: 'ep:2' }
const pause: BriefEvent = { kind: 'pause', target: 's', date: '2026-12-24', version: 'resume:2026-12-24', sources: ['tencent'] }
const bili: BiliEvent = { key: 'b1', cover: null, seasonId: 1, episodeId: 1, title: '甲', date, time: '10:00', at: at('10:00'),
  episode: '第 1 话', published: true, delayed: false, delayReason: '' }
const domestic = { key: 'd1', source: 'tencent' as const, id: 'cid', date, episode: '第 1 集', title: '记录甲', cover: null, pageUrl: null, published: true }
const schedule: ScheduleResult = { now, sources: ['B 站国创', '腾讯视频'].map(name => ({ name, available: true, stale: false, partial: false, fetchedAt: now })),
  entries: [{ date, entries: [{ row, key: 'a', title: '甲', bili }, { row, key: 'b', title: '甲', domestic }] }], notices: new Map() }
const idle = { error: null, running: false, lastAt: null }
const none = () => {}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('T01 授权与投影', () => {
  it('旧 on 只保留应用内在追改期、停更；off、未知、新格式损坏均关闭', () => {
    expect(parseBriefing(null, 'on').rules).toEqual([newRule('legacy')])
    for (const legacy of [null, 'off', 'true', 'ON']) expect(parseBriefing(null, legacy).rules).toEqual([])
    expect(parseBriefing('bad', 'on').rules).toEqual([])
    expect(parseBriefing(JSON.stringify(initialBriefing()), 'on').rules).toEqual([])
    expect(reconcileBriefing(initialBriefing('on'), rows, [release, pause], now).messages.map(m => m.kind)).toEqual(['pause'])
    expect(reconcileBriefing(initialBriefing('on'), [{ ...row, season: { ...row.season, status: 'wish' } }], [pause], now).messages).toEqual([])
  })

  it('白名单拒绝未知事件、进度规则、越权动作和坏时间，损坏存储不扩大范围', () => {
    expect([...rule.kinds, ...device.kinds].sort()).toEqual([...EVENT_KINDS].sort())
    for (const bad of [{ kinds: ['pending'] }, { kinds: ['sync'] }, { action: 'push' }, { frequency: 'eachView' },
      { time: '24:60' }, { weekday: 0 }, { scope: 'series', value: '' }, { scope: 'idle' }]) {
      const invalid = { ...rule, ...bad } as BriefRule
      expect(validRule(invalid)).toBeFalsy()
      expect(parseBriefing(JSON.stringify(start(invalid))).rules).toEqual([])
    }
    expect(mergeEvents([{ ...release, kind: 'pending' }, { ...release, sources: ['manual'] },
      { ...release, version: '相差 3 集' }] as unknown as BriefEvent[])).toEqual([])
  })

  it.each([0, 3, 100, null])('全开且半年无记录、已播 %s：无证据无消息，不给日报周报填空', airedEps => {
    const records = [{ ...row, season: { ...row.season, airedEps } }]
    for (const frequency of ['instant', 'daily', 'weekly'] as const) {
      const s = deviceEvents(start({ ...rule, frequency }, device), records, now, idle, false)
      const unchanged = reconcileBriefing(s, records, [], now + DAY * 10)
      expect(unchanged.messages).toEqual([])
      expect(unchanged.sent).toEqual({})
    }
    const html = renderToStaticMarkup(createElement(SeasonOverview, { rows: records, work: row.work, onClose: none, onOpenSeason: none, onSetProgress: none }))
    expect(html).toContain('已看')
    expect(html).not.toMatch(/落后|催看|相差|积压|待补|未看|超期/)
    if (airedEps === null) expect(html).not.toContain('已播 120 集')
  })

  it('同一存储迁移一次，卡片默认隐藏、最多两项、当前范围外隐藏，设置与总览同步', () => {
    const values = new Map([['anime-log-assistant-follow-up', 'on']])
    vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) })
    vi.useFakeTimers().setSystemTime(now)
    const card = (records = rows) => renderToStaticMarkup(createElement(AssistantFollowUp, { rows: records, onOpenCalendar: none, onOpenSettings: none }))
    expect(briefingState().rules).toEqual([newRule('legacy')])
    expect(values.has('anime-log-assistant-follow-up')).toBe(false)
    expect(values.has(BRIEFING_KEY)).toBe(true)
    expect(card()).toBe('')
    changeBriefing(() => reconcileBriefing(start(rule), rows, [release, next, pause], now))
    expect(card().match(/class="brief-news-row"/g)).toHaveLength(2)
    expect(card([])).toBe('')
    const html = renderToStaticMarkup(createElement(AssistantSubscriptions, { rows, onOpenCalendar: none, onOpenData: none, onOpenDoctor: none }))
    expect(html).toContain('消息中心')
    expect(html).toContain('腾讯视频')
    expect(html + card()).not.toMatch(/相差|未看|落后|积压|赶紧|还剩/)
    changeBriefing(s => updateRule(s, rule.id))
    expect(card()).toBe('')
    expect(parseBriefing(values.get(BRIEFING_KEY)!, 'on').rules).toEqual([])
  })
})

describe('T12 多来源与事件版本', () => {
  it('实播跨平台、跨规则先合并，迟到的同一证据补到原消息，连播保留不同集号', () => {
    const facts = broadcastEvents(rows, schedule)
    expect(facts).toEqual([{ ...release, sources: ['bili', 'tencent'] }])
    const s = reconcileBriefing(start(rule, { ...rule, id: 'more', scope: 'all' }), rows, [release], now)
    const later = reconcileBriefing(s, rows, [...facts, next], now + 5000)
    expect(later.messages).toHaveLength(2)
    expect(later.messages[0].postedAt).toBe(now)
    expect(eventEvidence(later.messages[0])).toContain('B 站国创、腾讯视频')
    expect(reconcileBriefing(later, rows, facts, now + 6000)).toEqual(later)
    const unnumbered = { ...schedule, entries: [{ date, entries: [schedule.entries[0].entries[0],
      { key: 'notice', title: '甲', row, domestic: { ...domestic, episode: undefined } }] }] }
    expect(broadcastEvents(rows, unnumbered)).toEqual(facts)
  })

  it('只信唯一外部身份，过期、缓存、未发布、未来、仅星期、待核对、候选均排除', () => {
    for (const flags of [{ stale: true }, { available: false }, { fetchedAt: now - DAY }, { fetchedAt: null }, { reference: true }]) {
      expect(broadcastEvents(rows, { ...schedule, sources: schedule.sources.map(source => ({ ...source, ...flags })) })).toEqual([])
    }
    const duplicate = { ...row, season: { ...row.season, id: 'copy' } }
    expect(broadcastEvents([...rows, duplicate], schedule)).toEqual([])
    const base = { row, title: '甲', key: 'fake' }
    const entries = [{ ...base, bili, provisional: true }, { ...base, bili: { ...bili, at: now + 1 } },
      { ...base, bili: { ...bili, published: false } }, { ...base, domestic: { ...domestic, id: 'other' } },
      { ...base, domestic: { ...domestic, date: undefined, weekday: 3 as const } }, { ...base, bgmId: 1 }, { ...base, local: 'confirmed' as const }]
    expect(broadcastEvents(rows, { ...schedule, entries: [{ date, entries }] })).toEqual([])
    expect(broadcastEvents(rows, { ...schedule, sources: [schedule.sources[1]] })).toEqual([{ ...release, sources: ['tencent'] }])
  })

  it('首次排期只建立基线，同源同一集同档改期给出前后时间，免费与会员档互不推断', () => {
    const read = (time: string, tier: string, previous: Record<string, string>) => {
      const current = new Map<string, string>()
      const entry = { key: 't', row, title: '甲', domestic: { ...domestic, published: false, time, tier } }
      const events = broadcastEvents(rows, { ...schedule, entries: [{ date, entries: [entry] }] }, { targets: new Set(['s']), previous, current })
      return { events, slots: Object.fromEntries(current) }
    }
    const first = read('18:00', '会员', {})
    expect(first.events).toEqual([])
    expect(read('21:00', '免费', first.slots).events).toEqual([])
    const changed = read('21:00', '会员', first.slots)
    expect(changed.events).toHaveLength(1)
    expect(eventEvidence(changed.events[0])).toContain('18:00 → 2026-12-23 21:00')
    expect(read('21:00', '会员', changed.slots).events).toEqual([])
  })

  it('真实延期与更正只显示当前版和前后依据，过期公告不进入汇总，自由文本不透传', () => {
    const delayed = { ...bili, delayed: true, delayReason: '你落后 100 集，赶紧补' }
    const facts = broadcastEvents(rows, { ...schedule, entries: [{ date, entries: [{ key: 'delay', row, title: '甲', bili: delayed }] }] })
    expect(facts.map(event => event.kind)).toEqual(['change'])
    expect(eventEvidence(facts[0])).not.toMatch(/落后|赶紧/)
    const changed = { ...pause, version: 'resume:2026-12-25', date: '2026-12-25' }
    const corrected = reconcileBriefing(reconcileBriefing(start(rule), rows, [pause], now), rows, [changed], now + 5000)
    expect(corrected.messages).toHaveLength(1)
    expect(corrected.messages[0]).toMatchObject({ ...changed, before: pause })
    expect(reconcileBriefing(corrected, rows, [pause], now + DAY * 3).messages).toEqual([])
  })

  it('只按已证实的实际复播和目录续季首播触发，不把日期到达或同名当续作', () => {
    const stopped = deliverBroadcasts(start(rule), rows, [pause], now, false)
    expect(deliverBroadcasts(stopped, rows, [], now + DAY, false).messages.map(m => m.kind)).toEqual(['pause'])
    const resumed = deliverBroadcasts(stopped, rows, [{ ...release, date: pause.date }], now + DAY, false)
    expect(resumed.messages.filter(m => m.kind === 'resume')).toHaveLength(1)
    const previous = { ...row, season: { ...row.season, id: 'first', sourceId: 21, sourceTitle: '甲第一季', sourceSeriesTitle: '甲' } }
    const current = { ...row, season: { ...row.season, sourceTitle: '甲第二季' } }
    expect(sequelEvents([previous, current], [release])).toEqual([])
    expect(sequelEvents([previous, { ...current, season: { ...current.season, sourceSeriesTitle: '甲' } }], [release])).toEqual([{ ...release, kind: 'sequel' }])
  })

  it('平台适配器实走请求和解析：只请求授权来源；单源失效不补发缓存，完结需有源证据', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('timeline')) return Response.json({ ok: true, fetchedAt: now, dates: [date], items: [bili] })
      if (url.includes('season?id=1')) return Response.json({ ok: true, seasonId: 1, finished: true, totalEps: 1, airedEps: 1 })
      throw new Error('来源暂不可用')
    })
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal
    for (const state of [start(), start(device), { ...start(rule), paused: true }, start({ ...rule, scope: 'season', value: 'other' })]) {
      expect((await collectBroadcasts(state, rows, now, signal)).events).toEqual([])
    }
    expect(fetch).not.toHaveBeenCalled()
    const result = await collectBroadcasts(start(rule), rows, now, signal)
    expect(result.limited).toBe(true)
    expect(result.events.map(m => m.kind)).toEqual(['release', 'finish'])
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(['/api/bili/season?id=1', '/api/bili/timeline', '/api/platform/schedule?source=tencent'])
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(collectBroadcasts(start(rule), rows, now, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('T12 投递与退出', () => {
  it('作品、系列、类型、置顶、在追按 ID 或明确属性过滤；删除或脱离范围立即隐藏', () => {
    for (const [scope, value] of [['season', 's'], ['series', 'w'], ['type', 'tv'], ['pinned', ''], ['watching', ''], ['all', '']] as const) {
      const scoped = { ...rule, scope, value }
      expect(matchesScope(scoped, row)).toBe(true)
      expect(selectedRows(start(scoped), rows)).toEqual(rows)
      if (value) expect(matchesScope({ ...scoped, value: 'other' }, row)).toBe(false)
      expect(visibleMessages(reconcileBriefing(start(scoped), rows, [release], now), [], now)).toEqual([])
    }
    expect(matchesScope({ ...rule, scope: 'type', value: 'movie' }, { ...row, season: { ...row.season, mediaType: 'movie' } })).toBe(true)
    expect(matchesScope(device, row)).toBe(false)
  })

  it('跨午夜静默、周日汇总和恢复前台只释放一次，不追发空摘要', () => {
    const quiet = { from: '22:00', to: '08:00' }
    expect(isQuiet(quiet, at('22:00'))).toBe(true)
    expect(isQuiet(quiet, at('07:59'))).toBe(true)
    expect(isQuiet(quiet, at('08:00'))).toBe(false)
    expect(isQuiet({ from: '10:00', to: '15:00' }, now)).toBe(true)
    const weekly = { ...rule, frequency: 'weekly' as const, time: '22:30', weekday: 7 as const }
    const queue = reconcileBriefing({ ...start(weekly), quiet }, rows, [release, next], now)
    expect(queue.messages.map(m => m.due)).toEqual([at('22:30', 27), at('22:30', 27)])
    for (const time of [at('21:59', 27), at('22:30', 27), at('07:59', 28)]) {
      expect(visibleMessages(reconcileBriefing(queue, rows, [], time), rows, time)).toEqual([])
    }
    const posted = reconcileBriefing(queue, rows, [release], at('08:00', 28))
    expect(posted.messages.map(m => m.postedAt)).toEqual([at('08:00', 28), at('08:00', 28)])
    expect(reconcileBriefing(posted, rows, [release], at('10:00', 28))).toEqual(posted)
  })

  it('日报到点才发，同日第二次事件顺延，关闭、暂停和修改范围均阻止旧队列投递', () => {
    const daily = { ...rule, frequency: 'daily' as const, time: '13:30' }
    const queue = reconcileBriefing(start(daily), rows, [release], now)
    expect(visibleMessages(queue, rows, now)).toEqual([])
    const loading = deviceEvents(queue, [], at('13:30'), idle, false)
    expect(loading.messages).toEqual(queue.messages)
    expect(loading.conflicts).toBeUndefined()
    const edited = updateRule(queue, rule.id, { ...daily, time: '15:00' })
    expect(edited.messages[0].due).toBe(at('15:00'))
    const posted = reconcileBriefing(queue, rows, [], at('13:30'))
    const more = reconcileBriefing(posted, rows, [next], at('14:00'))
    expect(visibleMessages(more, rows, at('14:00'))).toHaveLength(1)
    expect(more.messages[1].due).toBe(at('13:30', 24))
    expect(visibleMessages(reconcileBriefing(more, rows, [], at('13:30', 24)), rows, at('13:30', 24))).toHaveLength(2)
    for (const state of [{ ...queue, paused: true }, updateRule(queue, rule.id), updateRule(queue, rule.id, { ...daily, enabled: false }),
      updateRule(queue, rule.id, { ...daily, scope: 'season', value: 'other' })]) {
      expect(visibleMessages(reconcileBriefing(state, rows, [release, next], at('14:00')), rows, at('14:00'))).toEqual([])
    }
    expect(visibleMessages({ ...posted, paused: true }, rows, at('14:00'))).toEqual([])
  })

  it('稍后查看、忽略、按对象与类型停用、清空及取消重开不靠未读重发', () => {
    const s = reconcileBriefing(start(rule), rows, [release], now)
    const later = manageMessage(s, s.messages[0], 'later', now)
    expect(visibleMessages(later, rows, now)).toEqual([])
    expect(visibleMessages(later, rows, now, true)).toHaveLength(1)
    expect(visibleMessages(later, rows, now + 3600_000)).toHaveLength(1)
    const muted = manageMessage(s, s.messages[0], 'mute', now)
    expect(reconcileBriefing(muted, rows, [next, pause], now).messages.map(m => m.kind)).toEqual(['pause'])
    for (const state of [manageMessage(s, s.messages[0], 'ignore', now), { ...s, messages: [] }, updateRule(updateRule(s, rule.id), rule.id, rule)]) {
      const afterReload = parseBriefing(JSON.stringify(state))
      expect(reconcileBriefing(afterReload, rows, [release, next], now).messages.map(m => m.version)).toEqual(['ep:2'])
    }
  })

  it('同步必须已设置且有实际失败；重试期间不重复，不保存原始错误，恢复后可再报告', () => {
    const failure = { ...idle, error: 'private-key 模拟故障' }
    expect(deviceEvents(start(device), rows, now, failure, false).messages).toEqual([])
    expect(deviceEvents(start(rule), rows, now, failure, true).messages).toEqual([])
    const s = deviceEvents(start(device), rows, now, failure, true)
    expect(s.messages.map(m => m.kind)).toEqual(['sync'])
    expect(JSON.stringify(s)).not.toContain('private-key')
    const retry = deviceEvents(s, rows, now + 1, { ...idle, running: true }, true)
    expect(deviceEvents(retry, rows, now + 2, failure, true).messages).toEqual(s.messages)
    const recovered = deviceEvents(s, rows, now + 3, { ...idle, lastAt: now + 2 }, true)
    expect(recovered.messages).toEqual([])
    expect(deviceEvents(recovered, rows, now + 4, failure, true).messages[0].version).not.toBe(s.messages[0].version)
  })

  it('只报新冲突和确有校验时间的文件维护；解决冲突撤下消息，不把没同步或点击导出当异常', () => {
    const duplicate = { ...row, season: { ...row.season, id: 's2', sourceLinks: [] } }
    const conflict = [...rows, duplicate]
    const initial = deviceEvents(start(rule, device), conflict, now, idle, false)
    expect(initial.messages).toEqual([])
    const baseline = deviceEvents(initial, rows, now, idle, false)
    expect(deviceEvents({ ...baseline, backupAt: now - 29 * DAY }, rows, now, idle, false).messages).toEqual([])
    const alerts = deviceEvents({ ...baseline, backupAt: now - 30 * DAY }, conflict, now, idle, false)
    expect(alerts.messages.map(m => m.kind).sort()).toEqual(['backup', 'conflict'])
    expect(deviceEvents(alerts, rows, now + 1, idle, false).messages.map(m => m.kind)).toEqual(['backup'])
  })
})
