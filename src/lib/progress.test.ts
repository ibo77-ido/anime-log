import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWork, db, moveSeasonTo } from '@/db'
import { adjacentMainSeason, applyProgress, completeProgress, setLogWatchDate, setResumePoint, setSeasonStatus, setTotalEps, startNextSeason, undoLog } from '@/lib/progress'
import { manualContinuation, setManualContinuation } from '@/lib/seasonContinuation'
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

describe('末集接续', () => {
  afterEach(() => vi.unstubAllGlobals())

  function manualMode() {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value) })
    expect(manualContinuation()).toBe(false)
    expect(setManualContinuation(true)).toBe(true)
  }

  async function series(current: Partial<Season>, others: Partial<Season>[]) {
    const first = await setup(2)
    const siblings = others.map((other, i): Season => ({
      ...first, id: first.id + '-' + i, order: i + 2, ...other,
    }))
    await db.seasons.bulkAdd(siblings)
    await db.seasons.update(first.id, { status: 'watching', ...current })
    return [await read(first.id), ...siblings]
  }

  async function finish(season: Season) {
    const change = await applyProgress({ seasonId: season.id, toEp: 2, source: 'tap' })
    expect(change?.atEnd).toBe(true)
    const completion = await completeProgress(change!.logId)
    expect(completion).toMatchObject({ logId: change!.logId, label: season.label, workId: season.workId })
    expect(await read(season.id)).toMatchObject({ status: 'done', watchedEps: 2, progressAt: completion!.version })
    return completion!
  }

  it('S1、SP、S2：跳过番外，只启动 S2，撤销时只还原本次联动', async () => {
    const [first, sp, second] = await series({}, [{ label: '番外 SP', kind: 'extra' }, { label: 'S2' }])
    const completion = await finish(first)
    const started = await read(second.id)
    expect(started).toMatchObject({ status: 'watching', watchedEps: 0, progressAt: expect.any(Number) })
    expect(completion.next).toEqual({ id: second.id, label: 'S2', startedVersion: started.progressAt })
    expect(await read(sp.id)).toEqual(sp)
    expect(await undoLog(completion.logId, completion)).toBe(true)
    expect(await read(first.id)).toMatchObject({ status: 'watching', watchedEps: 0 })
    expect(await read(second.id)).toMatchObject({ status: 'wish', watchedEps: 0 })
    expect(await read(sp.id)).toEqual(sp)
  })

  it('手动接续只提供同作唯一正季，忽略不改下一季，明确开始只改该季状态且保留原日志', async () => {
    manualMode()
    const [first, sp, second] = await series({ label: 'S1' }, [{ label: 'SP', kind: 'extra' }, { label: '第二季' }])
    const completed = await finish(first)
    expect(completed.next).toMatchObject({ id: second.id, label: '第二季', startedVersion: null, manual: expect.any(String) })
    expect(await read(second.id)).toEqual(second)
    const before = [await db.logs.toArray(), await db.works.toArray(), await read(first.id), await read(sp.id)]
    expect(await Promise.all([startNextSeason(completed), startNextSeason(completed)])).toEqual([true, false])
    expect(await read(second.id)).toMatchObject({ status: 'watching', watchedEps: 0, startedAt: null, lastWatchedAt: null })
    expect([await db.logs.toArray(), await db.works.toArray(), await read(first.id), await read(sp.id)]).toEqual(before)
    const started = await read(second.id)
    expect(await undoLog(completed.logId, completed)).toBe(true)
    expect(await read(second.id)).toEqual(started)
    expect(await startNextSeason(completed)).toBe(false)
    expect(await db.logs.count()).toBe(0)
  })

  it.each(['目标版本更新', '已开始', '新增同号', '改成下篇', '同名替换', '撤销前季', '关闭开关', '移除作品'])(
    '手动接续后置核对：%s 不让旧入口改动任何一张表', async change => {
      manualMode()
      const [first, second] = await series({}, [{ label: '第二季' }])
      const completed = await finish(first)
      expect(completed.next?.manual).toBeTruthy()
      if (change === '目标版本更新') await db.seasons.update(second.id, { updatedAt: second.updatedAt + 1 })
      if (change === '已开始') await applyProgress({ seasonId: second.id, source: 'tap', delta: 1 })
      if (change === '新增同号') await db.seasons.add({ ...second, id: 's_branch' })
      if (change === '改成下篇') await db.seasons.update(second.id, { label: '第二季 下篇' })
      if (change === '同名替换') {
        await db.seasons.delete(second.id)
        await db.seasons.add({ ...second, id: 's_new' })
      }
      if (change === '撤销前季') expect(await undoLog(completed.logId, completed)).toBe(true)
      if (change === '关闭开关') expect(setManualContinuation(false)).toBe(true)
      if (change === '移除作品') await db.works.update(first.workId, { deletedAt: Date.now() })
      const snapshot = () => Promise.all([db.works.toArray(), db.seasons.toArray(), db.logs.toArray(), db.graves.toArray()])
      const before = await snapshot()
      expect(await startNextSeason(completed)).toBe(false)
      expect(await snapshot()).toEqual(before)
    })

  it.each(['由手动切为自动', '由自动切为手动', '同名新季替换'])('延时结算前%s，仍只完成本季', async change => {
    manualMode()
    const [first, second] = await series({}, [{ label: '第二季' }])
    if (change !== '由手动切为自动') setManualContinuation(false)
    const result = await applyProgress({ seasonId: first.id, delta: 2, source: 'tap' })
    if (change === '同名新季替换') {
      await db.seasons.delete(second.id)
      await db.seasons.add({ ...second, id: 's_new' })
    } else setManualContinuation(!manualContinuation())
    const completion = await completeProgress(result!.logId, undefined, result!.continuation)
    expect(completion?.continuationChanged).toBe(true)
    expect(completion?.next).toBeUndefined()
    expect((await read(first.id)).status).toBe('done')
    expect((await read(change === '同名新季替换' ? 's_new' : second.id)).status).toBe('wish')
  })

  it('手动接续不提供已在追、同名其他作品的第二季，也不跨过缺季', async () => {
    manualMode()
    const [first, third] = await series({}, [{ label: 'S3' }])
    const unrelated = { ...await setup(), label: '第二季' }
    await db.seasons.put(unrelated)
    expect(adjacentMainSeason(first.id, [unrelated, first, third], 'tv')).toBeUndefined()
    expect((await finish(first)).next).toBeUndefined()
    const [s1, s2] = await series({}, [{ label: '第二季', status: 'watching' }])
    expect((await finish(s1)).next?.manual).toBeUndefined()
    expect(await read(s2.id)).toEqual(s2)
  })

  it('手动把第二季移到第一季前，仍接第二季；独立记录后撤销第一季不回退第二季', async () => {
    const [first, second, third] = await series({ label: 'S1' }, [{ label: '第二季' }, { label: 'S3' }])
    expect(await moveSeasonTo(second.id, 0)).toBe(true)
    const completion = await finish(first)
    expect(completion.next).toMatchObject({ id: second.id, startedVersion: expect.any(Number) })
    const added = await applyProgress({ seasonId: second.id, delta: 1, source: 'tap' })
    const independent = await read(second.id)
    expect(independent).toMatchObject({ status: 'watching', watchedEps: 1 })
    expect(await undoLog(completion.logId, completion)).toBe(true)
    expect(await read(second.id)).toEqual(independent)
    expect(await read(third.id)).toEqual(third)
    expect(await db.logs.toCollection().primaryKeys()).toEqual([added!.logId])
  })

  it('唯一紧邻正季已有进度时仍返回 next，不重复启动或改写它', async () => {
    const [second, third] = await series({ label: '第 2 季' }, [{ label: 'S3', status: 'watching', watchedEps: 1 }])
    const completion = await finish(second)
    expect(completion.next).toEqual({ id: third.id, label: third.label, startedVersion: null })
    expect(await read(third.id)).toEqual(third)
    expect(await undoLog(completion.logId, completion)).toBe(true)
    expect(await read(third.id)).toEqual(third)
  })

  it('季名为空但来源明确标出相邻季号时可以接续', async () => {
    const [first, second] = await series({ label: '', sourceTitle: '测试番 S1' }, [
      { label: '', sourceTitle: '测试番 Season 2' },
    ])
    const completion = await finish(first)
    expect(completion.next).toMatchObject({ id: second.id, startedVersion: expect.any(Number) })
    expect(await read(second.id)).toMatchObject({ status: 'watching', watchedEps: 0 })
  })

  it.each<[string, Partial<Season>, Partial<Season>[]]>([
    ['S1 缺 S2 只有 S3', {}, [{ label: 'S3', order: 3 }]],
    ['带季号的番外', {}, [{ label: 'S2', kind: 'extra' }]],
    ['旧记录未标番外', {}, [{ label: '第二季 SP', kind: undefined }]],
    ['完成番外', { kind: 'extra', label: 'S1' }, [{ label: 'S2' }]],
    ['本季无编号', { label: '序章' }, [{ label: 'S2' }]],
    ['后继无编号', {}, [{ label: '下篇' }]],
    ['后继空名', {}, [{ label: '' }]],
    ['相同季号的后继分支，即使只有一条想看', {}, [{ label: 'S2' }, { label: '第二季', status: 'watching' }]],
    ['本季也有同号分支', {}, [{ label: 'S1' }, { label: 'S2' }]],
    ['季号与来源冲突', {}, [{ label: 'S2', sourceTitle: '测试番 第三季' }]],
    ['单条标题包含两季', {}, [{ label: 'S2 / S3' }]],
    ['季号超出安全整数范围', { label: '第 9007199254740992 季' }, [{ label: 'S2' }]],
    ['下一季的分篇', {}, [{ label: 'S2 Part 2' }]],
    ['中文编号分篇', {}, [{ label: '第二季 下篇' }]],
    ['期号不是明确季号', {}, [{ label: '第2期' }]],
    ['编号篇章不是明确季号', {}, [{ label: '第二篇章' }]],
  ])('%s：只完成本季，不返回 next，不改动其他季', async (_, current, others) => {
    const [season, ...siblings] = await series(current, others)
    const completion = await finish(season)
    expect(completion.next).toBeUndefined()
    expect(await db.seasons.bulkGet(siblings.map(s => s.id))).toEqual(siblings)
  })

  it('助手回执不记录隔季联动，重试和撤销都不影响 S3 的独立进度', async () => {
    const [first, third] = await series({}, [{ label: 'S3' }])
    const change = await applyProgress({ seasonId: first.id, toEp: 2, source: 'input' })
    const { logId } = change!
    const id = 'receipt-' + logId
    await db.assistantReceipts.add({ id, savedAt: Date.now(), pendingAt: Date.now(), result: { message: '已记录', progress: change! } })
    const completion = await completeProgress(logId, id)
    expect(completion?.logId).toBe(logId)
    expect(completion?.next).toBeUndefined()
    expect(await db.assistantReceipts.get(id)).toMatchObject({ pendingAt: null, completion })
    expect(await read(third.id)).toEqual(third)
    await applyProgress({ seasonId: third.id, delta: 1, source: 'tap' })
    const independent = await read(third.id)
    expect(await completeProgress(logId, id)).toEqual(completion)
    expect(await undoLog(logId, undefined, id)).toBe(true)
    expect(await read(third.id)).toEqual(independent)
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
