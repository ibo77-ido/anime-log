import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db'
import {
  absorbExtras,
  auditSeasons,
  clearMetaCache,
  mergeCrossWork,
  mergeTwins,
  type AuditPorts,
  type SeasonMeta,
} from '@/lib/seasonAudit'
import { displayLabel } from '@/lib/series'
import type { Season, Work } from '@/types'

/**
 * 「体检修不好沧元图」这一条的回归。
 *
 * 用户的原话：「还是合并不了，也就是数据体检还是修不好这个问题」。
 *
 * 旧体检只查 Bangumi 的 tags，而《沧元图 元初山番外篇》的 tags 里
 * 一个「番外」都没有（全是国产/玄幻/3D）——于是列不出来、点不了修。
 * 现在改成问数据源「这条 id 的真名是什么」，判两件事：
 * ① 真名说它不是季（番外/剧场版/前传/院线电影）→ 留在同组，标成 extra、不占季号
 * ② 两季的真名一模一样 → 同一季收了两遍 → 并成一季
 * 认不出来的不动。
 */

beforeEach(async () => {
  clearMetaCache()
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
})

const work = (id: string, title: string): Work => ({
  id,
  title,
  titleOriginal: null,
  aliases: [],
  type: 'tv',
  coverUrl: null,
  coverSeed: title,
  biliSeasonId: null,
  bgmId: null,
  pinned: false,
  deletedAt: null,
  yearSeason: null,
  createdAt: 1,
  updatedAt: 1,
})

const season = (p: {
  id: string
  workId: string
  label: string
  order: number
  sourceId?: number | null
  source?: 'bili' | 'bgm' | 'iqiyi'
  totalEps?: number | null
  watchedEps?: number
}): Season =>
  ({
    id: p.id,
    workId: p.workId,
    label: p.label,
    order: p.order,
    totalEps: p.totalEps ?? 12,
    airedEps: p.totalEps ?? 12,
    watchedEps: p.watchedEps ?? 0,
    status: 'wish',
    prevStatus: null,
    startedAt: null,
    finishedAt: null,
    lastWatchedAt: null,
    updatedAt: 1,
    source: p.source ?? 'bgm',
    sourceId: p.sourceId ?? null,
    biliSeasonId: null,
    coverUrl: null,
    episodes: null,
  }) as Season

/** 假数据源：真名 + 是不是独立作品 */
it('继续核对先查未排到的条目，再重试失败的，成功的不会再问', async () => {
  const works = [work('audit', '性能样本')]
  const seasons = Array.from({ length: 42 }, (_, i) => season({
    id: `audit${i}`, workId: 'audit', label: `第 ${i + 1} 季`, order: i + 1, source: 'bili', sourceId: 100 + i,
  }))
  const calls: number[] = []
  const api = ports({}, { async biliTitle(id) {
    calls.push(id)
    return id === 100 && calls.length === 1 ? '' : `性能样本 第 ${id} 季`
  } })
  expect(await auditSeasons(works, seasons, api)).toMatchObject({ checked: 39, remaining: 2, unverified: 1 })
  expect(calls).toHaveLength(40)
  calls.push(-1)
  expect(await auditSeasons(works, seasons, api)).toMatchObject({ checked: 42, remaining: 0, unverified: 0 })
  expect(calls.slice(41)).toEqual([140, 141, 100])
  await auditSeasons(works, seasons, api)
  expect(calls).toHaveLength(44)
})

it('Bangumi 不会挡住 B 站，关闭核对后不派发更多请求', async () => {
  let completeBgm: (map: Record<number, SeasonMeta>) => void = () => {}
  const bgm = new Promise<Record<number, SeasonMeta>>((resolve) => { completeBgm = resolve })
  const controller = new AbortController()
  const ids: number[] = []
  const api = ports({}, {
    bgmMeta: () => bgm,
    biliTitle: (id, signal) => {
      ids.push(id)
      return new Promise((resolve) => signal?.addEventListener('abort', () => resolve(''), { once: true }))
    },
  })
  const rows = Array.from({ length: 8 }, (_, i) => season({
    id: `queue${i}`, workId: 'queue', label: `第 ${i + 1} 季`, order: i + 1, sourceId: i + 61,
    source: i === 0 ? 'bgm' : 'bili',
  }))
  const pending = auditSeasons([work('queue', '并行样本')], rows, api, { signal: controller.signal })
  expect(ids).toEqual([62, 63, 64, 65])
  controller.abort()
  completeBgm({})
  await pending
  expect(ids).toHaveLength(4)
})

