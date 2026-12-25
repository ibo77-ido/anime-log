import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveErrorStore } from './useLive'

afterEach(() => {
  liveErrorStore.clear()
})

describe('liveErrorStore（读库失败的集中记录）', () => {
  it('set 记下消息并通知订阅者', () => {
    const fn = vi.fn()
    liveErrorStore.subscribe(fn)
    liveErrorStore.set('配额满了')
    expect(liveErrorStore.get()).toBe('配额满了')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('同一条错不重复通知（liveQuery 每次重订阅都会报一遍）', () => {
    const fn = vi.fn()
    liveErrorStore.subscribe(fn)
    liveErrorStore.set('配额满了')
    liveErrorStore.set('配额满了')
    liveErrorStore.set('配额满了')
    expect(fn).toHaveBeenCalledTimes(1)
    expect(liveErrorStore.get()).toBe('配额满了')
  })

  it('换一条错要再通知一次', () => {
    const fn = vi.fn()
    liveErrorStore.subscribe(fn)
    liveErrorStore.set('配额满了')
    liveErrorStore.set('版本升级被别的页挡住了')
    expect(fn).toHaveBeenCalledTimes(2)
    expect(liveErrorStore.get()).toBe('版本升级被别的页挡住了')
  })

  it('clear 清空并通知；本来就空的时候不通知', () => {
    const fn = vi.fn()
    liveErrorStore.clear() // 起点是空的
    liveErrorStore.subscribe(fn)
    liveErrorStore.clear()
    expect(fn).not.toHaveBeenCalled()

    liveErrorStore.set('坏了') // set 通知一次
    liveErrorStore.clear() // clear 再通知一次
    expect(liveErrorStore.get()).toBeNull()
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('退订之后就不再收到通知', () => {
    const fn = vi.fn()
    const off = liveErrorStore.subscribe(fn)
    off()
    liveErrorStore.set('坏了')
    expect(fn).not.toHaveBeenCalled()
    expect(liveErrorStore.get()).toBe('坏了')
  })
})
