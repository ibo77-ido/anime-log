import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db, uid } from '@/db'
import { applyProgress } from '@/lib/progress'
import { splitStandaloneSeasons } from '@/lib/series'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
})

/** 复刻「沧元图被一键收全 5 季」时写坏的数据 */
async function badLibrary() {
  const { work, season } = await createWork({
    title: '沧元图', source: 'bgm', sourceId: 403607,
    totalEps: 26, airedEps: 26, status: 'watching',
  })
  await db.seasons.update(season.id, { label: '沧元图', watchedEps: 10 })

  const add = async (id: number, title: string, order: number, watched: number) => {
    const sid = uid('s_bad_')
    await db.seasons.add({
      id: sid, workId: work.id, label: title, order,
      totalEps: 7, airedEps: 7, watchedEps: watched, status: 'watching',
      prevStatus: null, startedAt: null, finishedAt: null, lastWatchedAt: Date.now(),
      updatedAt: Date.now(), source: 'bgm', sourceId: id, biliSeasonId: null,
    })
    return sid
  }
  const spin1 = await add(516413, '元初山番外篇', 2, 3)
  const spin2 = await add(469416, '东宁府番外篇', 3, 1)
  await add(458935, '第二季', 4, 0)
  await add(575244, '第三季', 5, 0)

  // 给番外记一次进度，验证拆分后日志还挂在同一个 seasonId 上
  await applyProgress({ seasonId: spin1, toEp: 4, source: 'tap' })

  return { work, first: season.id, spin1, spin2 }
}

describe('把混入正片的番外拆成独立作品', () => {
  it('拆出的季各自成一部作品，观看记录跟着走', async () => {
    const { work, spin1, spin2 } = await badLibrary()
    const beforeLogs = await db.logs.where('seasonId').equals(spin1).count()
    expect(beforeLogs).toBeGreaterThan(0)

    const n = await splitStandaloneSeasons([
      { seasonId: spin1, title: '沧元图 元初山番外篇' },
      { seasonId: spin2, title: '沧元图 东宁府番外篇' },
    ])
    expect(n).toBe(2)

    const s1 = await db.seasons.get(spin1)
    const s2 = await db.seasons.get(spin2)
    expect(s1).toBeDefined()
    expect(s2).toBeDefined()
    expect(s1!.workId).not.toBe(work.id)
    expect(s2!.workId).not.toBe(work.id)
    expect(s1!.workId).not.toBe(s2!.workId)

    // 进度、状态、集数、来源 id 原样保留
    expect(s1!.watchedEps).toBe(4)
    expect(s2!.watchedEps).toBe(1)
    expect(s1!.sourceId).toBe(516413)
    expect(s1!.status).toBe('watching')

    // 新作品用数据源给的真实标题
    expect((await db.works.get(s1!.workId))!.title).toBe('沧元图 元初山番外篇')

    // 日志按 seasonId 归属，拆完还在
    expect(await db.logs.where('seasonId').equals(spin1).count()).toBe(beforeLogs)
  })

  it('原作品剩下的季重新排号，不留空洞', async () => {
    const { work, spin1, spin2 } = await badLibrary()
    await splitStandaloneSeasons([
      { seasonId: spin1, title: '沧元图 元初山番外篇' },
      { seasonId: spin2, title: '沧元图 东宁府番外篇' },
    ])
    const rest = await db.seasons.where('workId').equals(work.id).toArray()
    expect(rest.map((s) => s.order).sort()).toEqual([1, 2, 3])
  })

  it('只拆传进来的季，正片一季不动', async () => {
    const { work, first, spin1 } = await badLibrary()
    await splitStandaloneSeasons([
      { seasonId: spin1, title: '沧元图 元初山番外篇' },
    ])
    const f = await db.seasons.get(first)
    expect(f!.workId).toBe(work.id)
    expect(f!.watchedEps).toBe(10)
  })

  it('空的拆分请求什么都不做', async () => {
    const { work } = await badLibrary()
    expect(await splitStandaloneSeasons([])).toBe(0)
    expect(await db.seasons.where('workId').equals(work.id).count()).toBe(5)
  })
})