function ports(table: Record<number, SeasonMeta>, over: Partial<AuditPorts> = {}): AuditPorts {
  return {
    async bgmMeta(ids) {
      const out: Record<number, SeasonMeta> = {}
      for (const id of ids) if (table[id]) out[id] = table[id]
      return out
    },
    async biliTitle(id) {
      return table[id]?.title ?? ''
    },
    ...over,
  }
}

/** 沧元图：正片三季 + 四条不是季的（tags 里一个「番外」都没有） */
const CY: Record<number, SeasonMeta> = {
  403607: { title: '沧元图', standalone: false },
  458935: { title: '沧元图 第二季', standalone: false },
  575244: { title: '沧元图 第三季', standalone: false },
  516413: { title: '沧元图 元初山番外篇', standalone: true },
  469416: { title: '沧元图 东宁府番外篇', standalone: true },
  591580: { title: '沧元图前传 东宁府的夏天', standalone: true },
  516422: { title: '沧元图 院线电影', standalone: true },
}

async function seedCangyuan() {
  const w = work('w1', '沧元图')
  await db.works.add(w)
  await db.seasons.bulkAdd([
    season({ id: 's1', workId: 'w1', label: '第 1 季', order: 1, sourceId: 403607, watchedEps: 12 }),
    season({ id: 's2', workId: 'w1', label: '第 2 季', order: 2, sourceId: 458935 }),
    season({ id: 's3', workId: 'w1', label: '第 3 季', order: 3, sourceId: 575244 }),
    season({ id: 's4', workId: 'w1', label: '第 4 季', order: 4, sourceId: 516413, watchedEps: 3 }),
    season({ id: 's5', workId: 'w1', label: '第 5 季', order: 5, sourceId: 469416 }),
    season({ id: 's6', workId: 'w1', label: '第 6 季', order: 6, sourceId: 591580 }),
    season({ id: 's7', workId: 'w1', label: '第 7 季', order: 7, sourceId: 516422 }),
  ])
  return w
}

describe('核对（auditSeasons）', () => {
  it('tags 里没有「番外」也能靠真名认出来：四条不是季', async () => {
    await seedCangyuan()
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))

    expect(r.checked).toBe(7)
    expect(r.extras.map((e) => e.seasonId).sort()).toEqual(['s4', 's5', 's6', 's7'])
    expect(r.extras.map((e) => e.realTitle).sort()).toEqual(
      ['沧元图 东宁府番外篇', '沧元图 元初山番外篇', '沧元图前传 东宁府的夏天', '沧元图 院线电影'].sort()
    )
    expect(r.twins).toEqual([])
  })

  it('正片三季不会被误拆', async () => {
    await seedCangyuan()
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))
    expect(r.extras.some((e) => ['s1', 's2', 's3'].includes(e.seasonId))).toBe(false)
  })

  it('两个源各收了一份同一季：真名相同就列成一组', async () => {
    await db.works.add(work('w2', '沧元图'))
    await db.seasons.bulkAdd([
      season({ id: 'a1', workId: 'w2', label: '第 1 季', order: 1, sourceId: 403607, watchedEps: 5 }),
      season({ id: 'a2', workId: 'w2', label: '第 2 季', order: 2, sourceId: 458935 }),
      // 同一季从 B 站又收了一份：id 不同、源不同，真名一样
      season({ id: 'b2', workId: 'w2', label: '第二季', order: 3, sourceId: 900002, source: 'bili', watchedEps: 9 }),
    ])
    const table = { ...CY, 900002: { title: '沧元图 第二季', standalone: false } }
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(table))

    expect(r.extras).toEqual([])
    expect(r.twins).toHaveLength(1)
    // 进度多的先留下
    expect(r.twins[0].seasonIds).toEqual(['b2', 'a2'])
    expect(r.twins[0].realTitle).toBe('沧元图 第二季')
  })

  it.each(['五等分的新娘∬', '五等分的新娘'])('不会仅凭归一化标题把第 1 季和第 2 季当重复：%s', async (second) => {
    const library = [work('quints', '五等分的新娘')]
    const seasons = [
      season({ id: 'q1', workId: 'quints', order: 1, label: '第 1 季', sourceId: 201 }),
      season({ id: 'q2', workId: 'quints', order: 2, label: '第 2 季', sourceId: 202, source: 'bili' }),
    ]
    const r = await auditSeasons(library, seasons, ports({
      201: { title: '五等分的新娘', standalone: false },
      202: { title: second, standalone: false },
    }))
    expect(r.checked).toBe(2)
    expect(r.twins).toEqual([])
  })

  it('真名查不到就不判（不猜）', async () => {
    await db.works.add(work('w3', '某番'))
    await db.seasons.bulkAdd([
      season({ id: 'x1', workId: 'w3', label: '第 1 季', order: 1, sourceId: 111 }),
      season({ id: 'x2', workId: 'w3', label: '第 2 季', order: 2, sourceId: 222 }),
    ])
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports({}))
    expect(r.checked).toBe(0)
    expect(r.extras).toEqual([])
    expect(r.twins).toEqual([])
  })

  it('单季作品一条都不查', async () => {
    await db.works.add(work('w4', '单季番'))
    await db.seasons.add(season({ id: 'y1', workId: 'w4', label: '', order: 1, sourceId: 403607 }))
    let called = 0
    const r = await auditSeasons(
      await db.works.toArray(),
      await db.seasons.toArray(),
      ports(CY, {
        async bgmMeta() {
          called += 1
          return {}
        },
      })
    )
    expect(called).toBe(0)
    expect(r.checked).toBe(0)
  })
})

