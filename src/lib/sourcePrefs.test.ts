import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_ORDER, SLOT_LABEL, getSourceOrder, moveSlot, preferByOrder, setSourceOrder, slotOf,
} from '@/lib/sourcePrefs'

const YOUKU = 'https://v.youku.com/v_show/id_XNTk0MjA.html'
const TENCENT = 'https://v.qq.com/x/cover/abcdefg12345.html'
const IQIYI = 'https://www.iqiyi.com/v_19rr7pkq3s.html'

/** Node 环境没有 localStorage，装一个只有本测试认识的桩 */
function installStore(initial?: string) {
  const map = new Map<string, string>()
  if (initial != null) map.set('anime-log:source-order', initial)
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
      removeItem: (k: string) => { map.delete(k) },
      clear: () => map.clear(),
      key: () => null,
      get length() { return map.size },
    },
  })
  return map
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'localStorage')
})

describe('来源槽位', () => {
  it('B 站和 Bangumi 直接按 source 认', () => {
    expect(slotOf({ source: 'bili' })).toBe('bili')
    expect(slotOf({ source: 'bgm' })).toBe('bgm')
  })

  it('外站三家靠 pageUrl 区分，不看 source（它们都是 iqiyi）', () => {
    expect(slotOf({ source: 'iqiyi', pageUrl: YOUKU })).toBe('youku')
    expect(slotOf({ source: 'iqiyi', pageUrl: TENCENT })).toBe('tencent')
    expect(slotOf({ source: 'iqiyi', pageUrl: IQIYI })).toBe('iqiyi')
  })

  it('没有 pageUrl 的聚合条目落到「爱奇艺 / 外站」这一格', () => {
    expect(slotOf({ source: 'iqiyi', pageUrl: null })).toBe('iqiyi')
    expect(SLOT_LABEL.iqiyi).toContain('外站')
  })
})

describe('按顺序挑默认条目', () => {
  const bili = { source: 'bili' as const }
  const bgm = { source: 'bgm' as const }
  const youku = { source: 'iqiyi' as const, pageUrl: YOUKU }

  it('默认顺序是 B 站优先', () => {
    expect(preferByOrder([bgm, youku, bili], DEFAULT_ORDER)).toBe(bili)
  })

  it('没有 B 站时，外站排在 Bangumi 前面（这是当前默认值）', () => {
    expect(preferByOrder([bgm, youku], DEFAULT_ORDER)).toBe(youku)
  })

  it('把 Bangumi 挪到第一，就选 Bangumi', () => {
    const order = ['bgm', 'bili', 'iqiyi', 'tencent', 'youku'] as const
    expect(preferByOrder([youku, bgm, bili], [...order])).toBe(bgm)
  })

  it('同槽位之间保持传入顺序，不重新排序', () => {
    const a = { source: 'bili' as const, seasonId: 1 }
    const b = { source: 'bili' as const, seasonId: 2 }
    expect(preferByOrder([a, b], DEFAULT_ORDER)).toBe(a)
  })
})

describe('顺序的持久化与调整', () => {
  it('没存过时返回默认顺序', () => {
    installStore()
    expect(getSourceOrder()).toEqual(DEFAULT_ORDER)
  })

  it('存过就按存的来', () => {
    const custom = ['bgm', 'bili', 'youku', 'tencent', 'iqiyi']
    installStore(JSON.stringify(custom))
    expect(getSourceOrder()).toEqual(custom)
  })

  it('老配置缺了新槽位时补到末尾，而不是整份丢掉', () => {
    installStore(JSON.stringify(['bgm', 'bili']))
    const got = getSourceOrder()
    expect(got.slice(0, 2)).toEqual(['bgm', 'bili'])
    expect(got).toHaveLength(DEFAULT_ORDER.length)
    expect(new Set(got)).toEqual(new Set(DEFAULT_ORDER))
  })

  it('配置里有脏数据也不会炸', () => {
    installStore('{not json')
    expect(getSourceOrder()).toEqual(DEFAULT_ORDER)
  })

  it('写进去能读回来', () => {
    installStore()
    const next = ['youku', 'tencent', 'iqiyi', 'bgm', 'bili'] as const
    setSourceOrder([...next])
    expect(getSourceOrder()).toEqual([...next])
  })

  it('上移下移只换相邻两格，越界不动', () => {
    const base = [...DEFAULT_ORDER]
    expect(moveSlot(base, 0, 1)[0]).toBe(base[1])
    expect(moveSlot(base, 1, -1)[0]).toBe(base[1])
    expect(moveSlot(base, 0, -1)).toBe(base)
    expect(moveSlot(base, base.length - 1, 1)).toBe(base)
  })
})
