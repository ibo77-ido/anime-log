import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { createWork } from '@/db'
import { parseLocalCommand } from '@/lib/assistant'
import { arrangementDate, allocateViewingTime, followUpBrief, viewingCandidates, type ScheduleResult } from '@/lib/watchArrangement'

const now = Date.parse('2026-12-15T10:00:00+08:00')
const available = (title: string) => createWork({ title, totalEps: 12, airedEps: 4 })

it('识别复合安排、月计划指令，拒绝模糊或互相冲突的安排时间', () => {
  expect(parseLocalCommand('周五只有 40 分钟，看看我追的番有哪些更新，优先补月计划，帮我安排')).toEqual({
    kind: 'watchArrangement', args: { weekday: 5, when: null, minutes: 40, priority: 'monthPlan' },
  })
  expect(parseLocalCommand('今晚有 1.5 小时，看看怎么安排')?.args.minutes).toBe(90)
  expect(parseLocalCommand('明天有四十分钟，帮我安排')?.args).toMatchObject({ when: 'tomorrow', minutes: 40 })
  expect(parseLocalCommand('今晚有半小时，帮我安排')?.args.minutes).toBe(30)
  for (const prompt of ['周五或周六帮我安排', '下周五帮我安排', '周五有 -20 分钟帮我安排', '别安排今晚看什么']) {
    expect(parseLocalCommand(prompt)).toBeNull()
  }
  expect(parseLocalCommand('看看我的本月计划')?.kind).toBe('readMonthPlan')
  expect(parseLocalCommand('把灵笼第二季加入本月计划')).toEqual({ kind: 'addMonthPlan', args: { title: '灵笼', season: 2 } })
  expect(parseLocalCommand('不要把灵笼加入本月计划')).toBeNull()
  expect(arrangementDate({ weekday: 1, when: null, minutes: 20, priority: 'updates' }, now)).toBe('2026-12-21')
})

it('观看建议优先月计划，只有已确认待看的剧集参与时长估算', async () => {
  const a = await available('在追甲')
  const b = await available('月计划乙')
  const movie = await createWork({ title: '电影丙', type: 'movie', totalEps: 1, airedEps: 1 })
  const unknown = await createWork({ title: '未知丁', totalEps: 12 })
  const rows = [a, b, movie, unknown].map(({ work, season }) => ({ work, season: { ...season, status: 'watching' as const }, multi: false }))
  rows[0].season.sourceLinks = [{ key: 'tencent:show-1', title: a.work.title }]
  const notice = { id: 'show-1', source: 'tencent' as const, title: a.work.title, nextDate: '2026-12-17', note: '播出时间调整', pageUrl: '' }
  const result: ScheduleResult = { now, sources: [{ name: '腾讯视频', available: true, stale: false, partial: false, fetchedAt: now }], notices: new Map([[a.season.id, notice]]), entries: [{ date: '2026-12-15', entries: [
    { key: 'future', row: rows[0], title: a.work.title, local: 'manual' },
  ] }] }
  const candidates = viewingCandidates(rows, result, new Set([b.season.id]), true)
  expect(candidates.map(item => item.title)).not.toContain(unknown.work.title)
  expect(candidates[0].title).toBe(b.work.title)
  expect(candidates.every(item => !item.released)).toBe(true)
  expect(allocateViewingTime(candidates, 40, 20).map(item => [item.candidate.title, item.episodes, item.minutes])).toEqual([[b.work.title, 2, 40]])
  expect(allocateViewingTime(candidates, 12, 20)).toEqual([])
  expect(followUpBrief(rows, result)).toEqual([expect.objectContaining({ title: a.work.title, evidence: expect.stringContaining('2026-12-17 计划复播') })])
  expect(followUpBrief(rows, { ...result, sources: [] })).toEqual([])
  expect(followUpBrief(rows, { ...result, now: now + 86400_000 })).toEqual([])
  expect(followUpBrief(rows, { ...result, sources: [{ ...result.sources[0], stale: true }] })).toEqual([])
  const repeated = { ...result, entries: [{ date: notice.nextDate, entries: [{ key: 'notice', title: '在追甲', row: rows[0], notice }] }] }
  expect(followUpBrief(rows, repeated)).toHaveLength(1)
})

it.each([0, 3, 100, null])('没有公告时，已播 %s 和半年前的记录都不构成播出变动', async airedEps => {
  const { work, season } = await available('自由记录')
  const row = { work, season: { ...season, status: 'watching' as const, totalEps: 120, airedEps, watchedEps: 0,
    lastWatchedAt: now - 183 * 86_400_000 }, multi: false }
  const schedule: ScheduleResult = { now, sources: [], entries: [{ date: '2026-12-15', entries: [
    { key: 'manual', row, title: work.title, local: 'manual' },
  ] }], notices: new Map() }
  expect(followUpBrief([row], schedule)).toEqual([])
  expect(viewingCandidates([row], schedule, new Set([season.id]), true)[0]?.pending ?? 0).toBe(airedEps ?? 0)
})
