import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db } from '@/db'
import { applyProgress, completeProgress, setLogWatchDate, setResumePoint, setSeasonStatus, setTotalEps, undoLog } from '@/lib/progress'
import type { Season } from '@/types'

async function setup(totalEps: number | null = 12): Promise<Season> {
  const { season } = await createWork({ title: '测试番', totalEps })
  return season
}

async function setStatus(s: Season, status: Season['status']) {
  await db.seasons.update(s.id, { status })
}

async function read(id: string) {
  return (await db.seasons.get(id)) as Season
}

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
})

describe('进度与状态的联动', () => {
  it('连续加一都以事务内的当前集数为准', async () => {
    const { season } = await createWork({ title: '快速连点', type: 'tv', totalEps: 12, status: 'watching' })
    const step = () => applyProgress({ seasonId: season.id, delta: 1, source: 'tap' })
    const [first, second] = await Promise.all([step(), step()])
    expect([first?.to, second?.to]).toEqual([1, 2])
    expect((await db.seasons.get(season.id))?.watchedEps).toBe(2)
    expect(await db.logs.count()).toBe(2)
  })

  it('连载中只能记到已播，不能记还没播的集数', async () => {
    const { season } = await createWork({ title: '连载番', totalEps: 24, airedEps: 10 })
    await setStatus(season, 'watching')

    const r = await applyProgress({ seasonId: season.id, toEp: 24, source: 'input' })
    expect(r?.to).toBe(10)

    const after = await read(season.id)
    expect(after.watchedEps).toBe(10)
    expect(after.status).toBe('watching')
    expect(after.finishedAt).toBeNull()
  })

  it('旧数据已超过已播时，再记一集不会把进度打回去', async () => {
    const { season } = await createWork({ title: '脏数据', totalEps: 24, airedEps: 10 })
    await db.seasons.update(season.id, { watchedEps: 15 })
    await setStatus(season, 'watching')

    const r = await applyProgress({ seasonId: season.id, toEp: 16, source: 'tap' })
    expect(r).toBeNull()

    const after = await read(season.id)
    expect(after.watchedEps).toBe(15)
  })

  it('记到最后一集时给 atEnd 信号，但状态要等末集结算才转', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')

    const r = await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })
    expect(r?.atEnd).toBe(true)

    const mid = await read(s.id)
    expect(mid.status).toBe('watching')
    expect(mid.watchedEps).toBe(12)

    await completeProgress((await db.logs.where('seasonId').equals(s.id).sortBy('at')).at(-1)!.id)
    const done = await read(s.id)
    expect(done.status).toBe('done')
    expect(done.prevStatus).toBe('watching')
    expect(done.finishedAt).not.toBeNull()
  })

  it('从「看完」退一集，状态回到进入看完之前的状态', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })
    await completeProgress((await db.logs.where('seasonId').equals(s.id).sortBy('at')).at(-1)!.id)

    await applyProgress({ seasonId: s.id, toEp: 11, source: 'input' })

    const after = await read(s.id)
    expect(after.status).toBe('watching')
    expect(after.prevStatus).toBeNull()
    expect(after.finishedAt).toBeNull()
  })

  it('先记成「想看」，看了一集后自动进「在追」', async () => {
    const s = await setup(12)
    expect(s.status).toBe('wish')

    await applyProgress({ seasonId: s.id, toEp: 1, source: 'tap' })
    const after = await read(s.id)
    expect(after.status).toBe('watching')
  })

  it('进度不允许超过总集数', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')

    await applyProgress({ seasonId: s.id, toEp: 11, source: 'input' })
    const r = await applyProgress({ seasonId: s.id, toEp: 20, source: 'input' })

    expect(r?.to).toBe(12)
    expect(r?.atEnd).toBe(true)
    expect((await read(s.id)).watchedEps).toBe(12)
  })

  it('已经是「看完」时再加集数，不会产生任何变动', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })
    await completeProgress((await db.logs.where('seasonId').equals(s.id).sortBy('at')).at(-1)!.id)

    const r = await applyProgress({ seasonId: s.id, toEp: 13, source: 'input' })
    expect(r).toBeNull()
    expect((await read(s.id)).watchedEps).toBe(12)
  })

  it('手动标看完后减一集，也会退回之前的状态', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 5, source: 'input' })

    await setSeasonStatus(s.id, 'done')
    expect((await read(s.id)).prevStatus).toBe('watching')

    await applyProgress({ seasonId: s.id, toEp: 4, source: 'input' })
    const after = await read(s.id)
    expect(after.status).toBe('watching')
  })

  it('撤销最后一集：进度退回去，状态也从「看完」复原', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 11, source: 'input' })
    const r = await applyProgress({ seasonId: s.id, toEp: 12, source: 'tap' })
    const completion = await completeProgress(r!.logId)

    await undoLog(r!.logId, completion!)
    const after = await read(s.id)
    expect(after.watchedEps).toBe(11)
    expect(after.status).toBe('watching')
    expect(after.finishedAt).toBeNull()
  })

  it('撤销补记后，「最近一次看」要回到剩下的那笔日期，不能跳到今天', async () => {
    /*
     * 旧行为是把 lastWatchedAt 写成 now，于是撤销一笔上个月的补记之后，
     * 这部番反而跑到「最近」列表最前面——它其实一个月没动了。
     */
    const s = await setup(12)
    const old = Date.parse('2026-09-01T12:00:00')
    await applyProgress({ seasonId: s.id, toEp: 5, source: 'backfill', watchedAt: old })
    const r = await applyProgress({
      seasonId: s.id,
      toEp: 6,
      source: 'backfill',
      watchedAt: Date.parse('2026-10-01T12:00:00'),
    })

    await undoLog(r!.logId)
    const after = await read(s.id)
    expect(after.watchedEps).toBe(5)
    expect(after.lastWatchedAt).toBe(old)
  })

  it('撤销到一笔不剩时，「最近一次看」留空，而不是假装刚看过', async () => {
    const s = await setup(12)
    const r = await applyProgress({ seasonId: s.id, toEp: 1, source: 'tap' })
    await undoLog(r!.logId)
    expect((await read(s.id)).lastWatchedAt).toBeNull()
  })

  it('弃番会清空进度并留一条 reset 日志', async () => {
    const s = await setup(12)
    await applyProgress({ seasonId: s.id, toEp: 6, source: 'input' })

    await setSeasonStatus(s.id, 'dropped')
    const after = await read(s.id)
    expect(after.watchedEps).toBe(0)
    expect(after.status).toBe('dropped')

    const logs = await db.logs.where('seasonId').equals(s.id).toArray()
    expect(logs.some((l) => l.source === 'reset')).toBe(true)
  })

  it('剧场版只有 0 和 1 两态', async () => {
    const s = await setup(1)
    await setStatus(s, 'watching')

    const r = await applyProgress({ seasonId: s.id, toEp: 1, source: 'input' })
    expect(r?.atEnd).toBe(true)
    await completeProgress((await db.logs.where('seasonId').equals(s.id).sortBy('at')).at(-1)!.id)

    const done = await read(s.id)
    expect(done.status).toBe('done')
    expect(done.watchedEps).toBe(1)
  })

  it('总集数未知时，记多少集都不会自动转看完', async () => {
    const s = await setup(null)
    await setStatus(s, 'watching')

    const r = await applyProgress({ seasonId: s.id, toEp: 99, source: 'input' })
    expect(r?.atEnd).toBe(false)
    expect((await read(s.id)).status).toBe('watching')
  })
})

