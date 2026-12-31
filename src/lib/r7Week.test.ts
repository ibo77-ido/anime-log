import 'fake-indexeddb/auto'
import { liveQuery } from 'dexie'
import { beforeEach, expect, it } from 'vitest'
import { createWork, db } from '@/db'
import { changeRecord, draftRecord, saveRecord } from './mediaStore'
import { calendarScope, dayAgenda, readWeekPlans, validPlanDay, weekTargets } from './r7Week'
import { beijingDate, dateInWeek, type ScheduleEntry } from './updateCalendar'
import { setPlan } from './workConnections'
import { applyProgress, undoLog } from './progress'
import { calendarProgress } from './weeklyCalendar'

const monday = '2026-12-28'
const day = '2026-12-30'
const sunday = '2027-01-03'

beforeEach(async () => {
  await Promise.all([db.personalPlans.clear(), db.mediaShelf.clear(), db.seasons.clear(), db.works.clear(), db.logs.clear(), db.graves.clear()])
})

async function seasonRow() {
  return { ...await createWork({ title: '同名', source: 'bili', sourceId: 82 }), multi: false }
}

it('以北京日历日跨年切周，不把自动进位的无效日期当成明确跳转', () => {
  const midnight = Date.parse('2026-12-31T16:00:00Z')
  expect(beijingDate(midnight - 1)).toBe('2026-12-31')
  expect(beijingDate(midnight)).toBe('2027-01-01')
  expect(dateInWeek(beijingDate(midnight), 1)).toBe(monday)
  expect(dateInWeek(beijingDate(midnight), 7)).toBe(sunday)
  expect(validPlanDay('2028-02-29')).toBe(true)
  for (const invalid of ['2026-02-29', '2026-11-31', '2026-13-01', '2026-1-1', '2026-01-01T00:00:00Z', '']) {
    expect(validPlanDay(invalid)).toBe(false)
  }
})

it('索引含周一和周日；相邻计划只看当前授权且未删除的目标，移除和恢复后重新投影', async () => {
  const row = await seasonRow()
  const book = await saveRecord(draftRecord('novel', '同名'))
  const anime = `season:${row.season.id}` as const
  const novel = `record:${book.id}` as const
  for (const d of ['2026-12-11', monday, sunday, '2027-01-17']) await setPlan(anime, d)
  for (const d of ['2026-12-27', day, '2027-01-04']) await setPlan(novel, d)
  await setPlan(anime, '2026-12-24')
  await setPlan(anime, '2026-12-24', true)
  const all = await readWeekPlans(monday, weekTargets([row], [book]))
  expect(all.plans.map(p => p.day)).toEqual([monday, day, sunday])
  expect([all.before, all.after]).toEqual(['2026-12-27', '2027-01-04'])
  const hidden = await readWeekPlans(monday, weekTargets([row]))
  expect(hidden.plans.map(p => p.day)).toEqual([monday, sunday])
  expect([hidden.before, hidden.after]).toEqual(['2026-12-11', '2027-01-17'])
  const gone = await changeRecord(book, { action: 'remove' })
  expect(await readWeekPlans(monday, weekTargets([row], [gone]))).toEqual(hidden)
  const restored = await changeRecord(gone, { action: 'restore' })
  expect(await readWeekPlans(monday, weekTargets([row], [restored]))).toEqual(all)
  const removed = { ...row, work: { ...row.work, deletedAt: Date.now() } }
  expect((await readWeekPlans(monday, weekTargets([removed], [gone]))).plans).toEqual([])
})

it('独立分类、同名异版、手动追更与空选择不互相借用身份，个人计划不伪造更新', async () => {
  const row = await seasonRow()
  const shelf = await Promise.all((['series', 'movie', 'novel', 'novel', 'manga'] as const).map((kind, i) =>
    saveRecord({ ...draftRecord(kind, '同名'), edition: `第${i + 1}版` })))
  const all = weekTargets([row], shelf)
  for (const id of all.keys()) await setPlan(id, day)
  const { plans } = await readWeekPlans(monday, all)
  const agenda = dayAgenda(day, [], plans, all, 'plans')
  expect(agenda).toHaveLength(6)
  expect(agenda.every(item => item.planned && !item.entries.length)).toBe(true)
  expect(dayAgenda(day, [], plans, all, 'platform')).toEqual([])
  expect(dayAgenda(sunday, [], plans, all, 'mine')).toEqual([])
  expect(weekTargets([row], shelf, 'screen').size).toBe(2)
  expect(weekTargets([row], shelf, 'manga').size).toBe(1)
  expect(weekTargets([row], shelf, 'novel').size).toBe(2)
  expect(weekTargets([row], shelf, 'anime')).toEqual(weekTargets([row], shelf, 'all', [row.season.id]))
  expect(weekTargets([row], shelf, 'all', []).size).toBe(0)
  expect(calendarScope(agenda)).toEqual({ count: 1, ids: [row.season.id], candidates: [] })
})

