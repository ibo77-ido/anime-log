import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWork, db, deleteSeason } from '@/db'
import type { ProgressLog, SeasonRow } from '@/types'
import { changeRecord, draftRecord, saveRecord } from './mediaStore'
import { applyProgress } from './progress'
import { readJournal } from './r7Journal'
import { dateKeyOf, parseWatchDate, watchDateOf } from './watchdate'
import { activeEvents } from './workConnections'
import { allTime, buildTrail, filterTrail, recordedTime, reviewTrail, trailRange, type TrailData, type TrailFilter } from './trail'
import { backfillTrail, correctTrailDate, readTrailData, trailDate, undoTrailChange, undoTrailProgress } from './trailStore'

const empty: TrailData = { logs: [], trash: [], deleted: [], events: [] }
const ts = (day: string) => parseWatchDate(day)!.ts
const filter: TrailFilter = { ...allTime, range: 'all', mode: 'log', category: 'all' }
const log = (id: string, fromEp: number, toEp: number, day: string, at: number, source: ProgressLog['source'] = 'tap'): ProgressLog => ({
  id, seasonId: 's', fromEp, toEp, at, source, watchedAt: ts(day), datePrecision: parseWatchDate(day)!.precision,
})
const anime = async (): Promise<SeasonRow> => ({ ...await createWork({ title: '同名', totalEps: 12, airedEps: 8 }), multi: true })
const novel = (edition = '甲版') => saveRecord({ ...draftRecord('novel', '同名'), edition })

beforeEach(async () => {
  await Promise.all([db.logs.clear(), db.mediaShelf.clear(), db.recordEvents.clear(), db.seasonTrash.clear(), db.graves.clear(), db.works.clear(), db.seasons.clear()])
})

