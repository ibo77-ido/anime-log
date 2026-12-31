import { describe, expect, it } from 'vitest'
import { blankPosition, type Position, type ShelfRecord } from './mediaShelf'
import { filterShelf, orderedShelf, shelfPage } from './mediaShelfFilter'

function record(id: string, patch: Partial<ShelfRecord> = {}): ShelfRecord {
  return {
    id, kind: 'novel', title: id, author: '', edition: '', year: '', region: '', sourceRef: '',
    links: [], linksAt: 0, progressAt: 1, updatedAt: 1, deletedAt: 0, restoredAt: 0,
    position: blankPosition(patch.kind ?? 'novel'), ...patch,
  }
}

const at = (kind: ShelfRecord['kind'], fields: Partial<Position>) => Object.assign(blankPosition(kind), fields)
const ids = (entries: ReturnType<typeof orderedShelf>) => entries.map(({ row }) => row.id)

describe('书架本机检索', () => {
  it('跨标题、作者、版次和年份逐词匹配，兼容全半角、大小写和多余空格', () => {
    const entries = orderedShelf([
      record('a', { title: 'Ｄｕｎｅ 沙丘', author: 'Frank', edition: '修订版', year: '2021' }),
      record('b', { title: '沙丘', author: 'Frank', edition: '初版', year: '2021' }),
    ], false, 'recent')
    expect(ids(filterShelf(entries, '  FRANK　ｄＵｎＥ  修订 ２０２１ ', 'all', 'all'))).toEqual(['a'])
    expect(ids(filterShelf(entries, '沙丘 2021', 'all', 'all'))).toEqual(['a', 'b'])
    expect(ids(filterShelf(entries, '《沙丘》 ２０２１ 作者：Frank', 'all', 'all'))).toEqual(['a', 'b'])
    expect(filterShelf(entries, '沙丘 2022', 'all', 'all')).toHaveLength(0)
    expect(filterShelf(entries, '   ', 'all', 'all')).toBe(entries)
  })

  it('不检索地区、进度、来源编号或链接，不合并同名版本', () => {
    const first = record('a', { title: '灯塔', region: '英国', sourceRef: 'bgm:subject:2333',
      position: at('novel', { part: '上篇' }),
      links: [{ label: '资料入口', level: 'info', url: 'https://bgm.tv/subject/2333' }] })
    const entries = orderedShelf([first, { ...first, id: 'b', edition: '第二版' }], false, 'recent')
    for (const q of ['英国', '上篇', '2333', '资料入口', 'bgm.tv']) {
      expect(filterShelf(entries, q, 'all', 'all')).toHaveLength(0)
    }
    expect(ids(filterShelf(entries, '灯塔', 'novel', 'inProgress'))).toEqual(['a', 'b'])
    expect(ids(filterShelf(entries, '第二版', 'novel', 'inProgress'))).toEqual(['b'])
    expect(filterShelf(entries, '灯塔', 'manga', 'inProgress')).toHaveLength(0)
    expect(filterShelf(entries, '灯塔', 'novel', 'completed')).toHaveLength(0)
  })

  it('卷册、章节名、页、分段、秒数、日期或集期章话数均可独立构成进行中', () => {
    const rows = [
      record('卷', { position: at('novel', { volume: '上册' }) }),
      record('章节', { position: at('novel', { chapter: '未开始' }) }),
      record('页', { kind: 'manga', position: at('manga', { page: 2 }) }),
      record('番外', { kind: 'manga', position: at('manga', { part: '下篇' }) }),
      record('分段', { kind: 'movie', position: at('movie', { part: '序幕' }) }),
      record('秒', { kind: 'movie', position: at('movie', { seconds: 1 }) }),
      record('日期', { kind: 'variety', position: at('variety', { date: '2024-05-01' }) }),
      ...(['novel', 'manga', 'series', 'documentary', 'variety'] as const).map(kind =>
        record(kind, { kind, position: at(kind, { number: 1 }) })),
    ]
    const entries = orderedShelf(rows, false, 'recent')
    expect(filterShelf(entries, '', 'all', 'inProgress')).toHaveLength(rows.length)
  })

  it('电影部号与纯空白不算进度，已完成优先于位置，删除与恢复另判范围', () => {
    const done = at('novel', { done: true, number: 5 })
    const rows = [
      record('a', { kind: 'movie', position: at('movie', { number: 1 }) }),
      record('b', { position: at('novel', { volume: '　', part: ' ', chapter: '  ' }) }),
      record('c', { position: done, deletedAt: 2, restoredAt: 3 }),
      record('d', { position: done, deletedAt: 3, restoredAt: 3 }),
      record('e', { position: at('novel', { part: '上' }), deletedAt: 2 }),
    ]
    const active = orderedShelf(rows, false, 'recent'), trash = orderedShelf(rows, true, 'recent')
    expect(ids(filterShelf(active, '', 'all', 'unstarted'))).toEqual(['a', 'b'])
    expect(ids(filterShelf(active, '', 'all', 'completed'))).toEqual(['c'])
    expect(filterShelf(active, '', 'all', 'inProgress')).toHaveLength(0)
    expect(ids(filterShelf(trash, '', 'all', 'completed'))).toEqual(['d'])
    expect(ids(filterShelf(trash, 'e', 'novel', 'inProgress'))).toEqual(['e'])
  })

  it('按最近更新或真实进度排序，不拿新收藏、资料编辑或恢复时间充当进度', () => {
    const rows = [
      record('a', { progressAt: 100 }),
      record('b', { progressAt: 2, linksAt: 200, position: at('novel', { part: '上' }) }),
      record('c', { progressAt: 3, updatedAt: 50, position: at('novel', { done: true }) }),
      record('d', { deletedAt: 12, restoredAt: 300 }),
    ]
    expect(ids(orderedShelf(rows, false, 'recent'))).toEqual(['d', 'b', 'a', 'c'])
    expect(ids(orderedShelf(rows, false, 'progress'))).toEqual(['c', 'b', 'd', 'a'])
    expect(rows.map(row => row.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('标题和版次用自然数字顺序，年份降序时无明确年份的靠后，同值按编号稳定排序', () => {
    const rows = [
      record('c', { title: '灯塔10', year: '２０２３年' }),
      record('b', { title: '灯塔2', edition: '第10版', year: '未知' }),
      record('a', { title: '灯塔2', edition: '第2版', year: '1999' }),
      record('d', { title: '灯塔3' }),
    ]
    expect(ids(orderedShelf(rows, false, 'title'))).toEqual(['a', 'b', 'd', 'c'])
    expect(ids(orderedShelf(rows, false, 'year'))).toEqual(['c', 'a', 'b', 'd'])
  })

  it('先查全库再分页，深页条目可以直接命中；记录减少后不会卡在空页', () => {
    const rows = Array.from({ length: 2401 }, (_, i) => record(`书${i}`, { updatedAt: i + 1 }))
    const entries = orderedShelf(rows, false, 'recent')
    expect(shelfPage(entries, 1).entries).toHaveLength(24)
    expect(shelfPage(entries, 101).entries[0].row.id).toBe('书0')
    const matches = filterShelf(entries, '书0', 'all', 'all')
    expect(shelfPage(matches, 101)).toMatchObject({ page: 1, pages: 1, entries: [{ row: { id: '书0' } }] })
    expect(shelfPage(entries.slice(1), 101).page).toBe(100)
    expect(shelfPage([], 2)).toEqual({ page: 1, pages: 1, entries: [] })
  })
})
