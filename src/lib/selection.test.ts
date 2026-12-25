import { describe, expect, it } from 'vitest'
import { addSelectionRange } from './selection'

describe('列表范围选择', () => {
  const ids = ['s1', 's2', 's3', 's4', 's5']

  it('按当前列表正选和倒选都包含两个端点，保留其他勾选', () => {
    expect(addSelectionRange(new Set(['s5']), ids, 's2', 's4')).toEqual(new Set(['s2', 's3', 's4', 's5']))
    expect(addSelectionRange(new Set(), ids, 's4', 's2')).toEqual(new Set(['s2', 's3', 's4']))
  })

  it('首个 Shift 点击或锚点已不在本页时只选当前行', () => {
    expect(addSelectionRange(new Set(), ids, null, 's2')).toEqual(new Set(['s2']))
    expect(addSelectionRange(new Set(), ids, 's-old-page', 's4')).toEqual(new Set(['s4']))
  })

  it('不会选中列表外的终点，也不会重复提交相同的勾选', () => {
    const picked = new Set(['s2', 's3'])
    expect(addSelectionRange(picked, ids, 's2', 's-old-page')).toBe(picked)
    expect(addSelectionRange(picked, ids, 's3', 's2')).toBe(picked)
  })
})