describe('发生日期与回顾', () => {
  it('近七天含尾日，上个月跨年及闰日正确，自选范围不允许倒置', () => {
    expect(trailRange({ ...filter, range: 'week' }, '2024-03-01')).toEqual({ from: '2024-02-24', to: '2024-03-01' })
    expect(trailRange({ ...filter, range: 'previous' }, '2024-03-31')).toEqual({ from: '2024-02-01', to: '2024-02-29' })
    expect(trailRange({ ...filter, range: 'previous' }, '2024-01-01')).toEqual({ from: '2023-12-01', to: '2023-12-31' })
    expect(trailRange({ ...filter, range: 'custom', from: '2024-01-02', to: '2024-01-01' }, '2024-03-01')).toBeNull()
    const morning = new Date(2024, 2, 1, 7).getTime()
    expect(trailDate('2024-03-01', false, morning).ts).toBe(morning)
    expect(() => trailDate('2024-03-02', true, morning)).toThrow('今天')
    expect(() => trailDate('2024-02', false, morning)).toThrow('有效')
    expect(() => trailDate('2024-02-30', true, morning)).toThrow('有效')
  })

  it('全局先消解动画撤销，按发生日期排序，月年记录只归入完整覆盖范围', () => {
    const logs = [log('1', 0, 2, '2024-02-22', 1), log('2', 2, 3, '2024-02-10', 2),
      log('3', 3, 2, '2024-03-01', 3, 'undo'), log('4', 2, 4, '2024-02', 4), log('5', 4, 5, '2024', 5),
      log('6', 5, 6, '2024-02-11', 6, 'backfill'), log('7', 6, 5, '2024-02-18', 7, 'fix'), log('8', 5, 0, '2024-02-19', 8, 'reset')]
    const trail = buildTrail([], [], { ...empty, logs }, true)
    const feb = filterTrail(trail, { from: '2024-02-01', to: '2024-02-29' }, 'anime')
    expect(feb.entries.map(e => e.id)).toEqual(['log:1', 'log:6', 'log:4'])
    expect(feb.partial).toBe(1)
    expect(filterTrail(trail, { from: '2024-02-01', to: '2024-02-01' }, 'all')).toMatchObject({ entries: [], partial: 2 })
    expect(filterTrail(trail, allTime, 'manga').entries).toHaveLength(0)
    expect(reviewTrail(trail.entries)).toMatchObject({ coarse: 2, anime: { activeDays: 2 } })
  })

  it('旧书只提示历史缺口，进度回退按净数；不从卷页或跳号推断连续章节', async () => {
    const a = await novel(), b = await novel('乙版')
    const legacy = { ...a, position: { ...a.position, number: 6 } }
    await db.mediaShelf.put(legacy)
    const initial = buildTrail([], [legacy, b], empty, true)
    expect(initial.entries).toHaveLength(0)
    expect(initial.gaps).toEqual([legacy])
    const other = await saveRecord(draftRecord('manga', '同名'))
    const series = await saveRecord(draftRecord('series', '同名'))
    await backfillTrail({ kind: 'shelf', row: legacy }, '2024-01-01', { ...legacy.position, number: 24, part: '番外' })
    await backfillTrail({ kind: 'shelf', row: b }, '2024-01-02', { ...b.position, number: 2 })
    await backfillTrail({ kind: 'shelf', row: other }, '2024-01-02', { ...other.position, number: 33 })
    await backfillTrail({ kind: 'shelf', row: series }, '2024-01-03', { ...series.position, number: 5 })
    const data = await readTrailData(true)
    data.logs = [log('a', 0, 5, '2024-01-01', 1), log('b', 5, 4, '2024-01-02', 2)]
    const trail = buildTrail([], await db.mediaShelf.toArray(), data, true)
    const result = reviewTrail(trail.entries)
    expect(trail.gaps.map(g => g.id)).toEqual([a.id])
    expect(result.anime.episodes).toBe(4)
    expect(result.units).toEqual(new Map([['集', 1], ['章', 2], ['话', 1]]))
    expect(result.targets).toHaveLength(5)
    expect(filterTrail(trail, allTime, 'novel').entries.map(e => e.target)).toEqual([`record:${b.id}`, `record:${a.id}`])
  })

  it('试用关闭连事件表也不查询，旧订阅、历史缺口与目标标题不泄露', async () => {
    const row = await novel()
    await changeRecord(row, { action: 'progress', position: { ...row.position, number: 8 } })
    const data = await readTrailData(true)
    const query = vi.spyOn(db.recordEvents, 'toArray')
    try {
      expect((await readTrailData(false)).events).toEqual([])
      expect(query).not.toHaveBeenCalled()
      expect(buildTrail([], await db.mediaShelf.toArray(), data, false)).toEqual({ entries: [], gaps: [], undated: 0 })
    } finally { query.mockRestore() }
  })

  it('只导入了动画集数时保留当前位置，不把导入当天记成观看日', async () => {
    const row = await anime()
    await applyProgress({ seasonId: row.season.id, source: 'import', toEp: 4 })
    const imported = (await db.seasons.get(row.season.id))!
    expect(imported.watchedEps).toBe(4)
    const data = await readTrailData(false)
    expect(data.logs).toHaveLength(1)
    const [log] = data.logs
    expect(log).toMatchObject({ source: 'import', datePrecision: 'day', toEp: 4 })
    const trail = buildTrail([{ ...row, season: imported }], [], data, false)
    expect(trail.entries).toEqual([])
    expect(filterTrail(trail, allTime, 'anime')).toMatchObject({ undated: 1 })
    const dated = buildTrail([row], [], { ...data, logs: [
      { ...log, watchedAt: ts('2024-02-02'), updatedAt: log.at + 1 },
      { ...log, id: 'confirmed-month', watchedAt: ts('2024-02'), datePrecision: 'month', fromEp: 4, toEp: 6 },
    ] }, false)
    expect(dated.entries.map(e => dateKeyOf(e.date))).toEqual(['2024-02-02', '2024-02'])
  })

  it('只计真正写入的集、期、播出日、章、话、页码和播放位置，各类分列', async () => {
    const animeRow = await anime()
    await backfillTrail({ kind: 'anime', row: animeRow }, '2024-03-01', 4)
    const series = await saveRecord(draftRecord('series', '雾中电台'))
    const variety = await saveRecord(draftRecord('variety', '夜间茶会'))
    const dateOnly = await saveRecord(draftRecord('variety', '窗外有声'))
    const a = await novel(), b = await novel('乙版')
    const comic = await saveRecord(draftRecord('manga', '雾中电台'))
    if (!('seconds' in series.position) || !('date' in dateOnly.position) || !('page' in a.position)) throw new Error('夹具位置类型不符')
    await backfillTrail({ kind: 'shelf', row: series }, '2024-03-01', { ...series.position, number: 7, seconds: 145 })
    await backfillTrail({ kind: 'shelf', row: variety }, '2024-03-01', { ...variety.position, number: 2 })
    await backfillTrail({ kind: 'shelf', row: dateOnly }, '2024-03-01', { ...dateOnly.position, date: '2024-02-21' })
    const aFirst = await backfillTrail({ kind: 'shelf', row: a }, '2024-03-01', { ...a.position, number: 6, page: 50 })
    if (aFirst.ref.kind !== 'shelf' || !('page' in aFirst.ref.row.position)) throw new Error('需要阅读位置')
    await backfillTrail({ kind: 'shelf', row: aFirst.ref.row }, '2024-03-02', { ...aFirst.ref.row.position, page: 53 })
    await backfillTrail({ kind: 'shelf', row: b }, '2024-03-01', { ...b.position, number: 2 })
    await backfillTrail({ kind: 'shelf', row: comic }, '2024-03-01', { ...comic.position, number: 9 })

    const trail = buildTrail([animeRow], await db.mediaShelf.toArray(), await readTrailData(true), true)
    const review = reviewTrail(trail.entries)
    expect(review.anime.episodes).toBe(4)
    expect(review.units).toEqual(new Map([
      ['集', 1], ['期', 1], ['日期', 1], ['章', 2], ['话', 1], ['页', 2], ['播放位置', 1],
    ]))
    expect(review.count).toBe(8)
    expect(review.targets).toHaveLength(7)
  })
})