describe('改总集数', () => {
  it('改小到等于已看进度：进度钳住并自动转「看完」', async () => {
    const s = await setup(24)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })

    await setTotalEps(s.id, 12)
    const after = await read(s.id)
    expect(after.totalEps).toBe(12)
    expect(after.watchedEps).toBe(12)
    expect(after.status).toBe('done')
  })

  it('改小到低于已看进度：进度跟着降下来', async () => {
    const s = await setup(24)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })

    await setTotalEps(s.id, 8)
    const after = await read(s.id)
    expect(after.watchedEps).toBe(8)
    expect(after.status).toBe('done')
  })

  it('改大到超过进度：从「看完」退回原状态', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })
    await completeProgress((await db.logs.where('seasonId').equals(s.id).sortBy('at')).at(-1)!.id)

    await setTotalEps(s.id, 24)
    const after = await read(s.id)
    expect(after.totalEps).toBe(24)
    expect(after.status).toBe('watching')
    expect(after.finishedAt).toBeNull()
  })

  it('集数猜错：12 改成 13 之后能继续记第 13 集', async () => {
    const s = await setup(12)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })
    await completeProgress((await db.logs.where('seasonId').equals(s.id).sortBy('at')).at(-1)!.id)

    await setTotalEps(s.id, 13)
    const r = await applyProgress({ seasonId: s.id, toEp: 13, source: 'input' })
    expect(r?.to).toBe(13)
    expect(r?.atEnd).toBe(true)
  })

  it('重新检索：总集数、已播集数、封面在同一笔里落地', async () => {
    const s = await setup(null)
    await applyProgress({ seasonId: s.id, toEp: 3, source: 'input' })

    await setTotalEps(s.id, 12, { airedEps: 8, coverUrl: 'https://x/c.jpg', sourceId: 998 })

    const after = await read(s.id)
    expect(after.totalEps).toBe(12)
    expect(after.airedEps).toBe(8)
    expect(after.coverUrl).toBe('https://x/c.jpg')
    expect(after.sourceId).toBe(998)
    expect(after.watchedEps).toBe(3)
  })

  it('重新检索时就算 meta 带了进度/状态也不认：只按钳制与迁移规则走', async () => {
    const s = await setup(24)
    await setStatus(s, 'watching')
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })

    await setTotalEps(s.id, 8, { watchedEps: 99, status: 'dropped' })

    const after = await read(s.id)
    expect(after.watchedEps).toBe(8)
    expect(after.status).toBe('done')
  })
})

