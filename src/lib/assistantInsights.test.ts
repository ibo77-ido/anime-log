import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { bgmCache } from '@/lib/bgmCache'
import { queryInsights, type InsightResult } from '@/lib/assistantInsights'
import { insightCsv } from '@/lib/assistantInsightsExport'
import { safeEpisodes } from '@/lib/assistantInsightsAdvice'
import { activeRows, pageRange, validList } from '@/lib/assistantReferences'
import { buildReview, reviewMonth } from '@/lib/review'
import { monthEpisodes, netEpisodes } from '@/lib/stats'
import { POOL_KEY } from '@/lib/watchPlanner'
import type { ProgressLog, Season, SeasonRow, Work } from '@/types'

const clock = new Date(2026, 11, 15, 14)
function row(i: number, season: Partial<Season> = {}, work: Partial<Work> = {}): SeasonRow {
  const w: Work = { id: `w${i}`, title: `作品${i}`, aliases: [], titleOriginal: null, type: 'tv', origin: 'cn', coverUrl: null,
    coverSeed: 'x', biliSeasonId: null, bgmId: null, pinned: false, deletedAt: null, yearSeason: '2024年4月', createdAt: i, updatedAt: 1, ...work }
  return { work: w, multi: false, season: { id: `s${i}`, workId: w.id, label: '第一季', order: 1, totalEps: 10, airedEps: 10,
    watchedEps: 1, status: 'watching', prevStatus: null, startedAt: null, lastWatchedAt: null, finishedAt: null, updatedAt: 1, ...season } }
}
const seven = () => Array.from({ length: 7 }, (_, i) => row(i + 1))
async function ask(q: string, rows: SeasonRow[], prev?: InsightResult, prefs: string[] = [], works = new Set(rows.map(r => r.work.id)).size) {
  const result = await queryInsights(q, rows, prev, prefs, works)
  expect(result, `未接管：${q}`).not.toBeNull()
  return result!
}

beforeEach(async () => {
  vi.setSystemTime(clock)
  await Promise.all([db.monthPlans.clear(), db.logs.clear(), bgmCache.subjects.clear()])
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('T03 · 全量计算先于截取', () => {
  it('千季末位、空作品、删除、同名跨季、重复输入、未知来源、稳定翻页', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => row(i, { watchedEps: i % 10 }))
    rows[999] = row(999, { totalEps: 90, airedEps: 90, watchedEps: 2, order: 2, label: '第二季' }, { id: 'w0', title: '作品0' })
    rows[997].season.airedEps = null
    rows[998].season.sourceLinks = [{ key: 'bgm:3', title: '第二个来源' }]
    rows.push(row(1000, {}, { deletedAt: 1 }), rows[999])
    const result = await ask('全库按已播未看从多到少列出', rows, undefined, [], 1001)
    expect(result).toMatchObject({ checked: 1000, matched: 1000, workCount: 1001, stats: { works: 999, pendingUnknown: 1, pending: 5584 } })
    expect(result.ids.slice(0, 6)).toEqual(['s999', 's0', 's10', 's20', 's30', 's40'])
    expect(result.ids.at(-1)).toBe('s997')
    expect(pageRange(result)).toEqual({ start: 0, end: 5 })
    const end = await ask('最后一页', [...rows].reverse(), JSON.parse(JSON.stringify(result)), [], 1001)
    expect(pageRange(end)).toEqual({ start: 995, end: 1000 })
    expect(end.ids).toEqual(result.ids)
    const top = await ask('全库按已播未看降序前3名', rows)
    expect(top.ids).toEqual(['s999', 's0', 's10'])
    expect(top.matched).toBe(1000)
    expect(JSON.stringify(top)).not.toContain('作品0')
    expect((await ask('全库筛选无来源', rows)).matched).toBe(999)
    expect((await ask('全库按来源分组', rows)).stats.groups).toEqual([['未知', 999], ['Bangumi', 1]])
  })
  it('交集、排除、来源区间、年份区间、标签与进度分别判定未知', async () => {
    const rows = [row(1, { sourceId: 1, source: 'bili', watchedEps: 3 }), row(2, { watchedEps: 3 }),
      row(3, { sourceId: 3, source: 'bili', watchedEps: 7 }), row(4, { sourceId: 4, source: 'bili', status: 'dropped' }),
      row(5, { sourceLinks: [{ key: 'bili:5', title: '分篇', start: 1, end: 2 }], watchedEps: 4 }),
      row(6, { sourceId: 6, source: 'bili', watchedEps: 4, sourceYear: '2020' }), row(7, {}, { origin: 'jp' })]
    const result = await ask('全库筛选2023到2025年B站的国产TV，排除弃番，已看2到5集，按进度降序', rows)
    expect(result.ids).toEqual(['s1'])
    expect(result.unknown).toBe(2)
    expect((await ask('全库只看进度30%到40%的国漫', rows)).ids).toEqual(['s1', 's2', 's5', 's6'])
    expect((await ask('全库找治愈题材', rows)).unknown).toBe(7)
  })
})

