import { describe, expect, it } from 'vitest'
import { buildCsv } from '@/lib/csv'
import type { Season, Work } from '@/types'

function work(over: Partial<Work> = {}): Work {
  return {
    id: 'w1',
    title: '葬送的芙莉莲',
    titleOriginal: null,
    aliases: [],
    type: 'tv',
    coverUrl: null,
    coverSeed: 'x',
    biliSeasonId: null,
    bgmId: null,
    pinned: false,
    deletedAt: null,
    yearSeason: '2023 秋',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  }
}

function season(over: Partial<Season> = {}): Season {
  return {
    id: 's1',
    workId: 'w1',
    label: '第 1 季',
    order: 1,
    totalEps: 28,
    airedEps: 28,
    watchedEps: 5,
    status: 'watching',
    prevStatus: null,
    startedAt: new Date(2026, 10, 25).getTime(),
    finishedAt: null,
    lastWatchedAt: null,
    updatedAt: 1,
    ...over,
  }
}

const lines = (csv: string) => csv.replace(/^\ufeff/, '').trim().split('\r\n')

describe('导出 CSV', () => {
  it('带 BOM，Excel 打开中文不乱码', () => {
    expect(buildCsv([work()], [season()]).startsWith('\ufeff')).toBe(true)
  })

  it('表头是中文，一季一行', () => {
    const l = lines(buildCsv([work()], [season()]))
    expect(l[0]).toBe('作品,季,状态,已看,总集数,类型,季度,开始看,看完')
    expect(l[1]).toBe('葬送的芙莉莲,第 1 季,在追,5,28,TV,2023 秋,2026-11-25,')
  })

  it('标题里有逗号、引号时按 Excel 规矩转义', () => {
    const w = work({ title: '斩·赤红之瞳，第"二"季' })
    const line = lines(buildCsv([w], [season()]))[1]
    expect(line).toContain('"斩·赤红之瞳，第""二""季"')
  })

  it('公式样式的标题和季名在 CSV 中按文本导出', () => {
    const csv = buildCsv([work({ title: '=1+2' })], [season({ label: '  +三' })])
    expect(lines(csv)[1]).toMatch(/^'=1\+2,'  \+三,/)
  })

  it('总集数未知时留空，不写 null', () => {
    const line = lines(buildCsv([work()], [season({ totalEps: null })]))[1]
    expect(line).toContain(',5,,TV,')
  })

  it('按作品名、再按季号排序', () => {
    const ws = [work({ id: 'a', title: 'B 番' }), work({ id: 'b', title: 'A 番' })]
    const ss = [
      season({ id: 's1', workId: 'a', order: 2, label: '第二季' }),
      season({ id: 's2', workId: 'a', order: 1, label: '第 1 季' }),
      season({ id: 's3', workId: 'b', order: 1 }),
    ]
    const l = lines(buildCsv(ws, ss))
    expect(l[1].startsWith('A 番')).toBe(true)
    expect(l[2]).toContain('第 1 季')
    expect(l[3]).toContain('第二季')
  })

  it('没有对应作品的季（比如刚被合并走）不会出现', () => {
    const l = lines(buildCsv([work()], [season(), season({ id: 'x', workId: 'gone' })]))
    expect(l).toHaveLength(2)
  })

  it('完成时间会写进去', () => {
    const s = season({ status: 'done', finishedAt: new Date(2026, 11, 2).getTime() })
    expect(lines(buildCsv([work()], [s]))[1]).toContain('2026-12-02')
  })
})
