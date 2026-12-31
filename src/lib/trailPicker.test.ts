import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { draftRecord } from './mediaStore'
import { buildTrail } from './trail'
import { trailMatches, trailPicker } from './trailPicker'

const book = (id: string, edition: string) => ({ ...draftRecord('novel', '渡口'), id, edition, author: 'River', year: '2025' })
const first = book('read01', '初版'), second = book('read02', '修订版')
const film = { ...draftRecord('movie', '渡口'), id: 'film01' }
const deleted = { ...book('trash1', '旧版'), deletedAt: 1 }
const shelf = [first, second, film, deleted]
const entries = buildTrail([], shelf, {
  logs: [], trash: [], deleted: [],
  events: [first, second, first, first, film, deleted].map((row, i) => ({
    id: `event${i}`, recordId: row.id, before: row.position, after: { ...row.position, number: i + 1 },
    occurredAt: new Date(2025, 9, i + 1).getTime(), updatedAt: new Date(2025, 10, 10 - i).getTime(),
  })),
}, true).entries

describe('足迹补记候选', () => {
  it('只按足迹发生顺序列可编辑项，按版本去重，不用录入时间或作品名替代', () => {
    const picker = trailPicker([], shelf, 'all', entries)
    expect(trailMatches(picker, ' ').quick.map(c => c.key)).toEqual(['record:film01', 'record:read01', 'record:read02'])
    expect(picker.choices).toHaveLength(3)
    const scoped = trailPicker([], shelf, 'novel', entries)
    expect(scoped.recent.map(c => c.target.row)).toEqual([first, second])
    expect(trailMatches(scoped, '电影').matches).toEqual([])
    expect(trailPicker([], [], 'all', entries).recent).toEqual([])
    expect(trailPicker([], shelf, 'all', entries.map(e => ({ ...e, ref: undefined }))).recent).toEqual([])
  })

  it('无记录不虚构最近项，直选限三项，原下拉保留全部，分词可核对作者、版次和年份', () => {
    const books = Array.from({ length: 20 }, (_, i) => book(`book${i}`, `重印 ${i} 版`))
    const picker = trailPicker([], [...books, second], 'all', [])
    const empty = trailMatches(picker, '')
    expect(empty.label).toBe('可选收藏')
    expect(empty.quick).toHaveLength(3)
    expect(empty.matches).toHaveLength(21)
    expect(trailMatches(picker, '渡口 重印').matches).toHaveLength(20)
    expect(trailMatches(picker, ' ２０２５   river 修订 渡口 ').quick.map(c => c.target.row)).toEqual([second])
    expect(trailMatches(picker, '《渡口》 ２０２５ 作者：River').matches).toHaveLength(21)
    expect(trailMatches(picker, '渡口 作者：Riv').matches).toHaveLength(0)
    expect(trailMatches(picker, '未收录').quick).toEqual([])
  })

  it('标题、版本和尾号完全相同也能区分，不合并原 ID', () => {
    const picker = trailPicker([], [book('a-123456', '典藏'), book('b-123456', '典藏')], 'all', [])
    const { quick } = trailMatches(picker, '典藏')
    expect(quick).toHaveLength(2)
    expect(quick[0].code).not.toBe(quick[1].code)
    expect(picker.ambiguous.has(quick[0].name)).toBe(true)
  })
})