it('没看完默认排除弃番，明确查询弃番时仍可找出', async () => {
  const rows = [row(1, { status: 'dropped' }), row(2, { status: 'wish' }), row(3, { status: 'done' })]
  expect((await ask('全库找没看完的', rows)).ids).toEqual(['s2'])
  expect((await ask('全库找没看完的弃番', rows)).ids).toEqual(['s1'])
})

describe('T05 · 保留原顺序的只读引用', () => {
  it.each(['只看第二部', '导出第二项的统计', '统计本页'])('没有上次结果时“%s”必须重选，不能回退到当前列表', async q => {
    const result = await ask(q, seven())
    expect(result).toMatchObject({ mode: 'clarify', ids: [], selectedIds: [], checked: 0 })
    expect(result.message).toContain('重新选择')
    expect(result.exportPreview).not.toBe(true)
  })
  it('§6A 四轮、跨历史、翻页、替换、除外、剩下', async () => {
    const rows = [...seven(), row(8, { totalEps: 14, airedEps: 14 }), row(9, { airedEps: null }), row(10, { totalEps: null, airedEps: null }),
      row(11, { watchedEps: 5, airedEps: 5 }), row(12, { status: 'done', watchedEps: 10 }), row(13, {}, { origin: 'jp' })]
    const full = await ask('全库找已完结但我没看完的国漫', rows)
    expect(full).toMatchObject({ matched: 8, unknown: 2 })
    const list = await ask('只保留10集以内的', rows, full)
    expect(list.ids).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7'])
    const three = await ask('前三个加月计划', rows, list)
    expect(three).toMatchObject({ selectedIds: ['s1', 's2', 's3'], intent: 'month' })
    const swap = await ask('第二个换成第四个', [...rows].reverse(), JSON.parse(JSON.stringify(three)))
    expect(swap.selectedIds).toEqual(['s1', 's3', 's4'])
    expect(swap.message).toContain('作品4')
    expect(swap.ids).toEqual(list.ids)
    const page = await ask('下一页', rows, swap)
    expect(page.page).toBe(1)
    expect((await ask('剩下的', rows, page)).selectedIds).toEqual(['s2', 's5', 's6', 's7'])
    expect((await ask('打开第六个', rows, page))).toMatchObject({ selectedIds: ['s6'], intent: 'open' })
    expect((await ask('除第一个外全部', rows, page)).selectedIds).toEqual(list.ids.slice(1))
    expect((await ask('第二和第四项加入想看', rows, page))).toMatchObject({ selectedIds: ['s2', 's4'], intent: 'wish' })
    expect(three.selectedIds).toEqual(['s1', 's2', 's3'])
    expect(await db.monthPlans.count()).toBe(0)
  })
  it('空集、越界和歧义不能交接写入或扩大范围', async () => {
    const rows = seven(), list = await ask('全库列出国漫', rows)
    const none = await ask('只保留3集以内的', rows, list)
    expect(none.ids).toEqual([])
    expect((await ask('只保留10集以内的', rows, none)).ids).toEqual([])
    const chosen = await ask('前三', rows, list)
    for (const q of ['第0项加月计划', '第八项加月计划', '全部加月计划', '第一个换成第十个']) {
      const result = await ask(q, rows, chosen)
      expect(result.intent).toBeUndefined()
      expect(result.selectedIds).toEqual(chosen.selectedIds)
    }
    expect((await ask('已选中加月计划', rows, list)).intent).toBeUndefined()
    expect((await ask('第二个加月计划', rows)).intent).toBeUndefined()
  })
  it('版本过期、ID 归属/来源/顺序/进度变动均不能借旧编号', async () => {
    const rows = seven(), list = await ask('全库列出', rows)
    for (const changed of [rows.slice(1), [...rows, row(8)], [row(1, { watchedEps: 3 }), ...rows.slice(1)],
      [row(1, { sourceId: 8 }), ...rows.slice(1)], [row(1, {}, { id: 'new' }), ...rows.slice(1)]]) {
      expect((await ask('第一项加月计划', changed, list))).toMatchObject({ mode: 'clarify', ids: [], selectedIds: [] })
      expect(insightCsv(list, changed, false)).toBeNull()
    }
    expect(validList({ ...list, ids: [...list.ids].reverse() }, activeRows(rows))).toBe(false)
    expect((await ask('第二项加月计划', rows, { ...list, ref: { ...list.ref, version: 0 as 1 } })).intent).toBeUndefined()
  })
})