it('同季多集和两份离线计划合并一行，独立证据保留；同名候选不能借用计划或助手身份', async () => {
  const row = await seasonRow()
  const targets = weekTargets([row])
  const target = `season:${row.season.id}` as const
  await setPlan(target, day)
  const plan = (await db.personalPlans.toArray())[0]
  await db.personalPlans.add({ ...plan, id: 'second-device' })
  const { plans } = await readWeekPlans(monday, targets)
  const first: ScheduleEntry = { key: 'bili:81', title: '同名', row, bgmId: 80, bili: {
    key: '81', seasonId: 82, episodeId: 81, title: '同名', date: day, time: '10:00', at: Date.parse(`${day}T10:00:00+08:00`),
    episode: '第 1 集', published: true, delayed: false, cover: null, delayReason: '',
  } }
  const next = { ...first, key: 'bili:82', bili: { ...first.bili!, key: '82', episodeId: 82, episode: '第 2 集' } }
  const candidate = { key: 'possible', title: '同名', provisional: true, row, bgmId: 42 }
  const entries = [first, first, { ...first, key: 'other-batch' }, next, candidate]
  expect(dayAgenda(sunday, [first, next], plans, targets, 'mine')).toEqual([])
  const items = dayAgenda(day, entries, plans, targets, 'mine')
  expect(items).toHaveLength(2)
  expect(items[0]).toMatchObject({ target, planned: true, entries: [first, next] })
  expect(items[1].target).toBeUndefined()
  expect(items[1].planned).toBe(false)
  expect(calendarScope(items)).toEqual({ count: 1, ids: [row.season.id], candidates: [{ id: 80, title: '同名' }] })
  expect(dayAgenda(day, entries, plans, targets, 'plans')).toEqual([items[0]])
  expect(dayAgenda(day, entries, plans, targets, 'platform').every(item => !item.planned)).toBe(true)
  await setPlan(target, day, true)
  expect((await readWeekPlans(monday, targets)).plans).toHaveLength(0)
  expect(await db.logs.count()).toBe(0)
})

it('实时查询随计划新增、取消、重新安排刷新，不读写虚拟排期', async () => {
  const row = await seasonRow()
  const target = `season:${row.season.id}` as const
  const targets = weekTargets([row])
  const counts: number[] = []
  const sub = liveQuery(() => readWeekPlans(monday, targets)).subscribe(value => counts.push(value.plans.length))
  try {
    await expect.poll(() => counts.at(-1)).toBe(0)
    for (const cancel of [false, true, false]) {
      await setPlan(target, day, cancel)
      await expect.poll(() => counts.at(-1)).toBe(cancel ? 0 : 1)
    }
  } finally { sub.unsubscribe() }
})

it('周三同季一条计划和重复更新合成一条日程，连按撤销也只回到 7，保留计划和原日志', async () => {
  const row = await seasonRow()
  const seasonId = row.season.id
  await db.seasons.update(seasonId, { totalEps: 12, airedEps: 8 })
  await applyProgress({ seasonId, source: 'input', toEp: 7 })
  const original = await db.logs.toArray()
  const target = `season:${seasonId}` as const
  await setPlan(target, day)
  const plans = await db.personalPlans.toArray()
  async function check(watched: number, pending: number) {
    const current = { ...row, season: (await db.seasons.get(seasonId))! }
    const targets = weekTargets([current])
    const entries = ['a', 'b'].map(key => ({ key, row: current, title: row.work.title, local: 'confirmed' as const }))
    for (const view of ['mine', 'plans'] as const) {
      const items = dayAgenda(day, entries, plans, targets, view)
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ target, planned: true })
      expect(items[0].row!.season.watchedEps).toBe(watched)
      expect(calendarProgress(items[0].row!).pending).toBe(pending)
    }
    expect(await db.personalPlans.toArray()).toEqual(plans)
  }
  await check(7, 1)
  const added = await applyProgress({ seasonId, source: 'tap', delta: 1 })
  await check(8, 0)
  expect(await db.logs.count()).toBe(2)
  expect(await Promise.all([undoLog(added!.logId), undoLog(added!.logId)])).toEqual([true, false])
  await check(7, 1)
  expect(await db.logs.toArray()).toEqual(original)
  expect(await db.graves.toArray()).toMatchObject([{ id: added!.logId, kind: 'log' }])
})
