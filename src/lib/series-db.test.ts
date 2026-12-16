import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db, repairSeasonLabels } from '@/db'
import {
  absorbSeason,
  addManualExtra,
  addSeriesToLibrary,
  appendSeasons,
  collectSeriesItems,
  dedupeSeasons,
  displayLabel,
  mergeSameSeries,
  seasonKeyOf,
} from '@/lib/series'
import { mergeWorks } from '@/lib/relink'
import { applyProgress } from '@/lib/progress'
import { diagnose } from '@/lib/doctor'
import { planMergeSeries } from '@/lib/reviewPlan'
import { groupLibrarySeries } from '@/lib/librarySeries'

/**
 * 「同一季被收了两遍」这一族的回归。
 *
 * 用户报的是《沧元图》10 季、里面有「第 9 季」「第 10 季」——
 * 沧元图只有三季。成因是同一个系列被收过两次、再用「合并同系列」并成一部：
 * 合并是无条件搬 + 按新序号重命名，同一季就变成了「第 4 季」…「第 10 季」。
 */

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
})

it('Re:从零的分篇、重新剪辑和两部外传可归组，不误并 ReLIFE，也不吞进度', async () => {
  const base = 'Re:从零开始的异世界生活'
  const names = [`${base} 冰结之绊`, `${base} 第2季`, `Re： 从零开始的异世界生活 第二季 后半部分`,
    `${base} 新编集版`, `${base} Memory Snow`, 'ReLIFE']
  const records: Awaited<ReturnType<typeof createWork>>[] = []
  for (const [i, title] of names.entries()) records.push(await createWork({ title, totalEps: [1, 25, 12, 13, 1, 13][i] }))
  const target = records[2].season
  const log = await applyProgress({ seasonId: target.id, toEp: 4, source: 'tap' })
  const works = await db.works.toArray(), seasons = await db.seasons.toArray()
  const ids = records.slice(0, 5).map((x) => x.work.id)
  expect(diagnose(works, seasons).issues.find((x) => x.kind === 'dupSeries')?.workIds.sort()).toEqual(ids.sort())
  const [action, ...other] = planMergeSeries(works, seasons)
  expect(other).toEqual([])
  expect(action.section.items.map((x) => x.id).sort()).toEqual(ids)
  await action.apply(ids, {})

  const live = await db.works.filter((w) => !w.deletedAt).toArray()
  expect(live.map((w) => w.title).sort()).toEqual([names[1], 'ReLIFE'])
  const merged = await db.seasons.where('workId').equals(records[1].work.id).toArray()
  expect(merged).toHaveLength(5)
  expect(merged.filter((s) => s.kind === 'extra').map(displayLabel).sort()).toEqual([names[0], names[3], names[4]].sort())
  expect(displayLabel(merged.find((s) => s.id === records[1].season.id)!)).toBe(names[1])
  expect(merged.find((s) => s.id === target.id)).toMatchObject({ label: target.label, watchedEps: 4 })
  expect(displayLabel(merged.find((s) => s.id === target.id)!)).toBe(names[2])
  expect(await db.logs.get(log!.logId)).toMatchObject({ seasonId: target.id })
})

