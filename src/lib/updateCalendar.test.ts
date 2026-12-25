import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { createWork } from '@/db'
import type { BgmCalendarDay, BgmCard } from '@/lib/bgmDiscover'
import { beijingDate, dateInWeek, daySchedule, resumeEntries, scheduleOwners, scheduleStatus, shiftDate, type BiliEvent } from '@/lib/updateCalendar'

const bgm = (id: number): BgmCard => ({ id, title: '同名作品', cover: null, totalEps: null, date: null,
  score: null, platform: null, tags: [], rank: null, collection: null })
const bili: BiliEvent = { key: 'base', seasonId: 80, episodeId: 10, title: '同名作品', date: '2026-12-14',
  time: '10:00', at: Date.parse('2026-12-14T10:00:00+08:00'), episode: '第 10 集', published: true, delayed: false, cover: null, delayReason: '' }

describe('双源更新日历', () => {
  it('日期按北京时间切换，周边界跨月和跨年仍正确', () => {
    expect(beijingDate(Date.parse('2026-12-13T16:01:00Z'))).toBe('2026-12-14')
    expect(dateInWeek('2027-01-01', 1)).toBe('2026-12-28')
    expect(dateInWeek('2027-01-01', 7)).toBe('2027-01-03')
  })

  it('只补充整个季度的已确认同日关联，保留多更和同名不同季', async () => {
    const { work, season } = await createWork({ title: '同名作品' })
    const row = { work, multi: true, season: { ...season, source: 'bili' as const, sourceId: 80,
      sourceLinks: [{ key: 'bgm:50', title: work.title }, { key: 'bgm:51', title: work.title, start: 1, end: 3 }] } }
    const owners = scheduleOwners([row])
    const days: BgmCalendarDay[] = [{ id: 1, label: '', items: [bgm(50), bgm(51), bgm(52)] }, { id: 2, label: '', items: [bgm(50)] }]
    const timeline = { fetchedAt: 1000, dates: ['2026-12-14'], items: [bili, { ...bili, key: 'second', episodeId: 11 }] }
    const monday = daySchedule('2026-12-14', 1, timeline, days, owners, 'all')
    expect(monday.map((entry) => [entry.bili?.episodeId, entry.bgmId])).toEqual([[10, 50], [11, 50], [undefined, 51], [undefined, 52]])
    expect(monday[2].row).toBeUndefined()
    expect(daySchedule('2026-12-14', 1, timeline, days, owners, 'bgm')).toHaveLength(3)
    expect(daySchedule('2026-12-15', 2, timeline, days, owners, 'all')[0]).toMatchObject({ bgmId: 50, row })
  })
})

it('区分周期参考、未来计划、待平台确认和已发布，并禁止候选认定已更新', () => {
  const now = Date.parse('2026-12-14T12:00:00+08:00')
  const event = { key: 'entry', title: bili.title }
  expect(scheduleStatus({ ...event, bgmId: 30 }, bili.date, now)).toBe('周期参考')
  expect(scheduleStatus({ ...event, bili }, bili.date, now)).toBe('已更新')
  expect(scheduleStatus({ ...event, bili: { ...bili, delayed: true } }, bili.date, now)).toBe('停更或改期')
  expect(scheduleStatus({ ...event, bili, provisional: true }, bili.date, now)).toBe('同名候选')
  expect(scheduleStatus({ ...event, bili: { ...bili, published: false } }, bili.date, now)).toBe('待平台确认')
  expect(scheduleStatus({ ...event, bili: { ...bili, date: '2026-12-15', published: false, at: null } }, '2026-12-15', now)).toBe('计划更新')
})

it('跨年公告只放到明确的复播日，有同源具体排期时只显示具体事件', () => {
  const date = shiftDate('2026-12-31', 3)
  const notice = { id: 'album', source: 'tencent' as const, title: '停更作品', note: '恢复更新', nextDate: date, pageUrl: '' }
  expect(date).toBe('2027-01-03')
  expect(resumeEntries('2026-12-31', [notice], [], new Map(), 'all')).toEqual([])
  expect(resumeEntries(date, [notice], [], new Map(), 'bili')).toEqual([])
  const entries = resumeEntries(date, [notice], [], new Map(), 'all')
  expect(entries).toHaveLength(1)
  expect(scheduleStatus(entries[0], date, Date.parse('2026-12-31'))).toBe('计划复播')
  expect(resumeEntries(date, [notice], [{ key: 'existing', title: notice.title, domestic: {
    key: 'existing', title: notice.title, source: notice.source, id: notice.id, date, time: '10:00', cover: null, pageUrl: null,
  } }], new Map(), 'all')).toEqual([])
})
