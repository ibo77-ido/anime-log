import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { buildSnapshot, mergeSnapshot } from '@/lib/backup'
import { relinkWork } from '@/lib/relink'
import type { BiliItem, Season, Work } from '@/types'

const title = '雾山五行'
const chapter = '犀川幻紫林'
const listed = (names: string[]) => names.map((episodeTitle, i) => ({ no: i + 1, title: episodeTitle }))
const head = ['焕离神火', '嗔兽孔雀', '幻指结界']
const tail = ['蛊毒惑乱', '崅炎羁绊', '穷源溯流', '紫林魄殇']
const combined = listed([...head, ...tail.map((name, i) => `${chapter}篇0${i + 1} ${name}`)])

const item = (
  source: NonNullable<BiliItem['source']>, seasonId: number, name: string, totalEps: number,
  episodes: NonNullable<BiliItem['episodes']>, patch: Partial<BiliItem> = {}
): BiliItem => ({
  source, seasonId, title: name, cover: null, indexShow: `全${totalEps}话`, totalEps,
  airedEps: totalEps, type: 'tv', styles: '', yearSeason: null, episodes, ...patch,
})

const work: Work = {
  id: 'w1', title, titleOriginal: null, aliases: [], type: 'tv', coverUrl: null, coverSeed: title,
  biliSeasonId: 100, bgmId: null, pinned: false, deletedAt: null, yearSeason: null,
  createdAt: 1, updatedAt: 1,
}

function season(patch: Partial<Season> = {}): Season {
  return {
    id: 's1', workId: work.id, label: '第 1 季', order: 1, totalEps: 3, airedEps: 3,
    watchedEps: 1, status: 'watching', prevStatus: null, startedAt: null, finishedAt: null,
    lastWatchedAt: null, updatedAt: 1, biliSeasonId: 100, sourceId: 100, source: 'bili',
    coverUrl: null, episodes: null, ...patch,
  }
}

async function seed(target = season()) {
  await db.works.add({ ...work })
  await db.seasons.add(target)
}

async function setCurrentItem(current: BiliItem, patch: Partial<Season> = {}) {
  await db.seasons.update('s1', {
    sourceId: current.seasonId,
    biliSeasonId: current.source === 'bili' ? current.seasonId : null,
    source: current.source,
    sourceTitle: current.title,
    sourceYear: current.yearSeason,
    mediaType: current.type,
    totalEps: current.totalEps,
    airedEps: current.airedEps,
    episodes: current.episodes,
    ...patch,
  })
}

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
})