describe('日历与证据边界', () => {
  it('D2 · 孤立的旧 undo 不是观看，不能凭最后观看时间重新命中', async () => {
    const logs: ProgressLog[] = [{ id: 'u', seasonId: 's1', at: +clock, fromEp: 0, toEp: 3, source: 'undo' }]
    await db.logs.bulkPut(logs)
    const result = await ask('本月看了几集', [row(1, { lastWatchedAt: +clock })])
    expect({
      month: monthEpisodes(logs, clock),
      days: netEpisodes(logs, -Infinity, Infinity).days.size,
      review: reviewMonth(logs, null, clock).total,
      activeDays: buildReview(logs, [], [], clock)[1].activeDays,
      ids: result.ids, net: result.stats.net,
    }).toEqual({ month: 0, days: 0, review: 0, activeDays: 0, ids: [], net: 0 })
  })

  it('D2 · 跨月先消解同季旧 undo，普通反向调集仍按各自观看月结算', async () => {
    const start = +new Date(2026, 11, 1)
    const up: ProgressLog = { id: 'a', seasonId: 's1', at: +clock, watchedAt: start - 1, fromEp: 0, toEp: 3, source: 'tap' }
    const down: ProgressLog = { id: 'b', seasonId: 's1', at: +clock + 1, watchedAt: start, fromEp: 3, toEp: 0, source: 'undo' }
    const logs: ProgressLog[] = [down, up, { ...up, id: 'c', seasonId: 's2' }, { ...down, id: 'd', seasonId: 's2', source: 'tap' }]
    await db.logs.bulkPut(logs)
    const rows = [row(1), row(2)]
    expect(reviewMonth(logs, '2026-11').total).toBe(3)
    expect(monthEpisodes(logs, new Date(start - 1))).toBe(3)
    expect(await ask('上月看了几集', rows)).toMatchObject({ ids: ['s2'], stats: { net: 3 } })
    expect(monthEpisodes(logs, clock)).toBe(0)
    expect(await ask('本月看了几集', rows)).toMatchObject({ ids: [], stats: { net: 0 } })
    expect(await ask('今年看了几集', rows)).toMatchObject({ ids: [], stats: { net: 0 } })
  })

  it('月计划按北京时间，观看按本地日历，净推进优先观看日，精度不足不冒充 1 日', async () => {
    const rows = seven()
    const log = (i: number, overrides: Partial<ProgressLog>): ProgressLog => ({ id: `l${i}`, seasonId: `s${i}`,
      at: +clock, watchedAt: +new Date(2026, 11, 14, 12), fromEp: 0, toEp: 3, source: 'tap', ...overrides })
    await db.logs.bulkPut([log(1, {}), log(2, { source: 'fix' }), log(3, { source: 'reset' }), log(4, { watchedAt: null }),
      log(5, { watchedAt: +new Date(2026, 11, 1, 12), datePrecision: 'month' }), log(6, { watchedAt: +new Date(2026, 10, 30, 12) }),
      log(7, { source: 'backfill' }), log(8, { at: +clock + 5, seasonId: 's7', fromEp: 3, toEp: 0, source: 'undo' })])
    const yesterday = await ask('全库昨天看了多少集', rows)
    expect(yesterday.ids).toEqual(['s1'])
    expect(yesterday.stats.net).toBe(3)
    expect(yesterday.unknown).toBe(1)
    const month = await ask('本月看了几集', rows)
    expect(month.ids).toEqual(['s1', 's4', 's5'])
    expect(month.stats.net).toBe(9)
    await db.logs.update('l1', { toEp: 2 })
    expect((await ask('第一个加入月计划', rows, yesterday)).intent).toBeUndefined()
    vi.setSystemTime(new Date('2026-12-31T16:30:00Z'))
    await db.monthPlans.bulkPut([{ month: '2027-01', seasonId: 's1' }, { month: '2026-12', seasonId: 's2' }])
    const plan = await ask('本月计划里有哪些国漫', rows)
    expect(plan.ids).toEqual(['s1'])
    expect(plan.query.month).toBe('2027-01')
    await db.monthPlans.delete(['2027-01', 's1'])
    expect((await ask('打开第一项', rows, plan)).intent).toBeUndefined()
  })
  it('整季缓存可信，分篇与一源多季不顶替，分集/简介不进入引用', async () => {
    const rows = [row(1, { source: 'bgm', sourceId: 1 }), row(2, { sourceLinks: [{ key: 'bgm:1', title: '分篇', start: 2, end: 3 }] }),
      row(3, { sourceId: 3, source: 'bgm' }), row(4, { sourceId: 3, source: 'bgm' })]
    for (const id of [1, 3]) await bgmCache.subjects.put({ id, fetchedAt: +clock, subject: { id, tags: ['奇幻', '治愈'], title: '未确认标题',
      cover: null, summary: '结局不能泄露', platform: null, date: null, collection: null, score: null, rank: null, totalEps: 10, airedEps: 10, episodes: [] } })
    const list = await ask('筛出适合下饭的国漫', rows)
    expect(list.ids).toEqual(['s1'])
    expect(list.unknown).toBe(3)
    expect(JSON.stringify(list)).not.toMatch(/结局不能泄露|未确认标题/)
  })
  it('主动查 30 天未看与未知已播，不能捏造记录或默认为零', async () => {
    const rows = [row(1, { lastWatchedAt: +new Date(2026, 10, 4), airedEps: null }), row(2, { lastWatchedAt: +clock }), row(3)]
    const older = await ask('哪些30天没看过', rows)
    expect(older.ids).toEqual(['s1'])
    expect(older.unknown).toBe(1)
    const unknown = await ask('全库哪些已播未知', rows)
    expect(unknown.ids).toEqual(['s1'])
    expect((await ask('全库按已播未看排序', [rows[0]])).message).toContain('已播未看集数未知')
  })
})

