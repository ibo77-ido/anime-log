import { liveQuery } from 'dexie'
import { useEffect, useState, useSyncExternalStore } from 'react'

/**
 * liveQuery 的错集中记在这里。
 *
 * 不记的话，读库失败和「真的没有数据」长得一模一样：首页老老实实显示
 * 「还没有记录」，用户以为番全没了。本地优先的应用里这个歧义代价太大，
 * 所以宁可挂一条说不清原因的横幅，也不能让错误装成空。
 *
 * store 单独拆出来是为了能在 node 环境单测——React 那层只是一行胶水。
 */
let lastError: string | null = null
const watchers = new Set<() => void>()

function notify() {
  for (const w of watchers) w()
}

export const liveErrorStore = {
  get: (): string | null => lastError,
  set(msg: string) {
    // 同一条错反复报（每次查询重订阅都会报一次）不要刷屏
    if (msg === lastError) return
    lastError = msg
    notify()
  },
  clear() {
    if (lastError == null) return
    lastError = null
    notify()
  },
  subscribe(fn: () => void) {
    watchers.add(fn)
    return () => {
      watchers.delete(fn)
    }
  },
}

export function useLiveError(): string | null {
  return useSyncExternalStore(
    liveErrorStore.subscribe,
    liveErrorStore.get,
    liveErrorStore.get
  )
}

export function clearLiveError() {
  liveErrorStore.clear()
}

/** Dexie 的 liveQuery 包装：数据一变自动重渲染 */
export function useLive<T>(fn: () => T | Promise<T>, deps: unknown[] = []): T | undefined {
  const [value, setValue] = useState<T | undefined>(undefined)
  useEffect(() => {
    const sub = liveQuery(fn).subscribe({
      next: (v) => setValue(v),
      error: (e) => {
        console.error('[liveQuery]', e)
        liveErrorStore.set(e instanceof Error ? e.message : String(e))
      },
    })
    return () => sub.unsubscribe()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return value
}