describe('relinkWork 身份保护', () => {
  it('指定季度 ID 已失效时拒绝操作，不回退并改写第一季', async () => {
    await seed()
    await db.seasons.add(season({ id: 's2', label: '第 2 季', order: 2, sourceId: 200, biliSeasonId: 200 }))
    const beforeWork = await db.works.get('w1')
    const beforeSeasons = await db.seasons.toArray()

    await expect(relinkWork('w1', 'missing', item('bgm', 900, title, 3, listed(head))))
      .rejects.toThrow('指定的季度不存在')

    expect(await db.works.get('w1')).toEqual(beforeWork)
    expect(await db.seasons.toArray()).toEqual(beforeSeasons)
  })

  it.each([
    ['主来源', { sourceId: 700, sourceLinks: undefined }],
    ['备用来源', { sourceId: 701, sourceLinks: [{ key: 'bgm:700', title: '已绑定来源' }] }],
  ])('候选的%s已被其他季度占用时拒绝，且不写入目标季度', async (_kind, binding) => {
    await seed()
    await db.seasons.add(season({
      id: 's2', label: '第 2 季', order: 2, source: 'bgm',
      sourceId: binding.sourceId, biliSeasonId: null,
      sourceLinks: binding.sourceLinks,
    }))
    const before = await db.seasons.get('s1')

    await expect(relinkWork('w1', 's1', item('bgm', 700, title, 3, listed(head))))
      .rejects.toThrow('已绑定到其他季度')

    expect(await db.seasons.get('s1')).toEqual(before)
  })

  it('拒绝把已核实为合集分篇的季度改绑到合集，保留看完状态和观看记录', async () => {
    const part = item('bgm', 20, title, 3, listed(head))
    await seed(season({ watchedEps: 3, status: 'done', prevStatus: 'watching', finishedAt: 20 }))
    await setCurrentItem(part)
    await db.logs.add({ id: 'log1', seasonId: 's1', fromEp: 0, toEp: 3, at: 20, source: 'tap' })
    const before = await db.seasons.get('s1')
    const bundle = item('bili', 10, title, 7, combined, { seriesTitle: title })

    await expect(relinkWork('w1', 's1', bundle)).rejects.toThrow('跨季合集')

    expect(await db.seasons.get('s1')).toEqual(before)
    expect(await db.logs.toArray()).toHaveLength(1)
  })

  it('拒绝把已核实为7集合集的季度反向改绑到3集篇章，保留续看点', async () => {
    const bundle = item('bili', 10, title, 7, combined, { seriesTitle: title })
    await seed(season({ totalEps: 7, airedEps: 7, watchedEps: 3, resume: { episode: 4, seconds: 125 } }))
    await setCurrentItem(bundle)
    const before = await db.seasons.get('s1')
    const part = item('bgm', 20, title, 3, listed(head))

    await expect(relinkWork('w1', 's1', part)).rejects.toThrow('分篇')

    expect(await db.seasons.get('s1')).toEqual(before)
  })

  it('跨源分集证据确认同一内容时保留备用关系，并把原主来源保留下来', async () => {
    const episodes = listed(['启程的约定', '旅途中的伙伴', '抵达新的城镇'])
    const current = item('bili', 100, '测试作品', 3, episodes)
    await seed(season({ sourceTitle: current.title, episodes, sourceLinks: [{ key: 'iqiyi:300', title: '已确认备用来源' }] }))
    const alternate = item('bgm', 200, '测试作品', 3, episodes)

    await relinkWork('w1', 's1', alternate)

    const saved = await db.seasons.get('s1')
    expect(saved).toMatchObject({ source: 'bgm', sourceId: 200, sourceTitle: '测试作品' })
    expect(saved?.sourceLinks).toEqual([
      { key: 'iqiyi:300', title: '已确认备用来源' },
      { key: 'bili:100', title: '测试作品' },
    ])
  })

  it('首次核实换源也会写入原主来源键，并保留进度和续看点', async () => {
    const episodes = listed(head)
    await seed(season({ sourceTitle: title, episodes, resume: { episode: 2, seconds: 75 }, resumeAt: 10 }))

    await relinkWork('w1', 's1', item('bgm', 200, title, 3, episodes))

    expect(await db.seasons.get('s1')).toMatchObject({
      source: 'bgm', sourceId: 200, sourceLinks: [{ key: 'bili:100', title }],
      watchedEps: 1, status: 'watching', resume: { episode: 2, seconds: 75 }, resumeAt: 10,
    })
  })

  it('已确认的整季备用来源可以升为主来源，旧主来源及其他区间关系保留', async () => {
    await seed(season({ sourceLinks: [
      { key: 'bgm:200', title },
      { key: 'bgm:201', title: chapter, start: 2, end: 3 },
    ] }))

    await relinkWork('w1', 's1', item('bgm', 200, title, 3, []))

    expect((await db.seasons.get('s1'))?.sourceLinks).toEqual([
      { key: 'bgm:201', title: chapter, start: 2, end: 3 },
      { key: 'bili:100', title },
    ])
  })

  it('同毫秒来回切换主来源，换源前后的快照双向合并均不撤销换源', async () => {
    const episodes = listed(head)
    await seed(season({ sourceTitle: title, episodes, updatedAt: 12,
      sourceLinks: [{ key: 'bgm:200', title }, { key: 'iqiyi:300', title }],
      sourceLinkAt: { 'bgm:200': 10, 'iqiyi:300': 11 } }))
    const clock = vi.spyOn(Date, 'now').mockReturnValue(12)
    try {
      const before = await buildSnapshot()
      await relinkWork('w1', 's1', item('bgm', 200, title, 3, episodes))
      const switched = await buildSnapshot()
      for (const [local, incoming] of [[switched, before], [before, switched]]) {
        await db.seasons.put(local.seasons[0])
        await mergeSnapshot(incoming)
        expect(await db.seasons.get('s1')).toMatchObject({ sourceId: 200, watchedEps: 1,
          sourceLinks: [{ key: 'iqiyi:300', title }, { key: 'bili:100', title }],
        })
      }
      await relinkWork('w1', 's1', item('bili', 100, title, 3, episodes))
      await mergeSnapshot(switched)
      const saved = (await db.seasons.get('s1'))!
      expect(saved.sourceId).toBe(100)
      expect(saved.sourceLinkAt?.['bgm:200']).toBeGreaterThan(switched.seasons[0].sourceLinkAt!['bgm:200'])
      expect(saved.sourceLinkAt?.['iqiyi:300']).toBe(11)
      expect(saved.sourceLinks?.map(link => link.key).sort()).toEqual(['bgm:200', 'iqiyi:300'])
    } finally {
      clock.mockRestore()
    }
  })

  it('未核实为相同内容的换源不沿用旧主来源的解除记录', async () => {
    await seed(season({ watchedEps: 0, sourceLinks: [], sourceLinkAt: { 'bgm:300': 10 } }))
    await relinkWork('w1', 's1', item('bgm', 400, '完全不同的作品', 3, []))
    const saved = (await db.seasons.get('s1'))!
    expect(saved.sourceId).toBe(400)
    expect(saved.sourceLinks).toEqual([])
    expect(saved.sourceLinkAt).toBeUndefined()
  })

  it('详情缺失时也不能把只关联一个区间的备用来源升为整季', async () => {
    await seed(season({ sourceLinks: [{ key: 'bgm:200', title, start: 1, end: 3 }] }))
    const before = await db.seasons.get('s1')

    await expect(relinkWork('w1', 's1', item('bgm', 200, title, 3, []))).rejects.toThrow('一段内容')

    expect(await db.seasons.get('s1')).toEqual(before)
  })

  it.each([
    { watchedEps: 3, status: 'done' as const, prevStatus: null, finishedAt: 20 },
    { watchedEps: 3, status: 'done' as const, prevStatus: 'wish' as const, finishedAt: 20 },
    { watchedEps: 1, status: 'watching' as const, prevStatus: null, finishedAt: null },
    { watchedEps: 0, status: 'wish' as const, prevStatus: null, finishedAt: null, resume: { episode: 1, seconds: 80 } },
  ])('同名候选从3集扩到7集但分集无法核实时保留原状态与观看数据（%j）', async (progress) => {
    await seed(season({ sourceTitle: title, episodes: listed(head), ...progress }))
    await db.logs.add({ id: 'log1', seasonId: 's1', fromEp: 0, toEp: progress.watchedEps, at: 20, source: 'tap' })
    const beforeWork = await db.works.get('w1')
    const beforeSeason = await db.seasons.get('s1')
    const beforeLogs = await db.logs.toArray()

    await expect(relinkWork('w1', 's1', item('bgm', 200, title, 7, [])))
      .rejects.toThrow('尚未核实是否为跨季合集')

    expect(await db.works.get('w1')).toEqual(beforeWork)
    expect(await db.seasons.get('s1')).toEqual(beforeSeason)
    expect(await db.logs.toArray()).toEqual(beforeLogs)
  })

  it.each([
    item('bgm', 200, title, 3, []),
    item('bgm', 200, `${title}·${chapter}篇`, 4, listed(['第1集', '第2集', '第3集', '第4集'])),
    item('bgm', 200, chapter, 4, [], { seriesTitle: title, totalEps: null }),
  ])('已有观看数据的合集不能换成未核实的分篇 $title', async candidate => {
    await seed(season({ totalEps: 7, airedEps: 7, episodes: combined, watchedEps: 2, resume: { episode: 3, seconds: 39 } }))
    const before = await db.seasons.get('s1')
    await expect(relinkWork('w1', 's1', candidate)).rejects.toThrow('尚未核实是否为跨季合集')
    expect(await db.seasons.get('s1')).toEqual(before)
    expect(await db.works.get('w1')).toEqual(work)
  })

  it('没有观看进度或已确认关系时仍允许手动重新检索换源', async () => {
    await seed(season({ watchedEps: 0, status: 'wish' }))
    const candidate = item('bgm', 200, title, 7, [])

    await relinkWork('w1', 's1', candidate)

    expect(await db.seasons.get('s1')).toMatchObject({ source: 'bgm', sourceId: 200, totalEps: 7, status: 'wish' })
  })

  it('同一主来源的未知集数刷新不清掉看完状态、已知分集或备用关系', async () => {
    const links = [{ key: 'bgm:200', title }]
    await seed(season({ watchedEps: 3, status: 'done', prevStatus: 'watching', finishedAt: 20,
      episodes: listed(head), sourceLinks: links }))
    const candidate = item('bili', 100, title, 3, [], { totalEps: null, airedEps: null })

    await relinkWork('w1', 's1', candidate)

    expect(await db.seasons.get('s1')).toMatchObject({ totalEps: 3, watchedEps: 3, status: 'done',
      prevStatus: 'watching', finishedAt: 20, episodes: listed(head), sourceLinks: links })
  })

  it('只更新指定的非主季，并写入该来源的标题、别名、年份和类型', async () => {
    await seed()
    await db.seasons.add(season({ id: 's2', order: 2, label: '第 2 季', sourceId: null, biliSeasonId: null }))
    const beforeFirst = await db.seasons.get('s1')
    const candidate = item('bgm', 200, `${title} 第二季`, 3, listed(tail.slice(0, 3)), {
      originalTitle: '原始标题', catalogAliases: ['登记别名'], yearSeason: '2023 夏', type: 'ova',
    })

    await relinkWork('w1', 's2', candidate)

    expect(await db.seasons.get('s1')).toEqual(beforeFirst)
    expect(await db.works.get('w1')).toMatchObject({ title, type: 'tv', yearSeason: null })
    expect(await db.seasons.get('s2')).toMatchObject({ sourceTitle: candidate.title,
      sourceAliases: ['原始标题', '登记别名'], sourceYear: '2023 夏', mediaType: 'ova', sourceId: 200 })
  })

  it('季度写入失败时回滚同一事务里已更新的作品资料', async () => {
    await seed()
    const beforeWork = await db.works.get('w1')
    const beforeSeason = await db.seasons.get('s1')
    const fail = () => { throw new Error('测试写入失败') }
    db.seasons.hook('updating', fail)
    try {
      await expect(relinkWork('w1', 's1', item('bgm', 200, '新标题', 3, listed(head))))
        .rejects.toThrow('测试写入失败')
    } finally {
      db.seasons.hook('updating').unsubscribe(fail)
    }

    expect(await db.works.get('w1')).toEqual(beforeWork)
    expect(await db.seasons.get('s1')).toEqual(beforeSeason)
  })

  it('并发把同一来源绑定到不同季度时，在写事务内复查只允许一个成功', async () => {
    await seed()
    await db.works.add({ ...work, id: 'w2' })
    await db.seasons.add(season({ id: 's2', workId: 'w2', sourceId: 101, biliSeasonId: 101 }))
    const candidate = item('bgm', 200, title, 3, [])

    const results = await Promise.allSettled([
      relinkWork('w1', 's1', candidate), relinkWork('w2', 's2', candidate),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const failure = results.find((result) => result.status === 'rejected')
    expect(failure?.status === 'rejected' && failure.reason.message).toContain('已绑定到其他季度')
    expect((await db.seasons.toArray()).filter((saved) => saved.source === 'bgm' && saved.sourceId === 200))
      .toHaveLength(1)
  })

  it('旧季已有备用来源但候选无法核实同一内容时拒绝，不丢弃已确认关联', async () => {
    await seed(season({ sourceLinks: [{ key: 'bgm:300', title: '原备用来源' }] }))
    const before = await db.seasons.get('s1')
    const different = item('bgm', 400, '完全不同的作品', 3, listed(head))

    await expect(relinkWork('w1', 's1', different)).rejects.toThrow('已有备用来源')

    expect(await db.seasons.get('s1')).toEqual(before)
  })
})