describe('§9.2 · 不改写记录的建议', () => {
  it('范围内问哪部适合今晚，再看第二部只引用上次的排序，不扩大到全库', async () => {
    const rows = [row(3), row(1), row(7)]
    const pick = await queryInsights('哪部适合今晚？', rows, undefined, [], 3, '已选')
    expect(pick).toMatchObject({ mode: 'recommend', checked: 3, matched: 3, ref: { from: '已选' } })
    expect(pick!.ids).toHaveLength(2)
    const next = await ask('只看第二部', [...rows].reverse(), pick!)
    expect(next.ids).toEqual([pick!.ids[1]])
    expect(next.intent).toBeUndefined()
    expect((await ask('只看第二部', rows, next)).message).toContain('编号不在')
    expect((await ask('哪部适合今晚', [])).ids).toEqual([])
    const summary = await queryInsights('有哪些在追的', rows, undefined, [], 3, '已选')
    expect(summary?.message).toContain('检查 3 季')
    expect(summary?.message).not.toContain('番库共')
    expect(await db.logs.count()).toBe(0)
    expect(await db.monthPlans.count()).toBe(0)
  })
  it('优先本次要求，按精确 ID 隔离同名反馈，删除偏好不从上次复活', async () => {
    const rows = [row(1, { status: 'wish' }, { title: '同名', origin: 'jp' }), row(10, { status: 'wish' }, { title: '同名', origin: 'jp' }),
      row(3, { status: 'wish' }), row(4, { status: 'done' }), row(5, { status: 'dropped' })]
    const pick = await ask('从想看里推荐一部', rows, undefined, ['优先国漫'])
    expect(pick.ids).toEqual(['s3'])
    expect(pick.explanations?.[0].reason).toContain('国产')
    const changed = await ask('换一批', rows, pick, ['不感兴趣:s1'])
    expect(changed.ids).toEqual(['s10'])
    expect(changed.explanations?.[0].reason).not.toContain('符合偏好')
    const req = await ask('只推荐一部日漫', rows, undefined, ['优先国漫', '看过了:s10'])
    expect(req.ids).toEqual(['s1'])
    expect(await db.logs.count()).toBe(0)
  })
  it('读取本地卡池，排除原生已抽项/屏蔽项，跨回合抽尽不重抽且不扩大范围', async () => {
    const rows = seven()
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === POOL_KEY ?
      JSON.stringify({ selected: ['season:s1', 'season:s2', 'season:s3', 'season:s4'], drawn: ['season:s2'] }) : '["season:s4"]' })
    const first = await ask('从卡池里抽一张', rows)
    const next = await ask('再抽一张', rows, first)
    expect([...first.ids, ...next.ids].sort()).toEqual(['s1', 's3'])
    expect((await ask('再抽一张', rows, next)).ids).toEqual([])
  })
  it('没有时长证据不抽，限定分钟时只接受明确估算且区分单集/整季', async () => {
    const rows = [row(1, { status: 'wish', watchedEps: 0, totalEps: 2, airedEps: 2 }), row(2, { status: 'wish', watchedEps: 0 })]
    const draw = await ask('想看里抽一部今晚能看完的，别重复', rows)
    expect(draw.ids).toEqual([])
    expect(draw.unknown).toBe(2)
    expect((await ask('40分钟内从想看里抽一部能看完的', rows)).ids).toEqual([])
    const estimated = await ask('按每集20分钟估算，40分钟内从想看里抽一部能看完的', rows)
    expect(estimated.ids).toEqual(['s1'])
    expect(estimated.notes.join('')).toContain('估算')
  })
  it('比较明确的两季，遇同名多季不猜；相邻正传不能用番外代替', async () => {
    const rows = [row(1, {}, { title: '甲' }), row(2, {}, { title: '乙' })]
    const comparison = await ask('比较《甲》和《乙》', rows)
    expect(comparison.mode).toBe('compare')
    expect(comparison.ids).toEqual(['s1', 's2'])
    expect(comparison.explanations?.[0].facts).toContain('时长未知')
    const list = await ask('全库列出', rows)
    expect((await ask('第一个和第二个哪个更适合现在', rows, list)).mode).toBe('compare')
    rows.push(row(3, { kind: 'extra', order: 2, label: '番外' }, { title: '甲', id: 'w1' }))
    expect((await ask('只回顾《甲》看过的部分', rows)).mode).toBe('clarify')
    const base = await ask('全库列出', rows)
    expect((await ask('第一项的下一季', rows, base)).mode).toBe('clarify')
  })
  it('第八集中途最多回顾前七；没有可靠序号时不显示标题', async () => {
    const episodes = Array.from({ length: 9 }, (_, i) => ({ no: i + 1, title: i < 7 ? '已确认分集' : '后续情节' }))
    const sample = row(1, { episodes, watchedEps: 8, resume: { episode: 8, seconds: 95 } })
    const result = await ask('只回顾我看过的部分', [sample])
    expect(result.message).toContain('前 7 集')
    expect(result.message).toContain('1:35')
    expect(safeEpisodes(sample)).toHaveLength(7)
    expect(JSON.stringify(result)).not.toMatch(/后续情节|已确认分集/)
    expect(insightCsv(result, [sample], false)).toBeNull()
    sample.season.epNoNative = true
    expect(safeEpisodes(sample)).toEqual([])
  })
})

