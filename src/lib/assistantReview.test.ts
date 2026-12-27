import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { db } from '@/db'
import type { ProgressLog, Season, SeasonRow, Work } from '@/types'
import { buildReview, reviewSource } from '@/lib/review'
import { parseWatchDate } from '@/lib/watchdate'
import { analyzeReview, comparisonRange, isReviewRequest, parseReviewRequest, reviewMetrics, reviewRatio, validReviewRange } from '@/lib/assistantReview'
import { readReviewHistory, reviewScope } from '@/lib/assistantReviewHistory'
import { paintPoster, posterData, privatePoster, type ReviewPoster } from '@/lib/assistantReviewPoster'

const ts = (value: string) => parseWatchDate(value)!.ts
const now = new Date(2026, 11, 23, 20)
function work(id: string, extra: Partial<Work> = {}): Work {
  return { id, title: `私密作品${id}`, aliases: ['同名别称'], titleOriginal: null, type: 'tv', coverSeed: '', coverUrl: null, yearSeason: null,
    biliSeasonId: null, bgmId: null, pinned: false, deletedAt: null, createdAt: ts('2026-03-01'), updatedAt: ts('2026-12-20'), ...extra }
}
function season(id: string, workId: string, extra: Partial<Season> = {}): Season {
  return { id, workId, label: '第 1 季', order: 1, totalEps: 10, airedEps: 5, watchedEps: 5, status: 'watching', prevStatus: null,
    startedAt: null, finishedAt: null, lastWatchedAt: null, updatedAt: 1, ...extra }
}
function log(seasonId: string, date: string, fromEp: number, toEp: number): ProgressLog {
  const { ts: watchedAt, precision } = parseWatchDate(date)!
  return { id: `${seasonId}:${date}:${fromEp}`, seasonId, fromEp, toEp, source: 'tap', at: watchedAt, watchedAt, datePrecision: precision }
}
function drawnText(data: ReviewPoster) {
  const lines: string[] = []
  const context = {
    scale() {}, beginPath() {}, roundRect() {}, fill() {},
    measureText: () => ({ width: 0 }), fillText: (text: string) => lines.push(text),
  }
  paintPoster({ getContext: () => context } as unknown as HTMLCanvasElement, data)
  return lines.join('')
}
const works = [work('a', { origin: 'jp' }), work('b', { type: 'movie' }), work('r', { deletedAt: ts('2026-07-01'), origin: 'other' })]
const seasons = [
  season('a1', 'a', { status: 'done', startedAt: ts('2026-03-07'), finishedAt: ts('2026-03-09'), sourceLinks: [{ key: 'bgm:1', title: '别名' }] }),
  season('a2', 'a', { mediaType: 'ova', status: 'dropped' }), season('b1', 'b', { status: 'done', startedAt: ts('2026-03'), finishedAt: ts('2026-03') }),
  season('r1', 'r'),
]
const logs = [log('a1', '2026-03-07', 0, 3), log('a1', '2026-03-08', 3, 4), log('a1', '2026-03-09', 4, 6), log('a1', '2026-03-10', 6, 5),
  log('a2', '2026-03-09', 0, 2), log('b1', '2026-03', 0, 1), log('r1', '2026-03-15', 0, 1)]
const report = analyzeReview(reviewSource(logs, seasons, works), parseReviewRequest('2026年3月回顾', now), now)