describe('并回（absorbExtras）', () => {
  it('番外留在同一组：标成 extra、显示自己的名字、不再占季号，进度和日志都不动', async () => {
    await seedCangyuan()
    await db.logs.add({ id: 'l1', seasonId: 's4', at: 2, from: 0, to: 3, kind: 'progress' } as never)
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))
    const res = await absorbExtras(r.extras)

    expect(res).toEqual({ moved: 0, marked: 4 })
    // 一部作品、七条季，没有散成四块
    expect(await db.works.count()).toBe(1)
    const rows = (await db.seasons.where('workId').equals('w1').toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(rows.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7'])
    // 正片保持 main（老数据没有这个字段，显示时按 main 算，这里一并接受）
    expect(rows.map((s) => (s.kind === 'extra' ? 'extra' : 'main'))).toEqual([
      'main',
      'main',
      'main',
      'extra',
      'extra',
      'extra',
      'extra',
    ])
    // 存量标签不改，番外回显数据源全名而非旧序号。
    expect(rows.map((s) => s.label)).toEqual([
      '第 1 季',
      '第 2 季',
      '第 3 季',
      '第 4 季',
      '第 5 季',
      '第 6 季',
      '第 7 季',
    ])
    // 季号：正片 1..3，番外排在后面 4..7（有号但不显示成「第 N 季」）
    expect(rows.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(rows.map((s) => displayLabel(s))).toEqual([
      '第 1 季',
      '第 2 季',
      '第 3 季',
      '沧元图 元初山番外篇',
      '沧元图 东宁府番外篇',
      '沧元图前传 东宁府的夏天',
      '沧元图 院线电影',
    ])
    // 进度、观看记录原样留着——并回不是删除
    expect((await db.seasons.get('s4'))?.watchedEps).toBe(3)
    expect((await db.logs.toArray())[0].seasonId).toBe('s4')
    expect(await db.graves.count()).toBe(0)
  })

  it('以前被拆成独立作品的番外，并回正片那一组，空掉的作品软删 + 留墓碑', async () => {
    await db.works.bulkAdd([
      work('w1', '沧元图'),
      work('w2', '沧元图 元初山番外篇'),
      work('w3', '沧元图 东宁府番外篇'),
    ])
    await db.seasons.bulkAdd([
      season({ id: 's1', workId: 'w1', label: '第 1 季', order: 1, sourceId: 403607, watchedEps: 12 }),
      season({ id: 's4', workId: 'w2', label: '元初山番外篇', order: 1, sourceId: 516413, watchedEps: 3 }),
      season({ id: 's5', workId: 'w3', label: '东宁府番外篇', order: 2, sourceId: 469416 }),
    ])
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))
    const res = await absorbExtras(r.extras)

    expect(res).toEqual({ moved: 2, marked: 0 })
    const rows = (await db.seasons.where('workId').equals('w1').toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(rows.map((s) => s.id)).toEqual(['s1', 's4', 's5'])
    expect(rows.map((s) => (s.kind === 'extra' ? 'extra' : 'main'))).toEqual([
      'main',
      'extra',
      'extra',
    ])
    // 人给的季名（「元初山番外篇」）不碰
    expect(rows.map((s) => s.label)).toEqual(['第 1 季', '元初山番外篇', '东宁府番外篇'])
    expect((await db.seasons.get('s4'))?.watchedEps).toBe(3)
    // 空掉的两部软删 + 墓碑，免得同步又把它们送回来
    for (const id of ['w2', 'w3']) {
      expect((await db.works.get(id))?.deletedAt).toBeTruthy()
      expect((await db.graves.toArray()).some((g) => g.id === id)).toBe(true)
    }
  })

  it('并回之后再核对一遍：什么都不该剩下（幂等）', async () => {
    await seedCangyuan()
    const first = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))
    await absorbExtras(first.extras)
    const again = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))
    expect(again.extras).toEqual([])
  })

  it('Re:从零旧库里被写成第 5 季的番外，按来源短标题恢复显示', async () => {
    const main = work('re', 'Re:从零开始的异世界生活')
    await db.works.add(main)
    await db.seasons.bulkAdd([
      season({ id: 'main', workId: main.id, label: '第二季', order: 1, sourceId: 21, source: 'bili' }),
      season({ id: 'snow', workId: main.id, label: '第 5 季', order: 5, sourceId: 22, source: 'bili', watchedEps: 1 }),
    ])
    const lookup = ports({ 21: { title: '第二季', standalone: false }, 22: { title: 'Memory Snow', standalone: false } })
    const audit = () => db.seasons.toArray().then((rows) => auditSeasons([main], rows, lookup))
    expect((await audit()).extras.map((h) => h.seasonId)).toEqual(['snow'])
    await absorbExtras((await audit()).extras)
    const extra = (await db.seasons.get('snow'))!
    expect(extra).toMatchObject({ kind: 'extra', label: '第 5 季', watchedEps: 1 })
    expect(displayLabel(extra)).toBe('Memory Snow')
    expect((await audit()).extras).toEqual([])
  })

  /*
   * 老版本拆出去的作品名是「元初山番外篇」——主系列名已经丢了，
   * seriesKey 会把它剥成「元初山」，光看本地数据根本认不出它属于《沧元图》。
   * 所以这条必须问数据源拿真名（「沧元图 元初山番外篇」）。
   */
  it('散出去的单季番外靠真名认祖归宗：并回《沧元图》，不走本地猜', async () => {
    await db.works.bulkAdd([work('w1', '沧元图'), work('w2', '元初山番外篇')])
    await db.seasons.bulkAdd([
      season({ id: 's1', workId: 'w1', label: '第 1 季', order: 1, sourceId: 403607, watchedEps: 12 }),
      season({ id: 's4', workId: 'w2', label: '元初山番外篇', order: 1, sourceId: 516413, watchedEps: 3 }),
    ])
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))
    expect(r.extras.map((e) => e.realTitle)).toEqual(['沧元图 元初山番外篇'])

    await absorbExtras(r.extras)
    const rows = await db.seasons.orderBy('order').toArray()
    expect(rows.map((s) => `${s.workId}:${s.label}`)).toEqual([
      'w1:第 1 季',
      'w1:元初山番外篇',
    ])
    expect(rows[1].kind).toBe('extra')
    expect(rows[1].watchedEps).toBe(3)
    expect((await db.works.get('w2'))?.deletedAt).toBeTruthy()
  })

  it('库里没有同系列正片时不当番外报（孤立的剧场版自己就是一部作品）', async () => {
    await db.works.add(work('w2', '元初山番外篇'))
    await db.seasons.add(
      season({ id: 's4', workId: 'w2', label: '元初山番外篇', order: 1, sourceId: 516413 })
    )
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(CY))
    expect(r.extras).toEqual([])
  })
})

