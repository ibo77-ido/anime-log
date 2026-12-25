import { expect, it } from 'vitest'
import { summarizeEpisodes } from '@/lib/episodeSummary'

it('首尾按集号排列，重复空标题不会覆盖已知标题', () => {
  expect(summarizeEpisodes([
    { no: 4, title: '结尾' }, { no: 2, title: '  ' }, { no: 0, title: '无效' },
    { no: 4, title: '' }, { no: 3, title: '这一集有标题' },
  ])).toEqual({ count: 3, named: 2, first: { no: 2, title: '  ' }, last: { no: 4, title: '结尾' } })
  expect(summarizeEpisodes(null)).toMatchObject({ count: 0, named: 0 })
})
