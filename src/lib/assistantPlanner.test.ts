import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { createWork, db } from '@/db'
import { isPlannerRequest, plannerDiff, revisePlanner, usedMinutes } from './assistantPlanner'
import { plannerLibrary } from './assistantPlannerData'
import type { MediaType, SeasonRow } from '@/types'

const now = Date.parse('2026-12-23T16:00:00+08:00') // 周三
const library = (rows: SeasonRow[], ids: string[] = []) => plannerLibrary(rows, new Set(ids), now)
const row = async (title = '旅行', type: MediaType = 'tv', airedEps: number | null = 40): Promise<SeasonRow> => ({
  ...await createWork({ title, type, totalEps: 48, airedEps, status: 'watching' }), multi: false,
})
const dates = (request: string) => revisePlanner(null, request, library([])).days.map(d => d.date)

describe('T11 · 自由日期与对话', () => {
  it('覆盖指定日、周末两天、跨周、跨年和整月', () => {
    expect(dates('帮我安排周末两天')).toEqual(['2026-12-26', '2026-12-27'])
    expect(dates('下周五只排一集')).toEqual(['2027-01-01'])
    expect(dates('明天和后天')).toEqual(['2026-12-24', '2026-12-25'])
    expect(dates('周六到下周一')).toEqual(['2026-12-26', '2026-12-27', '2026-12-28'])
    expect(dates('12月31日到1月2日')).toEqual(['2026-12-31', '2027-01-01', '2027-01-02'])
    expect(dates('2026-12-30 至 2027-01-02')).toHaveLength(4)
    expect(dates('安排下个月')).toHaveLength(31)
    expect(dates('本月按平时节奏能看多少')).toHaveLength(31)
    expect(dates('下周')).toHaveLength(7)
    expect(() => dates('2027-02-29')).toThrow()
  })
  it('分清月计划查询与安排，追问不需要再说“安排”', () => {
    for (const text of ['看看我的月计划', '把乙加入本月计划', '提醒我追番', '明天有哪些更新', '今天看了两集']) expect(isPlannerRequest(text)).toBe(false)
    for (const text of ['周末帮我安排', '接下来一周平日有1小时，周末2小时，优先月计划', '锁定周日', '周三不看，周五只留一集，先别动其他天', '这些全部看完大约要多久']) expect(isPlannerRequest(text)).toBe(true)
  })

  it('多轮改条件只显示点名日的差异，不顺延、不改原稿与番库', async () => {
    const a = await row('季甲'), b = await row('季乙')
    const data = library([a, b], [b.season.id])
    const initial = revisePlanner(null, '接下来一周平日有 1 小时，周末 2 小时，优先月计划', data)
    expect(initial.days.map(d => d.budget)).toEqual([60, 60, 60, 120, 120, 60, 60])
    expect(initial.days.flatMap(d => d.items)).toHaveLength(0)
    const filled = revisePlanner(initial, '每集按二十分钟估算', data)
    expect(filled.days[0].items[0].seasonId).toBe(b.season.id)
    const changed = revisePlanner(filled, '周三不看，周五只留一集，先别动其他天', data)
    expect(plannerDiff(filled, changed).changes.map(c => c.date)).toEqual(['2026-12-23', '2026-12-25'])
    expect(changed.days[0].items).toEqual([])
    expect(changed.days[2].items).toEqual(filled.days[2].items.slice(0, 1))
    expect(usedMinutes(filled.days[0])).toBe(60)
    expect(await db.logs.count()).toBe(0)
    expect(await db.monthPlans.count()).toBe(0)
    expect((await db.seasons.get(b.season.id))?.watchedEps).toBe(0)
  })
})

