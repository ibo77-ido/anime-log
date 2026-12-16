import { describe, expect, it } from 'vitest'
import { applicableBackfills, prepareBackfill } from '@/lib/backfill'
import { parseWatchDate } from '@/lib/watchdate'

describe('补记校验与排序', () => {
  it('按观看日期从早到晚排，不管填写顺序', () => {
    const r = prepareBackfill([
      { ep: '8', date: '2026-10-20' },
      { ep: '6', date: '2026-10-05' },
      { ep: '7', date: '2026-10-12' },
    ])
    expect(r.error).toBeNull()
    expect(r.items.map((x) => x.ep)).toEqual([6, 7, 8])
    expect(r.items.map((x) => x.wd.precision)).toEqual(['day', 'day', 'day'])
  })

  it('只记到年/月也能排，月精度按当月起点排', () => {
    const r = prepareBackfill([
      { ep: '4', date: '2026-11' },
      { ep: '3', date: '2026-10' },
      { ep: '2', date: '2026' },
    ])
    expect(r.items.map((x) => x.ep)).toEqual([2, 3, 4])
  })

  it('有一笔没填日期就整批拒绝，不会写一半', () => {
    const r = prepareBackfill([
      { ep: '4', date: '2026-10-05' },
      { ep: '5', date: '' },
    ])
    expect(r.items).toEqual([])
    expect(r.error).toContain('第 2 笔')
  })

  it('按日期排好后集数倒退就整批拒绝，不写假回退日志', () => {
    const r = prepareBackfill([
      { ep: '11', date: '2026-10-20' },
      { ep: '12', date: '2026-10-15' },
    ])
    expect(r.items).toEqual([])
    expect(r.error).toContain('填反了')
  })

  it('集数必须是正数', () => {
    expect(prepareBackfill([{ ep: '0', date: '2026-10-05' }]).error).toContain('第 1 笔')
    expect(prepareBackfill([{ ep: 'abc', date: '2026-10-05' }]).error).toContain('第 1 笔')
  })

  it('同一天按集数从少到多写', () => {
    const r = prepareBackfill([
      { ep: '9', date: '2026-10-05' },
      { ep: '8', date: '2026-10-05' },
    ])
    expect(r.items.map((x) => x.ep)).toEqual([8, 9])
  })
})

describe('跳过重复集数', () => {
  it('不比当前进度大的笔会被跳过，但不影响后面的笔', () => {
    const r = prepareBackfill([
      { ep: '3', date: '2026-10-05' },
      { ep: '5', date: '2026-10-12' },
      { ep: '7', date: '2026-10-20' },
    ])
    const out = applicableBackfills(r.items, 4)
    expect(out.apply.map((x) => x.ep)).toEqual([5, 7])
    expect(out.skipped).toEqual([1])
  })

  it('全部重复时返回空', () => {
    const r = prepareBackfill([{ ep: '3', date: '2026-10-05' }])
    expect(applicableBackfills(r.items, 5).apply).toEqual([])
  })
})

describe('精度解析一致性', () => {
  it('prepareBackfill 用的解析器和历史编辑是同一个', () => {
    const r = prepareBackfill([{ ep: '2', date: '2026 年 10 月' }])
    expect(r.items[0].wd).toEqual(parseWatchDate('2026-10'))
  })
})