describe('并成一季（mergeTwins）', () => {
  it('进度取大、日志跟随、旧季留墓碑、季号补齐', async () => {
    await db.works.add(work('w2', '沧元图'))
    await db.seasons.bulkAdd([
      season({ id: 'a1', workId: 'w2', label: '第 1 季', order: 1, sourceId: 403607, watchedEps: 5 }),
      season({ id: 'a2', workId: 'w2', label: '第 2 季', order: 2, sourceId: 458935, watchedEps: 1 }),
      season({ id: 'b2', workId: 'w2', label: '第二季', order: 3, sourceId: 900002, source: 'bili', watchedEps: 9 }),
    ])
    await db.logs.add({ id: 'l9', seasonId: 'b2', at: 2, from: 0, to: 9, kind: 'progress' } as never)
    const table = { ...CY, 900002: { title: '沧元图 第二季', standalone: false } }
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(table))
    const n = await mergeTwins(r.twins)

    expect(n).toBe(1)
    const left = (await db.seasons.where('workId').equals('w2').toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(left).toHaveLength(2)
    expect(left.map((s) => s.order)).toEqual([1, 2])
    // 留下的那份进度取大（9），另外那条看过的记录也挂过来了
    expect(left[1].watchedEps).toBe(9)
    expect((await db.logs.toArray())[0].seasonId).toBe(left[1].id)
    expect((await db.graves.toArray()).length).toBe(1)
  })

  it.each(['rebind', 'label', 'progress', 'missing'] as const)('确认真名相同候选时复核身份并保留原定季度：%s', async change => {
    const works = [work('w', '合成作品')]
    const a = season({ id: 'a', workId: 'w', label: '第 1 季', order: 1, sourceId: 101, watchedEps: 5 })
    const b = season({ id: 'b', workId: 'w', label: '第 1 季', order: 2, sourceId: 102, watchedEps: 1 })
    const c = season({ id: 'c', workId: 'w', label: '第 1 季', order: 4, sourceId: 103 })
    await db.works.bulkAdd(works)
    await db.seasons.bulkAdd([a, b, c])
    await db.logs.add({ id: 'lb', seasonId: 'b', at: 2, from: 0, to: 1, kind: 'progress' } as never)
    const meta = { title: '合成作品 第 1 季', standalone: false }
    const { twins } = await auditSeasons(works, [a, b, c], ports({ 101: meta, 102: meta, 103: meta }))
    expect(twins.map(g => g.seasonIds)).toEqual([['a', 'b', 'c']])
    if (change === 'rebind') await db.seasons.update('b', { source: 'bgm', sourceId: 999, label: '第 3 季' })
    if (change === 'label') await db.seasons.update('b', { label: '第 3 季' })
    if (change === 'missing') await db.seasons.delete('b')
    if (change === 'progress') await db.seasons.update('b', { watchedEps: 9 })
    const before = await db.seasons.toArray()
    const merged = await mergeTwins(twins)
    if (change === 'progress') {
      expect(merged).toBe(2)
      expect(await db.seasons.toArray()).toMatchObject([{ id: 'a', watchedEps: 9 }])
      expect((await db.logs.get('lb'))?.seasonId).toBe('a')
    } else {
      expect(merged).toBe(0)
      expect(await db.seasons.toArray()).toEqual(before)
      expect((await db.logs.get('lb'))?.seasonId).toBe('b')
      expect(await db.graves.count()).toBe(0)
    }
  })

  it('组内后一次吸收失败时，回滚前一次合并和保留季的季号调整', async () => {
    const works = [work('w', '合成作品')]
    const a = season({ id: 'a', workId: 'w', label: '第 1 季', order: 4, sourceId: 101, watchedEps: 5 })
    const b = { ...a, id: 'b', order: 1, sourceId: 102, watchedEps: 1,
      sourceLinks: [{ key: 'bili:42', title: '分篇', start: 1, end: 3 }] }
    const c = { ...b, id: 'c', order: 2, sourceId: 103, watchedEps: 0,
      sourceLinks: [{ ...b.sourceLinks[0], start: 4, end: 6 }] }
    await db.works.bulkAdd(works)
    await db.seasons.bulkAdd([a, b, c])
    await db.logs.add({ id: 'lb', seasonId: 'b', at: 2, from: 0, to: 1, kind: 'progress' } as never)
    const meta = { title: '合成作品 第 1 季', standalone: false }
    const { twins } = await auditSeasons(works, [a, b, c], ports({ 101: meta, 102: meta, 103: meta }))
    expect(twins.map(g => g.seasonIds)).toEqual([['a', 'b', 'c']])
    await expect(mergeTwins(twins)).rejects.toThrow('分篇范围不同')
    expect(await db.seasons.toArray()).toEqual([a, b, c])
    expect((await db.logs.get('lb'))?.seasonId).toBe('b')
    expect(await db.graves.count()).toBe(0)
  })

  it('并完再核对一遍：什么都不该剩下（幂等）', async () => {
    await db.works.add(work('w2', '沧元图'))
    await db.seasons.bulkAdd([
      season({ id: 'a1', workId: 'w2', label: '第 1 季', order: 1, sourceId: 403607 }),
      season({ id: 'a2', workId: 'w2', label: '第 2 季', order: 2, sourceId: 458935 }),
      season({ id: 'b2', workId: 'w2', label: '第二季', order: 3, sourceId: 900002, source: 'bili' }),
    ])
    const table = { ...CY, 900002: { title: '沧元图 第二季', standalone: false } }
    const first = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(table))
    await mergeTwins(first.twins)
    const again = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(table))
    expect(again.twins).toEqual([])
    expect(again.extras).toEqual([])
  })
})