describe('T11 · 时长和边界', () => {
  it('只接受带单位的分集时长，向上取整；未知、冲突、未播不按猜测安排', async () => {
    const tv = await row('季甲')
    const episodes = [
      { no: 1, title: '甲', durationSeconds: 601 },
      { no: 1, title: '重复来源', durationMinutes: 11 },
      { no: 2, title: '乙', duration: 10 },
      { no: 3, title: '丙', durationMs: 120000, publishedAt: now + 3000 },
    ]
    tv.season.episodes = episodes
    const data = library([tv, tv, await row('无上限', 'tv', null)])
    expect(data.candidates).toHaveLength(1)
    expect(data.candidates[0].last).toBe(2)
    const short = revisePlanner(null, '今天只有10分钟，帮我安排', data)
    expect(short.days[0].items).toEqual([])
    const more = revisePlanner(short, '改成半小时，每集按15分钟', data)
    expect(more.days[0].items.map(i => [i.no, i.minutes, i.estimated])).toEqual([[1, 11, false], [2, 15, true]])
    expect(usedMinutes(more.days[0])).toBe(26)
  })

  it('电影、短篇和番外不套剧集均值，确认已播的正片可排，重复来源不叠加', async () => {
    const movie = await row('电影', 'movie', 2), sp = await row('小剧场', 'short', 1), ova = await row('番外', 'ova', 1)
    const other = await row('另一来源', 'short', 1)
    sp.season.sourceId = 91
    other.season.sourceLinks = [{ key: 'bili:91', title: '小剧场' }]
    const data = library([movie, sp, ova, other])
    const initial = revisePlanner(null, '安排周末，每天1.5小时，每集估20分钟', data)
    expect(initial.days.map(usedMinutes)).toEqual([0, 0])
    const timed = revisePlanner(initial, '短篇每集8分钟，电影90分钟，番外10分钟', data)
    expect(timed.days.flatMap(d => d.items.map(i => i.kind)).sort()).toEqual(['extra', 'movie', 'short'])
    expect(timed.days.every(d => usedMinutes(d) <= 90)).toBe(true)
  })

  it('锁定日不改，按新进度只重排可变日期，取消可直接回原稿', async () => {
    const a = await row()
    const data = library([a])
    const prev = revisePlanner(null, '从今天到周日，每天60分钟，每集20分钟', data)
    const lock = revisePlanner(prev, '锁定周六', data)
    expect(lock.days[3].locked).toBe(true)
    expect(plannerDiff(prev, lock).changes).toHaveLength(1)
    const snapshot = structuredClone(lock)
    const current = library([{ ...a, season: { ...a.season, watchedEps: 2 } }])
    const next = revisePlanner(lock, '每天改成一个半小时，保留已锁定日，重排剩余日期', current)
    expect(next.days[3]).toEqual(lock.days[3])
    const all = next.days.flatMap(d => d.items.map(i => i.no))
    expect(all).toEqual([...new Set(all)].sort((a, b) => a - b))
    expect(all[0]).toBe(3)
    expect(lock).toEqual(snapshot)
    const free = revisePlanner(next, '解锁周六', current)
    expect(free.days[3].locked).toBe(false)
    expect(revisePlanner(free, '2026-12-26可用10分钟', current).days[3].items).toHaveLength(0)
  })

  it('局部预算、有效日期、优先与总集数条件彼此独立', async () => {
    const a = await row('甲'), b = await row('乙')
    b.season.totalEps = 12
    b.work.origin = 'cn'
    const data = library([a, b])
    const original = revisePlanner(null, '安排一周，每天30分钟，每集15分钟', data)
    const next = revisePlanner(original, '国产优先，周五空着，超过20集的先不排', data)
    expect(next.days[2].rest).toBe(true)
    expect(next.days[0].items.map(i => i.seasonId)).toEqual([b.season.id, b.season.id])
    expect(dates('2026-12-26')).toEqual(['2026-12-26'])
    expect(dates('今天只有1.5小时')).toEqual(['2026-12-23'])
  })
})

it('指定一天改成 30 分钟不缩短周范围，同时锁定并换组可保留原日', async () => {
  const data = library([await row('甲'), await row('乙')])
  const initial = revisePlanner(null, '下周每天60分钟，每集按20分钟', data)
  const smaller = revisePlanner(initial, '周五改成30分钟', data)
  expect(smaller.days).toHaveLength(7)
  expect(smaller.days[4].budget).toBe(30)
  expect(plannerDiff(initial, smaller).changes).toHaveLength(1)
  const next = revisePlanner(smaller, '锁定周五，换一组', data)
  expect(next.days[4]).toEqual({ ...smaller.days[4], locked: true })
  expect(next.days[0].items[0].seasonId).not.toBe(smaller.days[0].items[0].seasonId)
})