describe('T06 / T15 主动请求与自然日区间', () => {
  it('不把剧情、写操作、排期或取消识别成个人统计', () => {
    for (const text of ['这周看了什么？', '看看我的本月回顾', '去年看了多少集', '2026-03-01 到 2026-03-31 的回顾', '年度总结', '上周周报', '生成观看报告', '看看本月的类型分布']) expect(isReviewRequest(text), text).toBe(true)
    for (const text of ['只回顾我看过的部分', '回顾剧情', '昨天补记看了五集', '取消年度回顾', '周历周一排期', '本月计划', '编辑历史日期']) expect(isReviewRequest(text), text).toBe(false)
  })
  it('显式时区换月、星期一周首、今天和近七天含尾日', () => {
    const instant = new Date('2026-12-01T00:30:00+08:00')
    expect(parseReviewRequest('按洛杉矶时间本月回顾', instant)).toMatchObject({ from: '2026-11-01', to: '2026-11-30', timeZone: 'America/Los_Angeles' })
    expect(parseReviewRequest('按 Asia/Shanghai 时间昨天看了什么', instant)).toMatchObject({ from: '2026-11-30', to: '2026-11-30' })
    expect(parseReviewRequest('上周周报', now)).toMatchObject({ from: '2026-12-14', to: '2026-12-20' })
    expect(parseReviewRequest('最近7天回顾', now)).toMatchObject({ from: '2026-12-17', to: '2026-12-23' })
    expect(parseReviewRequest('2026年11月30日到12月2日回顾', now)).toMatchObject({ from: '2026-11-30', to: '2026-12-02' })
    expect(validReviewRange(parseReviewRequest('2026-12-15 到 2026-11-30', now))).toBe(false)
    expect(validReviewRange(parseReviewRequest('2026-02-29到2026-03-01', now))).toBe(false)
  })
  it('同口径上期和同比处理闰日、月末和自选等长范围', () => {
    expect(comparisonRange(parseReviewRequest('2024年3月回顾', now))).toEqual({ from: '2024-02-01', to: '2024-02-29' })
    expect(comparisonRange(parseReviewRequest('2024年2月同比', now))).toEqual({ from: '2023-02-01', to: '2023-02-28' })
    expect(comparisonRange(parseReviewRequest('2026-01-01至2026-01-05', now))).toEqual({ from: '2025-12-27', to: '2025-12-31' })
    const part = analyzeReview(reviewSource([log('a1', '2026-12-03', 0, 3), log('a1', '2025-12-20', 0, 2), log('b1', '2025-12-25', 0, 1)], seasons, works), parseReviewRequest('本月同比', now), now)
    expect(part.previous.range.to).toBe('2025-12-23')
    expect(reviewMetrics(part)[0]).toMatchObject({ before: 2, after: 3, diff: 1 })
    expect(reviewMetrics(report)[0].diff).toBeNull()
  })
})