describe('跨作品判重（planCrossWork / mergeCrossWork）', () => {
  it('同一个条目被拆成两部作品：并成一部，空的删掉并留墓碑', async () => {
    await db.works.bulkAdd([work('wA', '元初山番外篇'), work('wB', '第 7 季')])
    await db.seasons.bulkAdd([
      season({ id: 'a1', workId: 'wA', label: '元初山番外篇', order: 1, sourceId: 516413, watchedEps: 2 }),
      season({ id: 'b1', workId: 'wB', label: '第 7 季', order: 1, sourceId: 516413, watchedEps: 5 }),
    ])

    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports({}))
    expect(r.cross).toHaveLength(1)
    // 留下名字不是纯序号的那部
    expect(r.cross[0].keepWorkId).toBe('wA')

    const res = await mergeCrossWork(r.cross)
    expect(res).toEqual({ merged: 1, removed: 1 })

    const works = await db.works.toArray()
    expect(works.find((w) => w.id === 'wB')?.deletedAt).toBeTruthy()
    const left = await db.seasons.where('workId').equals('wA').toArray()
    expect(left).toHaveLength(1)
    expect(left[0].watchedEps).toBe(5) // 进度取大
    expect((await db.graves.toArray()).some((g) => g.id === 'wB')).toBe(true)
  })

  it('不同源的同数字主键和仅关联键相同都不进入跨作品合并', async () => {
    const works = [work('a', '作品甲'), work('b', '作品乙')]
    const a = season({ id: 'a1', workId: 'a', label: '第一季', order: 1, source: 'bili', sourceId: 123 })
    const b = season({ id: 'b1', workId: 'b', label: '第一季', order: 1, source: 'iqiyi', sourceId: 123 })
    expect((await auditSeasons(works, [a, b], ports({}))).cross).toEqual([])
    expect((await auditSeasons(works, [a, { ...b, sourceLinks: [{ key: 'bili:123', title: '备用' }] }], ports({}))).cross).toEqual([])
  })

  it('腾讯主键按 CID 分组，不按聚合数字 ID 分组', async () => {
    const works = [work('a', '作品甲'), work('b', '作品乙')]
    const a = { ...season({ id: 'a1', workId: 'a', label: '第一季', order: 1, source: 'iqiyi', sourceId: 123 }),
      pageUrl: 'https://v.qq.com/x/cover/abc123.html' }
    const b = { ...a, id: 'b1', workId: 'b', pageUrl: 'https://v.qq.com/x/cover/def456.html' }
    expect((await auditSeasons(works, [a, b], ports({}))).cross).toEqual([])
    const same = { ...b, sourceId: 456, pageUrl: 'https://v.qq.com/x/cover/abc123/index.html' }
    expect((await auditSeasons(works, [a, same], ports({}))).cross.map(g => g.seasonIds)).toEqual([['a1', 'b1']])
  })

  it.each([false, true])('确认时主键已改变（两条一起改：%s），跳过整组且不写入', async both => {
    const works = [work('a', '作品甲'), work('b', '作品乙')]
    const a = season({ id: 'a1', workId: 'a', label: '第一季', order: 1, source: 'bili', sourceId: 123 })
    const b = { ...a, id: 'b1', workId: 'b' }
    await db.works.bulkAdd(works)
    await db.seasons.bulkAdd([a, b])
    const { cross } = await auditSeasons(works, [a, b], ports({}))
    expect(cross).toHaveLength(1)
    await db.seasons.update(b.id, { source: 'iqiyi', sourceLinks: [{ key: 'bili:123', title: '旧来源' }] })
    if (both) await db.seasons.update(a.id, { source: 'iqiyi' })
    const before = await db.seasons.toArray()
    expect(await mergeCrossWork(cross)).toEqual({ merged: 0, removed: 0 })
    expect(await db.seasons.toArray()).toEqual(before)
    expect(await db.works.toArray()).toEqual(works)
    expect(await db.graves.count()).toBe(0)
  })

  it('候选两季互换归属，即使作品集合不变也整组跳过', async () => {
    const works = [work('a', '作品甲'), work('b', '作品乙')]
    const a = season({ id: 'a1', workId: 'a', label: '第一季', order: 1, sourceId: 123 })
    const b = { ...a, id: 'b1', workId: 'b' }
    await db.works.bulkAdd(works)
    await db.seasons.bulkAdd([a, b])
    const { cross } = await auditSeasons(works, [a, b], ports({}))
    expect(cross.map(g => g.seasonIds)).toEqual([['a1', 'b1']])
    await db.seasons.update('a1', { workId: 'b' })
    await db.seasons.update('b1', { workId: 'a' })
    const before = await db.seasons.toArray()
    expect(await mergeCrossWork(cross)).toEqual({ merged: 0, removed: 0 })
    expect(await db.seasons.toArray()).toEqual(before)
    expect(await db.works.toArray()).toEqual(works)
    expect(await db.graves.count()).toBe(0)
  })

  it('合并组的后续关联范围冲突时回滚整个事务', async () => {
    const works = [work('a', '作品甲'), work('b', '作品乙'), work('c', '作品丙')]
    const a = season({ id: 'a1', workId: 'a', label: '第一季', order: 1, sourceId: 123 })
    const b = { ...a, id: 'b1', workId: 'b', sourceLinks: [{ key: 'bili:42', title: '分篇', start: 1, end: 3 }] }
    const c = { ...b, id: 'c1', workId: 'c', sourceLinks: [{ ...b.sourceLinks[0], start: 4, end: 6 }] }
    await db.works.bulkAdd(works)
    await db.seasons.bulkAdd([a, b, c])
    await db.logs.add({ id: 'lb', seasonId: 'b1', at: 2, from: 0, to: 1, kind: 'progress' } as never)
    const { cross } = await auditSeasons(works, [a, b, c], ports({}))
    expect(cross[0].seasonIds).toEqual(['a1', 'b1', 'c1'])
    await expect(mergeCrossWork(cross)).rejects.toThrow('分篇范围不同')
    expect(await db.seasons.toArray()).toEqual([a, b, c])
    expect(await db.works.toArray()).toEqual(works)
    expect((await db.logs.get('lb'))?.seasonId).toBe('b1')
    expect(await db.graves.count()).toBe(0)
  })

  it('同作品的聚合季度不借用同数字 B 站条目的标题或番外证据', async () => {
    const works = [work('a', '作品甲')]
    const a = season({ id: 'a1', workId: 'a', label: '第一季', order: 1, source: 'bili', sourceId: 123 })
    const b = { ...a, id: 'a2', order: 2, source: 'iqiyi' as const }
    const extra = await auditSeasons(works, [a, b], ports({ 123: { title: '作品甲 番外', standalone: true } }))
    expect(extra.extras.map(hit => hit.seasonId)).toEqual(['a1'])
    clearMetaCache()
    const main = await auditSeasons(works, [a, b], ports({ 123: { title: '作品甲 第一季', standalone: false } }))
    expect(main.twins).toEqual([])
    expect(main.checked).toBe(1)
  })

  it('不同 id 不算跨作品重复', async () => {
    await db.works.bulkAdd([work('wA', '沧元图'), work('wB', '沧元图 第二季')])
    await db.seasons.bulkAdd([
      season({ id: 'a1', workId: 'wA', label: '第 1 季', order: 1, sourceId: 403607 }),
      season({ id: 'b1', workId: 'wB', label: '第 2 季', order: 1, sourceId: 458935 }),
    ])
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports({}))
    expect(r.cross).toEqual([])
  })
})