it('剧场版凭原名/别名和片名边界归组，保留不同片名；不靠子串硬并', async () => {
  const main = await createWork({ title: '鬼灭之刃', titleOriginal: '鬼滅の刃', aliases: ['Demon Slayer'], totalEps: 26 })
  const movie = await createWork({ title: '无限城', titleOriginal: '劇場版 鬼滅の刃 無限城編', type: 'movie', sourceId: 531 })
  const alt = await createWork({ title: 'DEMON SLAYER: Mugen Train', type: 'movie', sourceId: 532 })
  const other = await createWork({ title: '鬼灭之刃客栈', type: 'movie', sourceId: 533 })
  const works = await db.works.toArray(), seasons = await db.seasons.toArray()
  const ids = [main.work.id, movie.work.id, alt.work.id]
  expect(diagnose(works, seasons).issues.find((x) => x.kind === 'dupSeries')?.workIds.sort()).toEqual([...ids].sort())
  const [action] = planMergeSeries(works, seasons)
  expect(action.section.items.map((x) => x.id).sort()).toEqual([...ids].sort())
  await action.apply(ids, {})
  expect(await db.works.get(main.work.id)).toMatchObject({ title: '鬼灭之刃', titleOriginal: '鬼滅の刃' })
  expect(await db.works.get(other.work.id)).toMatchObject({ deletedAt: null })
  const extras = (await db.seasons.where('workId').equals(main.work.id).toArray()).filter((s) => s.kind === 'extra')
  expect(extras.map(displayLabel).sort()).toEqual([movie.work.title, alt.work.title].sort())
  expect(extras.map((s) => s.label)).toEqual(['剧场版', '剧场版'])
  expect(diagnose(await db.works.toArray(), await db.seasons.toArray()).issues.some((i) => i.kind === 'dupLabel')).toBe(false)
})

it('两个不同系列共享同一个别名时，不替用户选剧场版归属', async () => {
  const one = await createWork({ title: '动画甲', aliases: ['共享名称'] })
  const two = await createWork({ title: '动画乙', aliases: ['共享名称'] })
  const film = await createWork({ title: '劇場版《共享名称》另一个故事', type: 'movie' })
  expect(groupLibrarySeries([one.work, two.work, film.work])).toEqual([])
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
  status?: 'watching' | 'wish' | 'done' | 'dropped'
}) => ({
  id: p.id,
  workId: p.workId,
  label: p.label,
  order: p.order,
  totalEps: p.totalEps ?? 26,
  airedEps: p.totalEps ?? 26,
  watchedEps: p.watchedEps ?? 0,
  status: p.status ?? ('wish' as const),
  prevStatus: null,
  startedAt: null,
  finishedAt: null,
  lastWatchedAt: null,
  updatedAt: Date.now(),
  source: p.source ?? ('bgm' as const),
  sourceId: p.sourceId ?? null,
  biliSeasonId: null,
  coverUrl: null,
  episodes: null,
})

describe('季的身份键（seasonKeyOf）', () => {
  it('有数据源 id 时按「来源:id」算，不看季名', () => {
    const a = season({ id: 'a', workId: 'w', label: '第 1 季', order: 1, sourceId: 403607 })
    const b = season({ id: 'b', workId: 'w', label: '第 10 季', order: 10, sourceId: 403607 })
    expect(seasonKeyOf(a as never)).toBe('bgm:403607')
    expect(seasonKeyOf(b as never)).toBe('bgm:403607')
    expect(seasonKeyOf(a as never)).toBe(seasonKeyOf(b as never))
  })

  it('没有 id 但有名字的老条目退到季名', () => {
    const a = season({ id: 'a', workId: 'w', label: '柱训练篇', order: 1 })
    expect(seasonKeyOf(a as never)).toBe('label:柱训练篇')
  })

  /*
   * 「第 1 季」是序号，不是名字。拿它判重会把同一部作品下两个不同的季
   * （都恰好叫「第 1 季」）当成重复并掉。没证据就不判重。
   */
  it('没有 id、季名又只是序号：只跟自己相等，不当成任何人的重复', () => {
    const a = season({ id: 'a', workId: 'w', label: '第 1 季', order: 1 })
    const b = season({ id: 'b', workId: 'w', label: '第 1 季', order: 2 })
    expect(seasonKeyOf(a as never)).toBe('self:a')
    expect(seasonKeyOf(a as never)).not.toBe(seasonKeyOf(b as never))
  })

  it('季名为空也一样：不参与判重', () => {
    const a = season({ id: 'a', workId: 'w', label: '', order: 1 })
    expect(seasonKeyOf(a as never)).toBe('self:a')
  })
})

