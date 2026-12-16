import { describe, expect, it } from 'vitest'
import { clearHistory, readHistory, rememberQuery, type TinyStore } from '@/lib/history'

function fakeStore(): TinyStore & { dump: () => string | null } {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    dump: () => map.get('anime-log-search-history') ?? null,
  }
}

describe('搜索历史', () => {
  it('记过的词最近的在最前', () => {
    const s = fakeStore()
    rememberQuery('芙莉莲', s)
    rememberQuery('迷宫饭', s)
    expect(readHistory(s)).toEqual(['迷宫饭', '芙莉莲'])
  })

  it('重复搜同一个词只留一条，并提到最前', () => {
    const s = fakeStore()
    rememberQuery('芙莉莲', s)
    rememberQuery('迷宫饭', s)
    rememberQuery('芙莉莲', s)
    expect(readHistory(s)).toEqual(['芙莉莲', '迷宫饭'])
  })

  it('最多留 8 个，旧的被挤掉', () => {
    const s = fakeStore()
    for (let i = 1; i <= 10; i += 1) rememberQuery(`番${i}`, s)
    const h = readHistory(s)
    expect(h).toHaveLength(8)
    expect(h[0]).toBe('番10')
    expect(h).not.toContain('番1')
  })

  it('空词不记', () => {
    const s = fakeStore()
    expect(rememberQuery('   ', s)).toEqual([])
  })

  it('清空后是空数组', () => {
    const s = fakeStore()
    rememberQuery('芙莉莲', s)
    expect(clearHistory(s)).toEqual([])
    expect(readHistory(s)).toEqual([])
  })

  it('存的内容坏了也不炸', () => {
    const s = fakeStore()
    s.setItem('anime-log-search-history', '{不是数组}')
    expect(readHistory(s)).toEqual([])
  })

  it('没有 storage 时安全降级：读是空，记的词只在本次会话里有效', () => {
    expect(readHistory(null)).toEqual([])
    expect(rememberQuery('芙莉莲', null)).toEqual(['芙莉莲'])
  })
})