it('导出仅交接预览、保留全局编号并防止 CSV 公式执行', async () => {
  const rows = seven()
  rows[5].work.title = '=1+2,危险"标题'
  const result = await ask('全库列出', rows)
  const selected = await ask('第六项', rows, result)
  const preview = await ask('导出已选', rows, selected)
  expect(preview.exportPreview).toBe(true)
  const csv = insightCsv(preview, rows, true)!
  expect(csv).toContain(`6,"'=1+2,危险""标题"`)
  expect(csv).not.toContain('作品1')
  expect(insightCsv(preview, rows, false)?.split('\r\n')).toHaveLength(9)
})

it('不接管写入、提醒、一般聊天或否定提问', async () => {
  const rows = seven(), previous = await ask('全库列出', rows)
  for (const input of ['你好', '不要把第二个加入月计划', '如果第二个加月计划会怎样', '未看超过5集提醒我', '昨天甲看了2集', '撤销上一步', '记住优先国漫', '帮我安排一周']) {
    expect(await queryInsights(input, rows, previous, [], 7), input).toBeNull()
  }
})

describe('范围收窄与重排', () => {
  it('按总集数取前两名时，先限定已选范围，不能取原结果的前两名', async () => {
    const rows = seven()
    rows[3].season.totalEps = 20
    rows[6].season.totalEps = 50
    const list = await ask('全库列出', rows)
    const selected = await ask('选第2、4、6项', rows, list)
    const q = '只从已选里按总集数从多到少取前两名'
    expect(await ask(q, rows, selected)).toMatchObject({ checked: 3, ids: ['s4', 's2'] })
    expect(await ask(q, rows, list)).toMatchObject({ checked: 0, ids: [] })
  })
  it('改排序取前三不是旧前三；可一次指定前三和替换；拒绝有歧义的页内编号', async () => {
    const rows = seven()
    rows[6].season.totalEps = 50
    const list = await ask('全库列出', rows)
    const sorted = await ask('按总集数从多到少取前三', rows, list)
    expect(sorted.ids).toEqual(['s7', 's1', 's2'])
    expect(sorted.stats.total).toBe(110)
    const selected = await ask('前三，第二换第四', rows, list)
    expect(selected.selectedIds).toEqual(['s1', 's3', 's4'])
    expect((await ask('除第一', rows, selected)).selectedIds).toEqual(list.ids.slice(1))
    const next = await ask('下一页', rows, list)
    expect((await ask('本页第二个加月计划', rows, next)).intent).toBeUndefined()
  })
  it('改成只从想看里挑时重算原候选池，不把上一张卡当作完整候选', async () => {
    const rows = [...seven(), row(8, { status: 'wish' })]
    const first = await ask('推荐一部', rows)
    expect(first.ids).toEqual(['s1'])
    const other = await ask('只从想看里挑', rows, first)
    expect(other.ids).toEqual(['s8'])
    expect((await ask('换一批', rows, other)).ids).toEqual([])
  })
  it('推荐后明确只从已选里挑，跨历史和换批都不能回到原候选池', async () => {
    const rows = seven()
    const first = await ask('推荐三部', rows)
    const selected = await ask('选第二部', rows, first)
    const next = await ask('只从已选里挑一部', [...rows].reverse(), JSON.parse(JSON.stringify(selected)))
    expect(next.ids).toEqual([first.ids[1]])
    expect(next.checked).toBe(1)
    expect((await ask('换一批', rows, next)).ids).toEqual([])
  })
  it('推荐后清空选择，再从已选里挑和换批仍是空集', async () => {
    const rows = seven()
    const first = await ask('推荐三部', rows)
    const chosen = await ask('选前两部', rows, first)
    const empty = await ask('清空选择', rows, chosen)
    const next = await ask('只从已选里挑一部', rows, empty)
    expect(next).toMatchObject({ checked: 0, ids: [] })
    expect((await ask('换一批', rows, next)).ids).toEqual([])
  })
  it('引用只在原选区中取值，排序后仍按新编号核对', async () => {
    const rows = seven()
    const initial = await ask('全库列出', rows)
    const select = await ask('第二和第四项', rows, initial)
    const next = await ask('只从已选里推荐一部', rows, select)
    expect(next.ids).toEqual(['s2'])
    expect((await ask('不要这部', rows, next)).ids).toEqual(['s4'])
    expect((await ask('换一批', rows, next)).ids).toEqual(['s4'])
  })
})

it('本地片名与别名限定查询，片名中的条件词不当作过滤器；未命中不回退全库', async () => {
  const rows = [...seven(), row(8, {}, { title: '日常', aliases: ['特别检索用名'] })]
  expect((await ask('查找《第二部》', [row(9, {}, { title: '第二部' })])).ids).toEqual(['s9'])
  expect((await ask('全库搜索特别检索用名', rows)).ids).toEqual(['s8'])
  expect((await ask('查找《日常》', rows)).ids).toEqual(['s8'])
  expect((await ask('全库找不存在的片名', rows)).ids).toEqual([])
  expect((await ask('全库找已完结但我没看完的国漫', rows)).matched).toBe(8)
})

it('零选择或零命中不生成全部导出，主动查询之外不显示差额', async () => {
  const rows = seven()
  const all = await ask('全库按状态统计', rows)
  expect(all.message).not.toMatch(/未看|落后|积压|补完/)
  expect((await ask('导出已选', rows, all)).exportPreview).toBe(false)
  expect(insightCsv(all, rows, true)).toBeNull()
  const empty = await ask('全库筛出日漫', rows)
  expect(insightCsv(empty, rows, false)).toBeNull()
})