describe('动画沿用原日志、校正与墓碑', () => {
  it('按原季补记跨月，修正后移出本月，撤销日期恢复原精度且不新增日志', async () => {
    const row = await anime()
    const first = await backfillTrail({ kind: 'anime', row }, '2024-02', 4)
    const change = await correctTrailDate(first.ref, '2024-03-01')
    expect((await db.seasons.get(row.season.id))?.watchedEps).toBe(4)
    const trail = buildTrail([row], [], await readTrailData(false), false)
    expect(filterTrail(trail, { from: '2024-02-01', to: '2024-02-29' }, 'all').entries).toEqual([])
    await undoTrailChange(change)
    const logs = await db.logs.toArray()
    expect(logs).toHaveLength(1)
    expect(dateKeyOf(watchDateOf(logs[0]))).toBe('2024-02')
    expect(logs[0].source).toBe('backfill')
    expect(await db.recordEvents.count()).toBe(0)
    await expect(undoTrailChange(change)).rejects.toThrow('变化')
  })

  it('不接受静默截断；正常撤销走原墓碑；有更新的进度不撤销', async () => {
    const row = await anime()
    await expect(backfillTrail({ kind: 'anime', row }, '2024-01-01', 10)).rejects.toThrow('已播')
    expect(await db.logs.count()).toBe(0)
    const first = await backfillTrail({ kind: 'anime', row }, '2024-01-01', 3)
    await undoTrailChange(first)
    expect(await db.logs.count()).toBe(0)
    expect(await db.graves.count()).toBe(1)
    const next = await backfillTrail({ kind: 'anime', row: { ...row, season: (await db.seasons.get(row.season.id))! } }, '2024-01-02', 4)
    await applyProgress({ seasonId: row.season.id, source: 'tap', delta: 1 })
    await expect(undoTrailChange(next)).rejects.toThrow('变化')
    expect((await db.seasons.get(row.season.id))?.watchedEps).toBe(5)
  })

  it('普通点按带幂等号仍可撤销；回执类命令不走此入口，撤销后重放不复活', async () => {
    const row = await anime()
    const command = { seasonId: row.season.id, commandId: 'tap_first', source: 'tap' as const, delta: 1 }
    const result = await applyProgress(command)
    row.season = (await db.seasons.get(row.season.id))!
    const data = await readTrailData(false)
    const [entry] = buildTrail([row], [], data, false).entries
    expect(entry.canUndo).toBe(true)
    expect(buildTrail([row], [], { ...data, logs: [{ ...data.logs[0], id: 'l_cmd_other' }] }, false).entries[0].canUndo).toBe(false)
    await undoTrailProgress(entry.ref!)
    expect(await db.graves.get(result!.logId)).toBeTruthy()
    expect(await applyProgress(command)).toBeNull()
    expect((await db.seasons.get(row.season.id))!.watchedEps).toBe(0)
  })

  it('单季移除和整作移除均只读，只认原目标 ID', async () => {
    const first = await anime(), second = await anime(), active = await anime()
    const a = await backfillTrail({ kind: 'anime', row: first }, '2024-01-01', 1)
    const b = await backfillTrail({ kind: 'anime', row: second }, '2024-01-02', 2)
    await deleteSeason(first.season.id)
    await db.works.update(second.work.id, { deletedAt: Date.now() })
    const trail = buildTrail([active], [], await readTrailData(false), false)
    expect(trail.entries.map(e => e.target)).toEqual([`season:${second.season.id}`, `season:${first.season.id}`])
    expect(trail.entries.every(e => !e.ref && !e.canUndo)).toBe(true)
    expect(reviewTrail(trail.entries)).toMatchObject({ count: 1, archived: 1 })
    for (const { ref } of [a, b]) await expect(correctTrailDate(ref, '2024-02-01')).rejects.toThrow('变化')
  })
})