describe('清掉重复的季（dedupeSeasons）', () => {
  it('三季的条目被收了三次：留三季，进度取最大，季号重排', async () => {
    const { work, season: s1 } = await createWork({
      title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm', status: 'done',
    })
    await db.seasons.update(s1.id, { watchedEps: 26, status: 'done' })
    await db.seasons.bulkAdd([
      season({ id: 's2', workId: work.id, label: '第二季', order: 2, sourceId: 458935, totalEps: 29, watchedEps: 10, status: 'watching' }),
      season({ id: 's3', workId: work.id, label: '第三季', order: 3, sourceId: 575244, totalEps: null }),
      // 第二次收录：同一批条目，季号被合并时的序号逻辑改成了 4/5/6
      season({ id: 'd1', workId: work.id, label: '第 4 季', order: 4, sourceId: 403607, totalEps: 26, watchedEps: 12 }),
      season({ id: 'd2', workId: work.id, label: '第 5 季', order: 5, sourceId: 458935, totalEps: 29, watchedEps: 4 }),
      season({ id: 'd3', workId: work.id, label: '第 6 季', order: 6, sourceId: 575244 }),
      // 第三次收录
      season({ id: 'e1', workId: work.id, label: '第 7 季', order: 7, sourceId: 403607 }),
      season({ id: 'e2', workId: work.id, label: '第 8 季', order: 8, sourceId: 458935 }),
      season({ id: 'e3', workId: work.id, label: '第 9 季', order: 9, sourceId: 575244 }),
      season({ id: 'e4', workId: work.id, label: '第 10 季', order: 10, sourceId: 458935 }),
    ] as never)

    const r = await dedupeSeasons(work.id)
    expect(r.dropped).toBe(7)
    expect(r.kept).toBe(3)

    const left = (await db.seasons.where('workId').equals(work.id).toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(left.map((s) => s.order)).toEqual([1, 2, 3])
    expect(left.map((s) => s.sourceId)).toEqual([403607, 458935, 575244])
    // 进度取大：第一季 26（其中一份 12、一份 26），第二季 10（另一份 4）
    expect(left.map((s) => s.watchedEps)).toEqual([26, 10, 0])
    // 状态不能因为并掉的那份没标看完就退回 wish
    expect(left[0].status).toBe('done')
    expect(left[1].status).toBe('watching')
  })

  it('观看记录跟着并到留下的那一季，不丢历史', async () => {
    const { work, season: s1 } = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.add(
      season({ id: 'dup', workId: work.id, label: '第 4 季', order: 4, sourceId: 403607 }) as never
    )
    await applyProgress({ seasonId: 'dup', toEp: 7, source: 'tap' })
    expect(await db.logs.where('seasonId').equals('dup').count()).toBe(1)

    await dedupeSeasons(work.id)

    expect(await db.seasons.get(s1.id)).toBeTruthy()
    expect((await db.seasons.get(s1.id))!.watchedEps).toBe(7)
    expect(await db.logs.where('seasonId').equals('dup').count()).toBe(0)
    expect(await db.logs.where('seasonId').equals(s1.id).count()).toBe(1)
    // 被并掉的那一季留一块墓碑，别让别的设备同步时把它送回来
    expect(await db.graves.get('dup')).toBeTruthy()
  })

  it('没有重复时什么都不动', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.add(
      season({ id: 's2', workId: work.id, label: '第二季', order: 2, sourceId: 458935 }) as never
    )
    const r = await dedupeSeasons(work.id)
    expect(r).toEqual({ dropped: 0, kept: 2 })
  })
})