describe('标「看完」时的进度联动', () => {
  it('已完结的番：状态改看完，进度自动补到总集数', async () => {
    const s = await setup(12)
    await applyProgress({ seasonId: s.id, toEp: 5, source: 'input' })

    await setSeasonStatus(s.id, 'done')
    const after = await read(s.id)
    expect(after.status).toBe('done')
    expect(after.watchedEps).toBe(12)
  })

  it('补进度会写一条日志，本月统计不会漏掉这几集', async () => {
    const s = await setup(12)
    await applyProgress({ seasonId: s.id, toEp: 5, source: 'input' })
    const before = await db.logs.count()

    await setSeasonStatus(s.id, 'done')
    expect(await db.logs.count()).toBe(before + 1)
  })

  it('还在连载的番：标看完只补到已播集数', async () => {
    const s = await setup(24)
    await db.seasons.update(s.id, { airedEps: 12 })
    await applyProgress({ seasonId: s.id, toEp: 5, source: 'input' })

    await setSeasonStatus(s.id, 'done')
    const after = await read(s.id)
    expect(after.status).toBe('done')
    expect(after.watchedEps).toBe(12)
    expect(await db.logs.where('seasonId').equals(s.id).toArray()).toContainEqual(expect.objectContaining({ fromEp: 5, toEp: 12 }))
  })

  it('总集数未知时也无从补起', async () => {
    const s = await setup(null)
    await applyProgress({ seasonId: s.id, toEp: 3, source: 'input' })

    await setSeasonStatus(s.id, 'done')
    expect((await read(s.id)).watchedEps).toBe(3)
  })

  it('无集数的剧场版按一部写入，刷新来源不会撤销看完', async () => {
    const { season } = await createWork({ title: '电影', type: 'movie', totalEps: null, status: 'wish' })
    await setSeasonStatus(season.id, 'done')
    expect(await read(season.id)).toMatchObject({ status: 'done', watchedEps: 1, totalEps: null })
    await setTotalEps(season.id, null, { airedEps: null })
    expect(await read(season.id)).toMatchObject({ status: 'done', watchedEps: 1 })
    await applyProgress({ seasonId: season.id, toEp: 0, source: 'input' })
    expect(await read(season.id)).toMatchObject({ status: 'wish', watchedEps: 0 })
  })

  it('TV 系列的剧场版番外也按一部记', async () => {
    const s = await setup(null)
    await db.seasons.update(s.id, { kind: 'extra', label: '剧场版' })
    await setSeasonStatus(s.id, 'done')
    expect(await read(s.id)).toMatchObject({ status: 'done', watchedEps: 1 })
  })

  it('已经看满再标看完，不会重复写日志', async () => {
    const s = await setup(12)
    await applyProgress({ seasonId: s.id, toEp: 12, source: 'input' })
    const before = await db.logs.count()

    await setSeasonStatus(s.id, 'done')
    const after = await read(s.id)
    expect(after.watchedEps).toBe(12)
    expect(await db.logs.count()).toBe(before)
  })
})

