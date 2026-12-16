import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { planBadEpNo } from '@/lib/reviewPlan'
import { refreshSeasonEpisodes } from '@/lib/series'

/**
 * 「分集号不从 1 开始」的修复。
 *
 * 用户库里《沧元图 第二季》的分集停在 31 起（当年抓的是 Bangumi 的系列累计号），
 * 而数据源现在给的是 1..29。这条测试盯的是**修复必须直接问这个条目**，
 * 不能靠「搜作品名再比 id」——搜索结果里是 B 站 season 号，跟 subject 号不在一个空间，
 * 那样永远匹配不上，最后还会把没修好的季误标成「数据源原样」放过。
 */

const season = (p: { id: string; source?: 'bili' | 'bgm'; sourceId?: number | null; from?: number }) => ({
  id: p.id,
  workId: 'w1',
  label: '第二季',
  order: 2,
  totalEps: 29,
  airedEps: 29,
  watchedEps: 0,
  status: 'wish' as const,
  prevStatus: null,
  startedAt: null,
  finishedAt: null,
  lastWatchedAt: null,
  updatedAt: 1,
  source: p.source ?? ('bgm' as const),
  sourceId: p.sourceId ?? null,
  biliSeasonId: null,
  coverUrl: null,
  episodes: Array.from({ length: 3 }, (_, i) => ({ no: (p.from ?? 1) + i, title: `第 ${(p.from ?? 1) + i} 话` })),
})

const stubFetch = (episodes: { no: number; title: string }[] | null, status = 200) => {
  const fn = vi.fn(async () => ({
    status,
    json: async () => (episodes ? { episodes } : { ok: false }),
  }))
  vi.stubGlobal('fetch', fn as never)
  return fn
}

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('批量修复分集号时，不同作品并行，最多三条请求，不动未勾选的季', async () => {
  const fixtures = []
  for (let i = 0; i < 5; i += 1) {
    const { work, season: entry } = await createWork({ title: `修复样本 ${i}` })
    const row = { ...entry, source: 'bgm' as const, sourceId: 1000 + i, episodes: [{ no: 31, title: '归位' }] }
    await db.seasons.put(row)
    fixtures.push({ work, row })
  }
  let release = () => {}
  const pending = new Promise<void>((r) => { release = r })
  const fetch = vi.fn(async () => {
    await pending
    return Response.json({ episodes: [{ no: 1, title: '归位' }] })
  })
  vi.stubGlobal('fetch', fetch)
  const [action] = planBadEpNo(fixtures.map((x) => x.work), fixtures.map((x) => x.row))
  const repair = action.apply(fixtures.slice(0, 4).map((x) => x.row.id), {})
  try {
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
  } finally {
    release()
  }
  expect(await repair).toContain('4 季集号已按数据源归位')
  expect(fetch).toHaveBeenCalledTimes(4)
  expect((await db.seasons.get(fixtures[4].row.id))?.episodes?.[0].no).toBe(31)
})

describe('refreshSeasonEpisodes', () => {
  it('有条目 id 就直接问详情：累计号被数据源的 1..N 顶掉', async () => {
    await db.seasons.put(season({ id: 's2', sourceId: 458935, from: 31 }) as never)
    const fn = stubFetch([
      { no: 1, title: '归途' },
      { no: 2, title: '重逢' },
    ])

    expect(await refreshSeasonEpisodes('s2')).toBe('fixed')
    // 问的是这一条，不是搜出来的某一条
    expect(fn).toHaveBeenCalledWith('/api/bgm/subject?id=458935', { signal: expect.any(AbortSignal) })

    const after = await db.seasons.get('s2')
    expect(after?.episodes?.map((e) => e.no)).toEqual([1, 2])
    expect(after?.episodes?.map((e) => e.title)).toEqual(['归途', '重逢'])
    expect(after?.epNoNative).toBe(false)
  })

  it('数据源本身就从第 2 集起（B 站缺第 1 集）：原样存下并打标，一个数字都不改', async () => {
    await db.seasons.put(season({ id: 'k', source: 'bili', sourceId: 44860 }) as never)
    stubFetch([
      { no: 2, title: '刀匠村' },
      { no: 3, title: '缘壹' },
    ])

    expect(await refreshSeasonEpisodes('k')).toBe('native')

    const after = await db.seasons.get('k')
    expect(after?.episodes?.map((e) => e.no)).toEqual([2, 3])
    expect(after?.epNoNative).toBe(true)
  })

  it('没有条目 id 就不猜：返回 no-id，本地一个字节都不动', async () => {
    await db.seasons.put(season({ id: 'noid', sourceId: null, from: 12 }) as never)
    const fn = stubFetch([{ no: 1, title: 'x' }])

    expect(await refreshSeasonEpisodes('noid')).toBe('no-id')
    expect(fn).not.toHaveBeenCalled()

    const after = await db.seasons.get('noid')
    expect(after?.episodes?.map((e) => e.no)).toEqual([12, 13, 14])
    expect(after?.epNoNative).toBeUndefined()
  })

  it('接口没给分集（条目失效/网络）就返回 failed，不动本地', async () => {
    await db.seasons.put(season({ id: 'bad', sourceId: 999 }) as never)
    stubFetch(null)

    expect(await refreshSeasonEpisodes('bad')).toBe('failed')

    const after = await db.seasons.get('bad')
    expect(after?.episodes?.map((e) => e.no)).toEqual([1, 2, 3])
  })


  it('集号归位时，观看记录也一起平移（否则历史指向不存在的集）', async () => {
    await db.seasons.put(season({ id: 's2', sourceId: 458935, from: 31 }) as never)
    await db.logs.put({
      id: 'l1',
      seasonId: 's2',
      fromEp: 30,
      toEp: 35,
      at: Date.now(),
      source: 'tap',
    } as never)
    stubFetch([
      { no: 1, title: '归途' },
      { no: 2, title: '重逢' },
    ])

    await refreshSeasonEpisodes('s2')

    const log = await db.logs.get('l1')
    expect([log?.fromEp, log?.toEp]).toEqual([0, 5])
  })

  it('季已经不在库里 → gone，而不是「网络没拉到」', async () => {
    expect(await refreshSeasonEpisodes('已经并掉了')).toBe('gone')
  })

  it('请求抛异常也不崩，按 failed 处理', async () => {
    await db.seasons.put(season({ id: 'boom', sourceId: 1 }) as never)
    vi.stubGlobal('fetch', (async () => {
      throw new Error('offline')
    }) as never)

    expect(await refreshSeasonEpisodes('boom')).toBe('failed')
  })
})