describe('合并同系列时不再把同一季搬两遍', () => {
  it('兄弟作品里的季已经在主作品里：并进度，不再长出「第 4 季」', async () => {
    const { work, season: s1 } = await createWork({
      title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm', status: 'watching',
    })
    await db.seasons.update(s1.id, { watchedEps: 3 })
    await db.seasons.add(
      season({ id: 's2', workId: work.id, label: '第二季', order: 2, sourceId: 458935 }) as never
    )

    // 用户又收了一遍，成了一个同名作品
    const dup = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.update(dup.season.id, { watchedEps: 9 })

    const moved = await mergeSameSeries(work.id)
    expect(moved).toBe(1) // 一季被并掉
    expect(await db.works.get(dup.work.id)).toMatchObject({ deletedAt: expect.any(Number) })

    const left = (await db.seasons.where('workId').equals(work.id).toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(left).toHaveLength(2)
    expect(left.map((s) => s.label)).toEqual(['第 1 季', '第二季'])
    expect(left[0].watchedEps).toBe(9)
  })

  it('兄弟作品带来真正的新一季：搬进来并沿用自己原来的季名', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    const sib = await createWork({ title: '沧元图', totalEps: 29, sourceId: 458935, source: 'bgm' })
    await db.seasons.update(sib.season.id, { label: '第二季', order: 1 })

    await mergeSameSeries(work.id)

    const left = (await db.seasons.where('workId').equals(work.id).toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(left.map((s) => s.label)).toEqual(['第 1 季', '第二季'])
    expect(left.map((s) => s.order)).toEqual([1, 2])
  })
})

describe('手动合并（mergeWorks）也不再制造重复季', () => {
  it('同一季在两个作品里：并进度、只留一份，季号连续', async () => {
    const a = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.update(a.season.id, { watchedEps: 4 })
    const b = await createWork({ title: '沧元图 动画版', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.update(b.season.id, { watchedEps: 11 })

    await mergeWorks(a.work.id, [b.work.id])

    const left = await db.seasons.where('workId').equals(a.work.id).toArray()
    expect(left).toHaveLength(1)
    expect(left[0].watchedEps).toBe(11)
    expect(left[0].order).toBe(1)
    // 季名没被改成「第 N 季」这种编出来的名字
    expect(left[0].label).toBe('第 1 季')
    expect(await db.works.get(b.work.id)).toMatchObject({ deletedAt: expect.any(Number) })
  })
})

describe('补季（appendSeasons）不会把同一季补第二遍', () => {
  it('连补两次同一批条目：第二次一条都不进', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    const item = (id: number, title: string) => ({
      seasonId: id, source: 'bgm' as const, title, cover: null, indexShow: '',
      totalEps: 26, airedEps: null, type: 'tv' as const, styles: '', yearSeason: null, episodes: [],
    })
    const first = await appendSeasons(work.id, [item(458935, '沧元图 第二季')])
    expect(first.added).toHaveLength(1)
    const again = await appendSeasons(work.id, [item(458935, '沧元图 第二季')])
    expect(again.added).toHaveLength(0)
    expect(await db.seasons.where('workId').equals(work.id).count()).toBe(2)
  })
})

/**
 * 不变量：一部作品下不能有两个「同一季」，季号必须是 1..N，季名不能有重号。
 * 下面那条用例把用户经历过的整套操作重放一遍，任何一步再把季弄重复都会红。
 */
async function expectSeasonInvariant(workId: string) {
  const seasons = (await db.seasons.where('workId').equals(workId).toArray()).sort(
    (a, b) => a.order - b.order
  )
  // ① 同一季只有一份
  const keys = seasons.map((s) => seasonKeyOf(s))
  expect(new Set(keys).size).toBe(keys.length)
  // ② 季号 1..N，无空洞无重号
  expect(seasons.map((s) => s.order)).toEqual(seasons.map((_, i) => i + 1))
  // ③ 季名不重复
  const labels = seasons.map((s) => s.label)
  expect(new Set(labels).size).toBe(labels.length)
  return seasons
}

describe('不变量：收几遍、合几次，季都不许重复', () => {
  it('三轮收录 + 自动合并 + 手动合并 + 启动修复，最后还是三季', async () => {
    const ids = [
      [403607, '第 1 季', 26],
      [458935, '第二季', 29],
      [575244, '第三季', 26],
    ] as const

    // 第一轮：正常收进来的三季
    const main = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.update(main.season.id, { watchedEps: 5 })
    for (const [id, label, total] of ids.slice(1)) {
      await db.seasons.add(
        season({ id: `a${id}`, workId: main.work.id, label, order: Number(id === 458935 ? 2 : 3), sourceId: id, totalEps: total }) as never
      )
    }
    expect(await expectSeasonInvariant(main.work.id)).toHaveLength(3)

    // 第二轮、第三轮：同一批条目又被收了两遍，各成一部作品（早期版本就是这样）
    for (const round of [1, 2]) {
      const dup = await createWork({
        title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm',
      })
      await db.seasons.update(dup.season.id, { watchedEps: round === 1 ? 12 : 0 })
      for (const [i, [id, label, total]] of ids.entries()) {
        if (i === 0) continue
        await db.seasons.add(
          season({ id: `r${round}_${id}`, workId: dup.work.id, label, order: i + 1, sourceId: id, totalEps: total }) as never
        )
      }
      // 自动合并同系列
      await mergeSameSeries(main.work.id)
    }

    // 一次手动合并，把一部同名的作品也并进来
    const third = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.update(third.season.id, { watchedEps: 3 })
    await mergeWorks(main.work.id, [third.work.id])

    // 启动时那步修复（历史上会在这里把重名的季改成「第 N 季」）
    await repairSeasonLabels()

    const left = await expectSeasonInvariant(main.work.id)
    expect(left).toHaveLength(3)
    // 进度取最大：第一季拿 12（第二轮那份），第二季 0，第三季 0
    expect(left.map((s) => s.watchedEps)).toEqual([12, 0, 0])
    // 季名保持真名字，没有被编成「第 4 季」「第 7 季」
    expect(left.map((s) => s.label)).toEqual(['第 1 季', '第二季', '第三季'])
  })

  it('清理跑两遍结果一样（幂等）', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607, source: 'bgm' })
    await db.seasons.add(
      season({ id: 'd1', workId: work.id, label: '第 4 季', order: 4, sourceId: 403607 }) as never
    )
    const first = await dedupeSeasons(work.id)
    const second = await dedupeSeasons(work.id)
    expect(second).toEqual({ dropped: 0, kept: first.kept })
    await expectSeasonInvariant(work.id)
  })
})

