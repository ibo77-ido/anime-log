/**
 * 搜索历史。只存词，不存结果——词是几十字节，结果是几百 KB。
 * storage 做成参数，测的时候塞个假的就行。
 */

import { queryIssue } from './mediaQuery'

const KEY = 'anime-log-search-history'
const MAX = 8

export interface TinyStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function store(): TinyStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readHistory(s: TinyStore | null = store()): string[] {
  if (!s) return []
  try {
    const raw = s.getItem(KEY)
    const arr = raw ? JSON.parse(raw) : []
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && !queryIssue(x)) : []
  } catch {
    return []
  }
}

/** 记一个词：去重、最近的排前面、最多 8 个 */
export function rememberQuery(q: string, s: TinyStore | null = store()): string[] {
  const word = q.trim()
  if (queryIssue(word)) return readHistory(s)

  const next = [word, ...readHistory(s).filter((x) => x !== word)].slice(0, MAX)
  try {
    s?.setItem(KEY, JSON.stringify(next))
  } catch {
    /* 写不了就算了，功能降级但不报错 */
  }
  return next
}

export function clearHistory(s: TinyStore | null = store()): string[] {
  try {
    s?.setItem(KEY, '[]')
  } catch {
    /* ignore */
  }
  return []
}