describe('版本事件与并发保护', () => {
  it('补记只写一个版本，撤销关联原事件，跨月不重复统计', async () => {
    const a = await novel(), b = await novel('乙版')
    const first = await backfillTrail({ kind: 'shelf', row: a }, '2024-01-01', { ...a.position, number: 3 })
    expect((await db.mediaShelf.get(b.id))?.position.number).toBe(0)
    expect(await db.recordEvents.count()).toBe(1)
    await undoTrailProgress(first.ref)
    const events = await db.recordEvents.orderBy('updatedAt').toArray()
    expect(events[1].undoOf).toBe(events[0].id)
    expect(activeEvents(events)).toHaveLength(0)
    expect(buildTrail([], await db.mediaShelf.toArray(), await readTrailData(true), true)).toEqual({ entries: [], gaps: [], undated: 0 })
    await expect(undoTrailProgress(first.ref)).rejects.toThrow('变化')
  })

  it('版本日期修正、撤销与快照兼容，不改当前位置、不造第二条足迹', async () => {
    const row = await novel()
    const added = await backfillTrail({ kind: 'shelf', row }, '2024-01-01', { ...row.position, number: 4 })
    const [original] = await db.recordEvents.toArray()
    const edit = await correctTrailDate(added.ref, '2024-02-02')
    expect((await db.mediaShelf.get(row.id))?.progressAt).toBe(original.updatedAt)
    const events = (await readJournal()).recordEvents
    expect(events).toHaveLength(1)
    expect(events[0].occurredAt).toBe(ts('2024-02-02'))
    expect(events[0].updatedAt).toBeGreaterThan(original.updatedAt)
    expect(recordedTime(events[0])).toBe(original.updatedAt)
    await expect(undoTrailChange(added)).rejects.toThrow('变化')
    await undoTrailChange(edit)
    const [restored] = (await readJournal()).recordEvents
    expect(restored).toMatchObject({ id: original.id, occurredAt: original.occurredAt, recordedAt: original.updatedAt })
    expect(restored.updatedAt).toBeGreaterThan(events[0].updatedAt)
    await expect(undoTrailChange(edit)).rejects.toThrow('变化')
    const [entry] = buildTrail([], await db.mediaShelf.toArray(), await readTrailData(true), true).entries
    expect(entry.canUndo).toBe(true)
    await undoTrailProgress(entry.ref!)
    const after = (await readJournal()).recordEvents
    expect(after).toHaveLength(2)
    expect(after.find(e => e.undoOf)?.undoOf).toBe(original.id)
    expect(activeEvents(after)).toEqual([])
    expect((await db.mediaShelf.get(row.id))?.position).toEqual(row.position)
  })

  it('后续进度使旧修正回执失效，不能覆盖其他窗口的更改', async () => {
    const row = await novel()
    const added = await backfillTrail({ kind: 'shelf', row }, '2024-01-01', { ...row.position, number: 4 })
    const edit = await correctTrailDate(added.ref, '2024-02-02')
    const current = (await db.mediaShelf.get(row.id))!
    const next = await changeRecord(current, { action: 'progress', position: { ...current.position, number: 5 } })
    await expect(undoTrailChange(edit)).rejects.toThrow('变化')
    await expect(undoTrailProgress(edit.ref)).rejects.toThrow('变化')
    const entries = buildTrail([], [next], await readTrailData(true), true).entries
    expect(entries).toHaveLength(2)
    expect(entries[1]).toMatchObject({ canUndo: false, date: { ts: ts('2024-02-02') } })
    expect(await db.mediaShelf.get(row.id)).toEqual(next)
  })

  it('并发后续、移除、同位置均不产生错误写入', async () => {
    const row = await novel()
    const first = await backfillTrail({ kind: 'shelf', row }, '2024-01-01', { ...row.position, number: 4 })
    const r = (await db.mediaShelf.get(row.id))!
    await expect(backfillTrail({ kind: 'shelf', row: r }, '2024-01-02', r.position)).rejects.toThrow('位置没有变化')
    const next = await changeRecord(r, { action: 'progress', position: { ...r.position, number: 5 } })
    await expect(undoTrailChange(first)).rejects.toThrow('变化')
    const entry = buildTrail([], [next], await readTrailData(true), true).entries[0]
    const trash = await changeRecord(next, { action: 'remove' })
    await expect(correctTrailDate(entry.ref!, '2024-02-01')).rejects.toThrow('变化')
    expect(buildTrail([], [trash], await readTrailData(true), true).entries.every(e => !e.ref)).toBe(true)
    expect(await db.recordEvents.count()).toBe(2)
    expect((await db.mediaShelf.get(row.id))?.position.number).toBe(5)
  })
})