/*
 * 「检索出的数据是什么就收录什么，不乱改就不会出问题」——用户这句话就是这一节。
 *
 * 之前的每一轮修复都在补同一个坑：收录时用「这是第几条」去编季名。
 * 位置一变，季名就跟着变，于是重复收录 + 合并 = 凭空长出「第 4 季」…「第 10 季」。
 * 这里从收录这一步就把规矩钉死：名字只来自标题，标题没有就空着。
 */
describe('收录：检索出来是什么就存什么', () => {
  const item = (p: {
    seasonId: number
    title: string
    totalEps?: number
    standalone?: boolean
  }) => ({
    seasonId: p.seasonId,
    source: 'bili' as const,
    title: p.title,
    cover: null,
    indexShow: '',
    totalEps: p.totalEps ?? 26,
    airedEps: null,
    type: 'tv' as const,
    styles: '',
    yearSeason: null,
    standalone: p.standalone,
  })

  it('标题里没有季名就存空串，不按第几条编「第 N 季」', async () => {
    const { workId } = await addSeriesToLibrary([
      item({ seasonId: 901, title: '某番' }),
      item({ seasonId: 902, title: '某番' }),
    ])
    const seasons = (await db.seasons.where('workId').equals(workId).toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(seasons.map((s) => s.label)).toEqual(['', ''])
    // 显示时才补，且跟着真实季号走
    expect(seasons.map((s) => displayLabel(s))).toEqual(['第 1 季', '第 2 季'])
  })

  it('标题自己写了季名就原样存下来', async () => {
    const { workId } = await addSeriesToLibrary([
      item({ seasonId: 911, title: '沧元图', totalEps: 26 }),
      item({ seasonId: 912, title: '沧元图 第二季', totalEps: 29 }),
      item({ seasonId: 913, title: '沧元图 第三季', totalEps: 13 }),
    ])
    const seasons = (await db.seasons.where('workId').equals(workId).toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(seasons.map((s) => s.label)).toEqual(['', '第二季', '第三季'])
    expect(seasons.map((s) => s.order)).toEqual([1, 2, 3])
  })

  it('同一批条目并发收两次，只写一次', async () => {
    const batch = [
      item({ seasonId: 921, title: '沧元图', totalEps: 26 }),
      item({ seasonId: 922, title: '沧元图 第二季', totalEps: 29 }),
      item({ seasonId: 923, title: '沧元图 第三季', totalEps: 13 }),
    ]
    const [first, second] = await Promise.all([addSeriesToLibrary(batch), addSeriesToLibrary(batch)])
    expect(second.workId).toBe(first.workId)
    expect(first.count + second.count).toBe(3)
    expect(await db.works.count()).toBe(1)

    const seasons = await expectSeasonInvariant(first.workId)
    expect(seasons).toHaveLength(3)
    expect(seasons.map((s) => s.sourceId)).toEqual([921, 922, 923])
    expect(seasons.map((s) => s.label)).toEqual(['', '第二季', '第三季'])
    // 一条都不许出现「第 4 季」这种按位置编出来的名字
    expect(seasons.some((s) => /第 [3-9] 季/.test(s.label))).toBe(false)
  })

  it('预览收录只写选中的季度，后续补季沿用已收录的同源分组', async () => {
    const first = item({ seasonId: 960, title: '某番' })
    const second = { ...item({ seasonId: 961, title: '某番 第二季', totalEps: 24 }),
      detailsCheckedAt: 1000, episodes: [{ no: 1, title: '第一集' }] }
    const initial = await collectSeriesItems([first])
    expect(await db.seasons.count()).toBe(1)
    expect(await collectSeriesItems([first, second])).toEqual({ workId: initial.workId, count: 1 })
    const rows = await db.seasons.where('workId').equals(initial.workId).toArray()
    expect(rows).toHaveLength(2)
    expect(rows.find((season) => season.sourceId === 961)).toMatchObject({
      syncedAt: 1000, episodes: second.episodes, totalEps: 24,
    })
  })

  /*
   * 新收录不再把番外当季（下面两条），但**老库里已经混进来的**得照顾：
   * 合并时不能把它改名成「第 4 季」——它本来就有名字。
   */
  it('历史数据里混进来的番外，合并后仍叫「元初山番外篇」，不被改名成「第 4 季」', async () => {
    const { workId } = await addSeriesToLibrary([
      item({ seasonId: 931, title: '沧元图', totalEps: 26 }),
    ])
    // 模拟老版本留下的数据：番外被当成一季收进了正片
    await db.seasons.put(
      season({
        id: 's_fan_old',
        workId,
        label: '元初山番外篇',
        order: 2,
        sourceId: 932,
        totalEps: 7,
      }) as never
    )
    // 另一次收录把番外收成了一部独立作品（标题剥掉系列名后跟正片同名）
    await addSeriesToLibrary([item({ seasonId: 941, title: '沧元图 东宁府番外篇', totalEps: 4 })])
    await mergeSameSeries(workId)

    const seasons = await db.seasons.where('workId').equals(workId).toArray()
    expect(seasons.map((s) => s.label).sort()).toEqual(['', '元初山番外篇', '东宁府番外篇'].sort())
    // 一条都不许出现「第 N 季」这种按位置编出来的名字
    expect(seasons.some((s) => /第 [2-9] 季/.test(s.label))).toBe(false)
  })

  it('整组收录：番外也收进同一部作品，但标成 extra、排在正片后面', async () => {
    const { workId } = await addSeriesToLibrary([
      item({ seasonId: 951, title: '沧元图', totalEps: 26 }),
      item({ seasonId: 952, title: '沧元图 第二季', totalEps: 29 }),
      item({ seasonId: 953, title: '沧元图 第三季', totalEps: 50 }),
      // 数据源自己标了 standalone（后端按 Bangumi 真实 tags 判的）
      item({ seasonId: 954, title: '沧元图 元初山番外篇', totalEps: 7, standalone: true }),
      item({ seasonId: 955, title: '沧元图 东宁府番外篇', totalEps: 4, standalone: true }),
    ])
    const seasons = (await db.seasons.where('workId').equals(workId).toArray()).sort(
      (a, b) => a.order - b.order
    )
    // 一个系列一个组：5 条都在里面
    expect(seasons.map((s) => s.label)).toEqual([
      '', '第二季', '第三季', '元初山番外篇', '东宁府番外篇',
    ])
    // 番外不占季号——它是 extra，不是「第 4 季」
    expect(seasons.map((s) => s.kind)).toEqual(['main', 'main', 'main', 'extra', 'extra'])
    expect(seasons.map((s) => s.order)).toEqual([1, 2, 3, 4, 5])
    // 显示时番外用自己的名字
    expect(seasons.map((s) => displayLabel(s))).toEqual([
      '第 1 季', '第二季', '第三季', '元初山番外篇', '东宁府番外篇',
    ])
  })

  it('补季时番外进同一组，标成 extra 且排在正片后面', async () => {
    const { work } = await createWork({
      title: '沧元图',
      totalEps: 26,
      sourceId: 403607,
      source: 'bgm',
    })
    const { added } = await appendSeasons(work.id, [
      item({ seasonId: 458935, title: '沧元图 第二季', totalEps: 29 }),
      item({ seasonId: 516413, title: '沧元图 元初山番外篇', totalEps: 7, standalone: true }),
    ])
    expect(added.map((x) => x.title)).toEqual(['沧元图 第二季', '沧元图 元初山番外篇'])

    const seasons = (await db.seasons.where('workId').equals(work.id).toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(seasons.map((s) => s.label)).toEqual(['第 1 季', '第二季', '元初山番外篇'])
    expect(seasons.map((s) => s.kind)).toEqual(['main', 'main', 'extra'])
  })

  it('手动输入番外名：并回正片那组，不新建作品也不占季号', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: 26, sourceId: 403607 })
    const added = await addManualExtra(work.id, work.title, '沧元图 元初山番外篇', 7)
    expect(added?.kind).toBe('extra')
    expect(added?.label).toBe('元初山番外篇')

    const seasons = (await db.seasons.where('workId').equals(work.id).toArray()).sort(
      (a, b) => a.order - b.order
    )
    expect(seasons.map((s) => s.kind)).toEqual(['main', 'extra'])
    expect(seasons.map((s) => s.label)).toEqual(['第 1 季', '元初山番外篇'])
    expect(await db.works.count()).toBe(1)

    // 同一条再输一次不会重复加
    expect(await addManualExtra(work.id, work.title, '沧元图 元初山番外篇', 7)).toBeNull()
    expect(await db.seasons.count()).toBe(2)
  })

  it('标题里没写番外/OVA 时，手动添加不猜', async () => {
    const { work } = await createWork({ title: '沧元图', totalEps: 26 })
    expect(await addManualExtra(work.id, work.title, '沧元图 东宁府的夏天', 12)).toBeNull()
    expect(await db.seasons.count()).toBe(1)
  })
})


it('合并重复季度保留较新的未完成续看位置', async () => {
  const { season } = await createWork({ title: '重复季度', totalEps: 12 })
  const duplicate = { ...season, id: 'duplicate-resume', resume: { episode: 3, seconds: 90 }, resumeAt: 500 }
  await db.seasons.add(duplicate)
  await absorbSeason(season, duplicate, 600)
  expect(await db.seasons.get(season.id)).toMatchObject({ resume: { episode: 3, seconds: 90 }, resumeAt: 500 })
})
