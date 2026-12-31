import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db } from '@/db'
import { mediaKinds, mediaRef, type MediaHit } from '../../shared/media-discovery.mjs'
import { backfillRegion } from './backfillRegion'
import { backfillSourceId } from './backfillSourceId'
import { draftRecord } from './mediaStore'
import { bangumiIndex, discoveryKinds, hitVersions, localVersions, queryIssue, relatedVersions, reviewDraft, saveReview } from './discovery'

beforeEach(async () => {
  await Promise.all([db.works.clear(), db.seasons.clear(), db.mediaShelf.clear(), db.logs.clear(), db.recordEvents.clear()])
})
const hit: MediaHit = { kind: 'novel', source: 'bgm', sourceType: 'subject', sourceId: '17', title: '晴空', year: '2024', author: '小林' }

it('试用关闭即使沿用旧分类也只查动画，开启后按七类分流', () => {
  expect(discoveryKinds('all', true)).toEqual(['anime', ...mediaKinds])
  expect(discoveryKinds('screen', true)).toEqual(['movie', 'series', 'documentary', 'variety'])
  expect(discoveryKinds('manga', true)).toEqual(['manga'])
  expect(discoveryKinds('novel', false)).toEqual(['anime'])
})

it('空白、网址、文件路径及过长输入不作为公开标题发送', () => {
  for (const term of [' ', 'https://example.com/', 'C:\\private', 'file:///data', '晴空?token=abc', '天'.repeat(101)]) {
    expect(queryIssue(term)).not.toBe('')
  }
  expect(queryIssue('《晴空》 2024 作者：小林')).toBe('')
})

describe('本机身份', () => {
  it('作品级标记、异站同号、已删或归属不符不算季命中；主键和关联不重复', async () => {
    const { work, season } = await createWork({ title: '晴空', source: 'bili', sourceId: 17 })
    work.bgmId = 17
    const direct = { ...season, id: 'direct', source: 'bgm' as const, sourceLinks: [{ key: 'bgm:17', title: '晴空' }] }
    const index = bangumiIndex([{ work, season }, { work, season: direct },
      { work: { ...work, deletedAt: 10 }, season: { ...direct, id: 'deleted' } },
      { work, season: { ...direct, id: 'other', workId: 'other' } }])
    expect(index.get(17)?.map(v => v.id)).toEqual(['season:direct'])
  })

  it('分篇保留范围，多条命中不能自动选第一条，非法范围需核对', async () => {
    const { work, season } = await createWork({ title: '晴空', totalEps: 24 })
    season.sourceLinks = [
      { key: 'bgm:17', title: '前篇', start: 1, end: 12 }, { key: 'bgm:18', title: '后篇', start: 13, end: 25 },
      { key: 'bgm:19', title: '番外', start: 12 }, { key: 'bgm:017', title: '非法' },
      { key: 'bgm:1.5', title: '无效' }, { key: 'bgm:9007199254740992', title: '超大' },
    ]
    const index = bangumiIndex([{ work, season }, { work, season: { ...season, id: 'b', sourceLinks: [{ key: 'bgm:17', title: '前篇' }] } }])
    expect([...index.keys()]).toEqual([17, 18, 19])
    expect(index.get(17)).toMatchObject([{ id: `season:${season.id}`, range: '合集第 1–12 集' }, { id: 'season:b', range: undefined }])
    expect(index.get(18)?.[0].range).toBe('分篇范围待核对')
    expect(index.get(19)?.[0].range).toBe('分篇范围待核对')
  })

  it('本机检索识别季别名、年份和署名，不展示已删除记录', async () => {
    const row = { ...await createWork({ title: '晴空', aliases: ['蓝天'], yearSeason: '2024-01' }), multi: false }
    const book = { ...draftRecord('novel', '晴空'), year: '2024', author: '小林' }
    const shelf = [book, { ...book, author: '同名' }, { ...book, year: '2023' }, { ...book, deletedAt: 10 }]
    expect(localVersions(['anime'], '蓝天 2024', [row], shelf).map(v => v.id)).toEqual([`season:${row.season.id}`])
    expect(localVersions(['anime', 'novel'], '晴空 2024 作者：小林', [row], shelf).map(v => v.id)).toEqual([`record:${book.id}`])
    expect(localVersions(['anime'], '晴空 2023', [row], shelf)).toHaveLength(0)
  })

  it('同名或同编号不同媒介不合并；多个版次、年份或署名冲突时不标唯一', () => {
    const row = { ...draftRecord('novel', '晴空'), sourceRef: mediaRef(hit), author: '小林', year: '2024' }
    const peers = [row, { ...row, deletedAt: 1 }, draftRecord('novel', '晴空'), { ...row, kind: 'manga' as const }]
    expect(hitVersions(hit, peers)).toMatchObject({ exact: true, versions: [{ id: `record:${row.id}` }] })
    for (const conflict of [{ edition: '再版' }, { year: '2023' }, { author: '小木' }, { reviewKind: true }]) {
      expect(hitVersions({ ...hit, ...conflict }, peers).exact).toBe(false)
    }
    expect(hitVersions(hit, [...peers, { ...row, id: 'other', edition: '译本' }])).toMatchObject({ exact: false, versions: [{}, { id: 'record:other' }] })
  })
})