describe('没 id 的那条靠「季号 + 集数」认（dupes）', () => {
  it('「第 6 季」其实就是第一季：认出来、并掉、进度取大', async () => {
    await db.works.add(work('w1', '鬼灭之刃'))
    await db.seasons.bulkAdd([
      // 早年手动加的第一季：没有任何 id
      season({ id: 's1', workId: 'w1', label: '第 1 季', order: 1, sourceId: null, totalEps: 26, watchedEps: 3 }),
      season({ id: 's2', workId: 'w1', label: '柱训练篇', order: 2, sourceId: 47836, totalEps: 8 }),
      // 真名是「鬼灭之刃」（26 集），却被编成了第 6 季
      season({ id: 's6', workId: 'w1', label: '第 6 季', order: 6, sourceId: 26801, totalEps: 26, watchedEps: 9 }),
    ])
    const table = {
      47836: { title: '鬼灭之刃 柱训练篇', standalone: false },
      26801: { title: '鬼灭之刃', standalone: false },
    }
    const r = await auditSeasons(await db.works.toArray(), await db.seasons.toArray(), ports(table))
    expect(r.dupes).toHaveLength(1)
    // 留有条目 id 的那份
    expect(r.dupes[0].seasonIds[0]).toBe('s6')

    const n = await mergeTwins(r.dupes)
    expect(n).toBe(1)
    const left = (await db.seasons.where('workId').equals('w1').toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(left).toHaveLength(2)
    expect(left[0].watchedEps).toBe(9)
    expect(left[0].sourceId).toBe(26801)
  })

  it.each(['rebind', 'total', 'progress'] as const)('无来源的重复候选确认时复核证据：%s', async change => {
    const works = [work('w', '合成作品')]
    const a = season({ id: 'a', workId: 'w', label: '第 1 季', order: 1, sourceId: null, watchedEps: 5 })
    const b = season({ id: 'b', workId: 'w', label: '第 6 季', order: 6, sourceId: 101, watchedEps: 1 })
    await db.works.bulkAdd(works)
    await db.seasons.bulkAdd([a, b])
    const { dupes } = await auditSeasons(works, [a, b], ports({ 101: { title: '合成作品', standalone: false } }))
    expect(dupes.map(g => g.seasonIds)).toEqual([['b', 'a']])
    if (change === 'rebind') await db.seasons.update('a', { sourceId: 999 })
    if (change === 'total') await db.seasons.update('a', { totalEps: 20 })
    if (change === 'progress') {
      expect(await mergeTwins(dupes)).toBe(1)
      expect(await db.seasons.toArray()).toMatchObject([{ id: 'b', sourceId: 101, watchedEps: 5, order: 1 }])
    } else {
      const before = await db.seasons.toArray()
      expect(await mergeTwins(dupes)).toBe(0)
      expect(await db.seasons.toArray()).toEqual(before)
      expect(await db.graves.count()).toBe(0)
    }
  })

  it('集数对不上就不并（两季确实不同）', async () => {
    await db.works.add(work('w1', '某番'))
    await db.seasons.bulkAdd([
      season({ id: 's1', workId: 'w1', label: '第 1 季', order: 1, sourceId: null, totalEps: 12 }),
      season({ id: 's2', workId: 'w1', label: '第 2 季', order: 2, sourceId: 111, totalEps: 24 }),
    ])
    const r = await auditSeasons(
      await db.works.toArray(),
      await db.seasons.toArray(),
      ports({ 111: { title: '某番', standalone: false } })
    )
    expect(r.dupes).toEqual([])
  })
})