it('按需估算：按日净推进，月精度、重置、撤销抵消不计活跃，不混入未知分钟', async () => {
  const { plannerCapacity, plannerPace } = await import('./assistantPlannerCapacity')
  const a = await row('甲', 'tv', 4)
  const data = library([a, await row('短', 'short', 1)])
  const draft = revisePlanner(null, '周末每天50分钟，每集20分钟', data)
  const log = (days: number) => ({ at: now - 86400000 * days, seasonId: a.season.id, id: String(days), fromEp: 0, toEp: 1, source: 'tap' as const })
  const result = plannerCapacity(draft, data, [log(1), { ...log(2), datePrecision: 'month' }, { ...log(3), source: 'reset' },
    log(4), { ...log(4), id: 'undo', at: log(4).at + 100, fromEp: 1, toEp: 0 }])
  expect(result).toMatchObject({ minutes: 80, estimated: 4, unknown: 1, confirmed: 0, range: [4, 4], usual: null, pace: { active: 1 } })
  expect(plannerPace([1, 8, 15, 22].map((day, i) => ({ ...log(day), seasonId: `tv-${i}` })), now)).toMatchObject({ sufficient: true, net: 4, active: 4 })
})

it('仅明确保存时写独立草稿，恢复锁定项，拒绝过期覆盖、损坏存档与超预算', async () => {
  const { readPlannerDraft, savePlannerDraft } = await import('./assistantPlannerStorage')
  let stored: string | null = null
  const storage = { getItem: (): string | null => stored, setItem: (_: string, value: string) => { stored = value }, removeItem: () => { stored = null } }
  const data = library([await row('不可持久化的标题')])
  const first = revisePlanner(null, '周末每天40分钟，每集20分钟', data)
  const locked = revisePlanner(first, '锁定周日', data)
  expect(readPlannerDraft(storage)).toEqual({ draft: null, raw: null })
  savePlannerDraft(locked, null, storage)
  const saved = readPlannerDraft(storage)
  expect(saved.draft).toEqual(locked)
  expect(saved.raw).not.toContain('不可持久化的标题')
  const edit = revisePlanner(locked, '周六休息', data)
  expect(readPlannerDraft(storage).draft).toEqual(locked)
  expect(() => savePlannerDraft(edit, null, storage)).toThrow(/变化/)
  savePlannerDraft(edit, saved.raw, storage)
  const other = readPlannerDraft(storage)
  expect(other.draft).toEqual(edit)
  locked.days[0].budget = 1
  expect(() => savePlannerDraft(locked, other.raw, storage)).toThrow(/冲突/)
  savePlannerDraft(null, other.raw, storage)
  expect(storage.getItem()).toBeNull()
  stored = '{wrong'
  expect(readPlannerDraft(storage).draft).toBeNull()
})

it('追问短句、偏好优先级与主动局部重排：明确条件覆盖偏好；取消和只读分析保留锁定日', async () => {
  for (const text of ['按20分钟估算', '只重排周五', '帮我安排下周', '周五改成30分钟', '恢复草稿']) expect(isPlannerRequest(text)).toBe(true)
  const a = await row('已有时长'), b = await row('普通剧集')
  const episodes = [{ no: 1, title: '第1集', airDate: '2026-12-23', durationMinutes: 35 },
    { no: 2, title: '重复', durationMinutes: 22 }, { no: 2, title: '冲突', durationMinutes: 44 }]
  a.season.episodes = episodes
  const data = library([b, a])
  const draft = revisePlanner(null, '下周每天40分钟，优先今日更新', data, ['工作日有60分钟', '每集30分钟'])
  expect(draft.days[0]).toMatchObject({ budget: 40, items: [{ seasonId: a.season.id, minutes: 35, estimated: false }] })
  expect(draft.days[1].items[0]).toMatchObject({ minutes: 30, estimated: true })
  const adjusted = revisePlanner(draft, '按20分钟估算', data)
  expect(adjusted.days[1].items[0].minutes).toBe(20)
  const locked = revisePlanner(adjusted, '锁定周六', data)
  const partial = revisePlanner(locked, '只重排周五', library([b]))
  expect(plannerDiff(locked, partial).changes.map(c => c.date)).toEqual([locked.days[4].date])
  expect(revisePlanner(locked, '取消重排', library([b]))).toEqual(locked)
  expect(dates('从周五开始连续三天')).toEqual(['2026-12-25', '2026-12-26', '2026-12-27'])
})
