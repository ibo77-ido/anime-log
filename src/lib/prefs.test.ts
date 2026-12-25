import { beforeEach, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
})

const { readPref, writePref } = await import('@/lib/prefs')

beforeEach(() => store.clear())

it('保留每个分类最后选的排序，最近不会被当成旧默认删除', () => {
  const allowed = ['recent', 'title', 'progress']
  writePref('anime-log-sort:library', 'recent')
  writePref('anime-log-sort:watching', 'progress')
  expect(readPref('anime-log-sort:watching', 'title', allowed)).toBe('progress')
  expect(readPref('anime-log-sort:library', 'title', allowed)).toBe('recent')
  expect(readPref('anime-log-sort:wish', 'title', allowed)).toBe('title')
})