describe('原生一致、统计覆盖与长图白名单', () => {
  it('跨夏令时按日历计算跨度；模糊精度不计跨度、节奏和连续日', () => {
    const original = buildReview(logs, seasons, works, new Date(2026, 2, 26))[1]
    const { episodes, finished, added, activeDays, top } = original
    expect(report.current).toMatchObject({ episodes, finished, added, activeDays, top })
    expect([episodes, finished, added, activeDays]).toEqual([9, 2, 2, 4])
    expect(report.current.coverage).toMatchObject({ recycled: 1, uncertain: 1, unmatched: 0 })
    expect(report).toMatchObject({ meanSpan: 2, knownSpans: 1, streak: 3, snapshot: { workCount: 2, seasonCount: 3, dropped: 1, known: 3, unknownOpen: 2 } })
    expect(report.ranking[0]).toEqual({ title: works[0].title, episodes: 7 })
    for (const rows of [report.trend, report.week]) expect(rows.reduce((n, r) => n + r.value, 0)).toBe(activeDays)
    for (const rows of [report.types, report.regions]) expect(rows.reduce((n, r) => n + r.value, 0)).toBe(episodes)
    expect(report.regions).toContainEqual({ label: '未知', value: 1 })
    expect(report.types).toContainEqual({ label: 'OVA', value: 2 })
  })
  it('空范围、孤立历史与无状态不能推算比例、弃番或趋势', () => {
    const empty = analyzeReview(reviewSource([], [], []), report.selection, now)
    expect(empty).toMatchObject({ streak: 0, meanSpan: null, peaks: [], ranking: [], previous: { episodes: 0 } })
    expect(reviewRatio(0, 0)).not.toContain('%')
    expect(reviewMetrics(empty).every(m => m.diff === null)).toBe(true)
    const orphan = analyzeReview(reviewSource([log('old', '2026-03-02', 0, 3)], [], []), report.selection, now)
    expect(orphan.current.coverage.unmatched).toBe(1)
    expect(orphan.types).toEqual([{ label: '未知', value: 3 }])
  })
  it('默认匿名化，不泄露范围、细粒度图签、作品名、备注和日志；三项可分别控制', () => {
    const options = { ...privatePoster, note: '私密备注' }
    const hidden = posterData(report, options)
    expect(JSON.stringify(hidden)).not.toMatch(/私密|2026|03-0|seasonId|watchedAt|workId|a1/)
    expect(hidden.metrics[0].value).toBe(report.current.episodes)
    expect(posterData(report, { ...options, hideNotes: false }).note).toBe('私密备注')
    expect(posterData(report, { ...options, hideTitles: false }).top[0].label).toBe(works[0].title)
    expect(posterData(report, { ...options, hideDates: false }).period).toContain('2026-03-31')
    expect(posterData(report, { ...options, hideNotes: false, note: '私密作品a · 2026-03-20' }).note).toBe('〔作品〕 · 〔日期〕')
  })
  it('分享只公开备注时，隐藏未观看、非当期和本期榜单的作品名', () => {
    const scoped = analyzeReview(reviewSource(
      [log('a1', '2026-03-08', 0, 2), log('old1', '2026-02-10', 0, 1)],
      [seasons[0], season('wish1', 'wish', { status: 'wish', watchedEps: 0 }), season('old1', 'old')],
      [work('a', { title: '空岛' }), work('wish', { title: '星海来信' }), work('old', { title: '冬日列车' })],
    ), report.selection, now)
    expect(scoped.ranking).toEqual([{ title: '空岛', episodes: 2 }])
    const note = '想看星海来信，重温冬日列车和空岛 · 2026-03-08'
    const options = { ...privatePoster, note }
    const hidden = posterData(scoped, options)
    expect(JSON.stringify(hidden)).not.toMatch(/星海来信|冬日列车|空岛|想看|2026/)
    expect(drawnText(hidden)).not.toMatch(/星海来信|冬日列车|空岛|个人备注|2026/)
    const shared = posterData(scoped, { ...options, hideNotes: false })
    expect(shared.note).toBe('想看〔作品〕，重温〔作品〕和〔作品〕 · 〔日期〕')
    expect(shared.top).toEqual([{ label: '作品 1', value: 2 }])
    expect(drawnText(shared)).toContain(shared.note)
    expect(JSON.stringify(shared)).not.toMatch(/星海来信|冬日列车|空岛|2026/)
    expect(posterData(scoped, { ...options, hideNotes: false, hideTitles: false }).note).toBe('想看星海来信，重温冬日列车和空岛 · 〔日期〕')
    expect(posterData(scoped, { ...options, hideNotes: false, hideDates: false }).note).toBe('想看〔作品〕，重温〔作品〕和〔作品〕 · 2026-03-08')
  })
  it('空榜单也按已加载的范围匹配长标题，预览不回读作品或输出标题清单', () => {
    const source = reviewSource([], [], [work('short', { title: '星海' }), work('long', { title: '星海  来信' })])
    const empty = analyzeReview(source, report.selection, now)
    expect(empty.ranking).toEqual([])
    expect(JSON.stringify(empty)).not.toContain('星海')
    source.byWork.clear()
    const options = { ...privatePoster, hideNotes: false, note: '星海 来信、星海、范围外片名' }
    expect(posterData(empty, options).note).toBe('〔作品〕、〔作品〕、范围外片名')
    expect(JSON.stringify(posterData(empty, { ...privatePoster, hideTitles: false }))).not.toContain('星海')
  })
  it('限定范围只取选中季，空范围、旧归属、已删除都不扩大；明确全库才含回收站历史，单季快照不计', async () => {
    await db.works.bulkPut(works)
    await db.seasons.bulkPut(seasons)
    await db.logs.bulkPut(logs)
    await db.seasonTrash.put({ id: 'deleted', title: '已删除单季', workId: 'a', season: season('deleted', 'a'), logs: [log('deleted', '2026-03-07', 0, 20)], deletedAt: now.getTime() })
    const row: SeasonRow = { work: works[0], season: seasons[0], multi: true }
    const scoped = await readReviewHistory(reviewScope([row, row]))
    expect(scoped.seasons).toEqual([row.season])
    expect(scoped.works).toEqual([row.work])
    expect(scoped.logs).toHaveLength(4)
    expect(scoped.trash).toBe(0)
    for (const rows of [[], [{ ...row, work: works[1] }], [{ ...row, work: works[2], season: seasons[3] }]]) {
      expect(await readReviewHistory(reviewScope(rows))).toEqual({ seasons: [], works: [], logs: [], trash: 0 })
    }
    const full = await readReviewHistory(reviewScope([], true))
    expect(full.trash).toBe(1)
    expect(full.logs).toHaveLength(logs.length)
    expect(full.works).toHaveLength(3)
  })
})