describe('补记观看日期', () => {
  it('补记的日志存观看日期，操作时间仍是现在', async () => {
    const s = await setup(12)
    const watchedAt = new Date(2026, 4, 3, 12).getTime()
    const before = Date.now()

    const r = await applyProgress({
      seasonId: s.id, toEp: 5, source: 'backfill', watchedAt, datePrecision: 'day',
    })
    const log = (await db.logs.toArray()).find((l) => l.id === r?.logId)
    expect(log?.watchedAt).toBe(watchedAt)
    expect(log?.datePrecision).toBe('day')
    expect(log?.at).toBeGreaterThanOrEqual(before)
    expect(log?.updatedAt).toBeGreaterThanOrEqual(before)
  })

  it('补记旧日期不会把「最近看过」倒退回去', async () => {
    const s = await setup(12)
    const recent = new Date(2026, 10, 20, 12).getTime()
    await db.seasons.update(s.id, { lastWatchedAt: recent })

    await applyProgress({
      seasonId: s.id, toEp: 3, source: 'backfill',
      watchedAt: new Date(2026, 1, 1, 12).getTime(),
    })
    expect((await read(s.id)).lastWatchedAt).toBe(recent)
  })

  it('补记到最后一集，完成日期记的是观看那天', async () => {
    const s = await setup(12)
    const watchedAt = new Date(2025, 7, 15, 12).getTime()
    await applyProgress({
      seasonId: s.id, toEp: 12, source: 'backfill', watchedAt, datePrecision: 'month',
    })
    const after = await read(s.id)
    expect(after.finishedAt).toBe(watchedAt)
    expect(after.startedAt).toBe(watchedAt)
  })

  it('改历史日期会同步「最近看过」，但不改进度', async () => {
    const s = await setup(12)
    const r = await applyProgress({ seasonId: s.id, toEp: 4, source: 'tap' })
    const logId = r!.logId
    const newDate = new Date(2026, 3, 9, 12).getTime()

    await setLogWatchDate(logId, newDate, 'month')

    expect((await db.logs.get(logId))?.watchedAt).toBe(newDate)
    expect((await db.logs.get(logId))?.datePrecision).toBe('month')
    expect((await read(s.id)).lastWatchedAt).toBe(newDate)
    expect((await read(s.id)).watchedEps).toBe(4)
  })
})

it('批量补满历史看完记录只到已播，保留状态和历史日期', async () => {
  const { planOf, planProgress, runPlan } = await import('@/lib/reviewPlan')
  const { work, season } = await createWork({ title: '连载番', totalEps: 24, airedEps: 12 })
  const old = { status: 'done' as const, watchedEps: 4, startedAt: 1, lastWatchedAt: 2, finishedAt: 2, prevStatus: 'watching' as const }
  await db.seasons.update(season.id, old)
  const plan = planOf('补满', planProgress([work], [{ ...season, ...old }], 'short'))!
  expect(plan.actions[0].section.items[0].meta).toContain('4/12')
  await runPlan(plan, { 'progress:short': [season.id] })
  expect(await db.seasons.get(season.id)).toMatchObject({ ...old, watchedEps: 12 })
  expect(await db.logs.where('seasonId').equals(season.id).first()).toMatchObject({ source: 'fix', fromEp: 4, toEp: 12 })
})


describe('续看位置', () => {
  it('记录或清除分钟位置，不改已看集数、观看日期、状态或日志', async () => {
    const season = await setup()
    await applyProgress({ seasonId: season.id, toEp: 2, source: 'input' })
    const before = await read(season.id)
    const work = await db.works.get(before.workId)
    expect(await setResumePoint(season.id, { episode: 3, seconds: 754 })).toBe(true)
    expect(await read(season.id)).toEqual({ ...before, resume: { episode: 3, seconds: 754 }, resumeAt: expect.any(Number) })
    expect(await db.works.get(before.workId)).toEqual(work)
    expect(await db.logs.count()).toBe(1)
    expect(await setResumePoint(season.id, null)).toBe(true)
    expect((await read(season.id)).resume).toBeNull()
  })

  it('拒绝已看、未播和无效位置；追到该集后清除，不在调回进度时恢复', async () => {
    const season = await setup()
    await db.seasons.update(season.id, { airedEps: 5 })
    await applyProgress({ seasonId: season.id, toEp: 2, source: 'input' })
    for (const point of [{ episode: 2, seconds: 10 }, { episode: 6, seconds: 10 }, { episode: 3, seconds: -1 }, { episode: 3.5, seconds: 8 }]) {
      expect(await setResumePoint(season.id, point)).toBe(false)
    }
    await setResumePoint(season.id, { episode: 4, seconds: 10 })
    await applyProgress({ seasonId: season.id, toEp: 3, source: 'tap' })
    expect((await read(season.id)).resume?.episode).toBe(4)
    const completed = await applyProgress({ seasonId: season.id, toEp: 4, source: 'tap' })
    expect((await read(season.id)).resume).toBeNull()
    await undoLog(completed!.logId)
    expect((await read(season.id)).resume).toBeNull()
  })

  it('电影只记正片，在没有集数资料时也可记时间，标看完后清除', async () => {
    const { season } = await createWork({ title: '电影测试', type: 'movie', totalEps: null })
    expect(await setResumePoint(season.id, { episode: 2, seconds: 60 })).toBe(false)
    expect(await setResumePoint(season.id, { episode: 1, seconds: 4321 })).toBe(true)
    await setSeasonStatus(season.id, 'done')
    expect((await read(season.id)).resume).toBeNull()
    expect((await read(season.id)).watchedEps).toBe(1)
  })
})
