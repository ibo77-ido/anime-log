import { afterEach, describe, expect, it, vi } from 'vitest'
import { identityAudit } from '@/lib/identityAudit'
import type { Season, Work } from '@/types'

const work = (id = 'w', deletedAt: number | null = null): Work => ({
  id, title: '测试作品', titleOriginal: null, aliases: [], type: 'tv', coverUrl: null,
  coverSeed: id, biliSeasonId: null, bgmId: null, pinned: false, deletedAt,
  yearSeason: null, createdAt: 1, updatedAt: 1,
})
const season = (id = 's', patch: Partial<Season> = {}): Season => ({
  id, workId: 'w', label: '第一季', order: 1, totalEps: 7, airedEps: 7, watchedEps: 4,
  status: 'watching', prevStatus: null, startedAt: 1, finishedAt: null, lastWatchedAt: 1,
  updatedAt: 1, source: 'bili', sourceId: 1, ...patch,
})

afterEach(() => vi.unstubAllGlobals())

describe('纯本地身份一致性体检', () => {
  it('空输入与合法全篇/分篇关联不报警，不要求另建关联目标季度', () => {
    expect(identityAudit([], [])).toEqual([])
    expect(identityAudit([work()], [season('s', { sourceLinks: [
      { key: 'bgm:10', title: '上篇', start: 1, end: 3 },
      { key: 'bgm:11', title: '下篇', start: 4, end: 7 },
      { key: 'iqiyi:2', title: '全篇' },
    ] })])).toEqual([])
  })

  it('缺失所属作品报警，回收站作品仍存在不误报', () => {
    const warnings = identityAudit([work('deleted', 10)], [
      season('orphan', { workId: 'missing' }), season('recycled', { workId: 'deleted' }),
    ])
    expect(warnings).toMatchObject([{ kind: 'missingWork', workIds: ['missing'], seasonIds: ['orphan'] }])
  })

  it('孤儿与回收站不参与在库键冲突，但都检查关联范围', () => {
    const sourceLinks = [{ key: 'bili:1', title: '分篇', start: 4, end: 8 }]
    const warnings = identityAudit([work(), work('trash', 10)], [
      season('active'), season('orphan', { workId: 'missing', sourceLinks }),
      season('recycled', { workId: 'trash', sourceLinks }),
    ])
    expect(warnings).toMatchObject([
      { kind: 'missingWork', seasonIds: ['orphan'] },
      { kind: 'invalidRange', seasonIds: ['orphan'] },
      { kind: 'invalidRange', seasonIds: ['recycled'] },
    ])
  })

  it('单独出现的空键、非规范键和超出安全整数的键也报警', () => {
    const keys = ['', 'bili:01', 'unknown:1', 'bgm:9007199254740992', 'tencent:!']
    expect(identityAudit([work()], [season('s', { sourceLinks: keys.map(key => ({ key, title: '备用' })) })]))
      .toMatchObject(keys.map(sourceKey => ({ kind: 'invalidSourceKey', sourceKey, seasonIds: ['s'] })))
  })

  it('输入中的作品和季度重复 ID 分别报告，不静默覆盖', () => {
    const warnings = identityAudit([work(), work()], [season(), season()])
    expect(warnings.filter(w => w.kind === 'duplicateWorkId')).toMatchObject([{ workIds: ['w'] }])
    expect(warnings.filter(w => w.kind === 'duplicateSeasonId')).toMatchObject([{ seasonIds: ['s'] }])
  })

  it('重复季度 ID 保留全部不同归属，且同一归属不重复列出', () => {
    const warnings = identityAudit([work(), work('w2')], [
      season('same'), season('same', { workId: 'w2' }), season('same'),
    ])
    expect(warnings.filter(w => w.kind === 'duplicateSeasonId')).toMatchObject([
      { seasonIds: ['same'], workIds: ['w', 'w2'] },
    ])
  })

  it.each(['primary', 'linked', 'both'] as const)('跨季度 %s 来源键重复仅提示身份警告', mode => {
    const a = season('a', mode === 'linked' ? { sourceId: 2, sourceLinks: [{ key: 'bgm:9', title: '备用' }] } : {})
    const b = season('b', mode === 'primary' ? {} : { sourceId: 3, sourceLinks: [{ key: mode === 'both' ? 'bili:1' : 'bgm:9', title: '备用' }] })
    const warnings = identityAudit([work()], [a, b])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({ kind: 'sourceConflict', seasonIds: ['a', 'b'] })
    expect(warnings[0].message).toContain('不证明内容相同')
  })

  it('跨作品来源键重复也提示，其他来源相同数字 ID 不冲突', () => {
    expect(identityAudit([work(), work('w2')], [season(), season('s2', { workId: 'w2' })]))
      .toMatchObject([{ kind: 'sourceConflict', workIds: ['w', 'w2'] }])
    expect(identityAudit([work()], [season(), season('s2', { source: 'bgm' })])).toEqual([])
  })

  it('同一季度的自关联及重复关联只产生一组来源警告', () => {
    expect(identityAudit([work()], [season('s', { sourceLinks: [
      { key: 'bili:1', title: '自己' }, { key: 'bili:1', title: '重复' },
    ] })])).toMatchObject([{ kind: 'sourceConflict', seasonIds: ['s'], sourceKey: 'bili:1' }])
    expect(identityAudit([work()], [season('s', { sourceLinks: [
      { key: 'bgm:9', title: '备用' }, { key: 'bgm:9', title: '重复' },
    ] })])).toHaveLength(1)
  })

  it('主来源兼容旧 B站编号和腾讯 CID，回收站不制造在库冲突', () => {
    const warnings = identityAudit([work(), work('deleted', 10)], [
      season('old', { source: undefined, sourceId: undefined, biliSeasonId: 1 }),
      season('new'), season('recycled', { workId: 'deleted' }),
      season('qq1', { source: 'iqiyi', sourceId: 20, pageUrl: 'https://v.qq.com/x/cover/abc123/index.html' }),
      season('qq2', { source: 'iqiyi', sourceId: 21, pageUrl: 'https://v.qq.com/x/cover/abc123.html' }),
    ])
    expect(warnings).toMatchObject([
      { sourceKey: 'bili:1', seasonIds: ['old', 'new'] },
      { sourceKey: 'tencent:abc123', seasonIds: ['qq1', 'qq2'] },
    ])
  })

  it.each([
    { start: 4, end: 8 }, { start: 0, end: 3 }, { start: 5, end: 4 },
    { start: 1.5, end: 3 }, { start: 1, end: Infinity }, { start: 1 }, { end: 3 },
  ])('非法或越界范围 %j 报警', range => {
    expect(identityAudit([work()], [season('s', { sourceLinks: [{ key: 'bgm:9', title: '分篇', ...range }] })]))
      .toMatchObject([{ kind: 'invalidRange', sourceKey: 'bgm:9' }])
  })

  it('总集数未知时不推断上限，已知为零时仍检查越界', () => {
    const sourceLinks = [{ key: 'bgm:9', title: '分篇', start: 1, end: 3 }]
    expect(identityAudit([work()], [season('s', { totalEps: null, sourceLinks })])).toEqual([])
    expect(identityAudit([work()], [season('s', { totalEps: 0, sourceLinks })])).toMatchObject([{ kind: 'invalidRange' }])
  })

  it('手动同名条目无来源不报重复，不根据标题推断内容身份', () => {
    expect(identityAudit([work(), work('w2')], [
      season('s1', { sourceId: null }), season('s2', { workId: 'w2', sourceId: null }),
    ])).toEqual([])
  })

  it('冻结输入仍可重复扫描，既不联网也不访问 IndexedDB', () => {
    const fail = vi.fn(() => { throw new Error('禁止外部访问') })
    vi.stubGlobal('fetch', fail)
    vi.stubGlobal('indexedDB', { open: fail, deleteDatabase: fail })
    const link = Object.freeze({ key: 'bgm:9', title: '下篇', start: 4, end: 8 })
    const seasons = Object.freeze([Object.freeze(season('s', { sourceLinks: [link] }))])
    Object.freeze(seasons[0].sourceLinks)
    const works = Object.freeze([Object.freeze(work())])
    const before = JSON.stringify({ works, seasons })
    expect(identityAudit(works, seasons)).toEqual(identityAudit(works, seasons))
    expect(JSON.stringify({ works, seasons })).toBe(before)
    expect(fail).not.toHaveBeenCalled()
  })
})