describe('核对写入', () => {
  it('七类均支持纯手动，并发重复提交在同一事务内被拦截', async () => {
    for (const kind of discoveryKinds('all', true)) {
      const draft = reviewDraft(kind, '晴空 2024')
      const outcomes = await Promise.allSettled([saveReview(draft), saveReview(draft)])
      expect(outcomes.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      expect(outcomes.find(r => r.status === 'fulfilled')?.value.id.startsWith(kind === 'anime' ? 'season:' : 'record:')).toBe(true)
    }
    expect(await db.works.count()).toBe(1)
    expect(await db.works.toArray()).toMatchObject([{ skipAutoLookup: true }])
    const cancelled = AbortSignal.abort()
    expect((await backfillRegion(undefined, cancelled)).total).toBe(0)
    expect((await backfillSourceId(undefined, cancelled)).total).toBe(0)
    expect(await db.seasons.toArray()).toMatchObject([{ status: 'wish', watchedEps: 0 }])
    expect(await db.mediaShelf.count()).toBe(6)
  })
  it('同源同版冲突不覆盖，显式改版后可另存，不允许跨分类冒用候选', async () => {
    const draft = reviewDraft('novel', '', hit)
    const first = await saveReview(draft)
    await expect(saveReview(draft)).rejects.toThrow(/版本/)
    const second = await saveReview({ ...draft, edition: '译本' })
    expect(second.id).not.toBe(first.id)
    await expect(saveReview({ ...draft, kind: 'movie' })).rejects.toThrow(/分类/)
    await expect(saveReview({ ...draft, hit: undefined })).rejects.toThrow(/已有/)
    expect(await db.mediaShelf.count()).toBe(2)
  })
})

describe('收藏时可选记进度', () => {
  it('七类显式进度只产生一条足迹，重复提交不增加也不覆盖，手动动画不补全', async () => {
    for (const kind of discoveryKinds('all', true)) {
      const progress = kind === 'movie' ? 1 : 6
      const draft = { ...reviewDraft(kind, '初雪'), progress }
      const saved = await saveReview(draft)
      await expect(saveReview({ ...draft, progress: 0 })).rejects.toThrow(/已有|同名/)
      const id = saved.id.slice(7)
      if (kind === 'anime') {
        expect(await db.seasons.get(id)).toMatchObject({ watchedEps: 6, status: 'watching' })
        expect(await db.logs.toArray()).toMatchObject([{ seasonId: id, fromEp: 0, toEp: 6 }])
      } else {
        expect((await db.mediaShelf.get(id))?.position).toMatchObject({ number: progress, done: kind === 'movie' })
        expect(await db.recordEvents.where('recordId').equals(id).toArray()).toMatchObject([{ before: { number: 0 }, after: { number: progress } }])
      }
    }
    expect(await db.recordEvents.count()).toBe(6)
    expect(await db.works.toArray()).toMatchObject([{ skipAutoLookup: true }])
  })
  it('电影必须明确标完，非法进度不能产生作品、日志或事件', async () => {
    for (const kind of ['anime', 'movie', 'novel'] as const) {
      for (const progress of [-1, 1.1, NaN, 10000000, ...(kind === 'novel' ? [] : [2])]) {
        await expect(saveReview({ ...reviewDraft(kind, '长夜'), type: 'movie', progress })).rejects.toThrow(/进度/)
      }
    }
    expect(await Promise.all([db.works.count(), db.seasons.count(), db.mediaShelf.count(), db.logs.count(), db.recordEvents.count()])).toEqual([0, 0, 0, 0, 0])
    await saveReview({ ...reviewDraft('anime', '长夜'), type: 'movie', progress: 1 })
    expect(await db.seasons.toArray()).toMatchObject([{ watchedEps: 1, status: 'done' }])
  })
  it('同名不同版提示不合并、不越界，同来源条目只出现一次', () => {
    const book = draftRecord('novel', '晴空')
    const source = { id: `record:${book.id}` as const, title: '晴空', detail: '译本' }
    const second = { ...book, id: 'two', edition: '再版' }
    const matches = relatedVersions('novel', ' 晴 空 ', [], [book, second, { ...book, id: 'removed', deletedAt: 1 }, draftRecord('manga', '晴空')], [source])
    expect(matches.map(v => v.id)).toEqual([source.id, 'record:two'])
  })
})
