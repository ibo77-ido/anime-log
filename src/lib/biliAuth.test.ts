import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
})

const { cleanSessdata, getBiliSession, setBiliSession, hasBiliSession, biliAuthHeaders, replaceBiliSession } =
  await import('@/lib/biliAuth')

beforeEach(() => store.clear())

describe('凭证清洗', () => {
  it('裸 SESSDATA 原样保留', () => {
    expect(cleanSessdata('abc123def456ghi789')).toBe('abc123def456ghi789')
  })

  it('整行 Cookie 只取 SESSDATA 那一段', () => {
    const raw = 'SESSDATA=abc%2Cdef%2C123; bili_jct=zzz; DedeUserID=42'
    expect(cleanSessdata(raw)).toBe('abc,def,123')
  })

  it('分号开头、大小写混写也认', () => {
    expect(cleanSessdata('bili_jct=z; sessdata = abc123')).toBe('abc123')
  })

  it('去掉 DevTools 带出来的引号', () => {
    expect(cleanSessdata('"abc123def"')).toBe('abc123def')
  })

  it('去掉 Cookie: 前缀', () => {
    expect(cleanSessdata('Cookie: SESSDATA=abc123def')).toBe('abc123def')
  })

  it('URL 编码的值会解码（%2C 是逗号）', () => {
    expect(cleanSessdata('a%2Cb%2Cc')).toBe('a,b,c')
  })

  it('空串和空白返回空', () => {
    expect(cleanSessdata('')).toBe('')
    expect(cleanSessdata('   ')).toBe('')
    expect(cleanSessdata(undefined as unknown as string)).toBe('')
  })

  it('编码坏的不会抛错，退回原样', () => {
    expect(cleanSessdata('abc%ZZ')).toBe('abc%ZZ')
  })
})

describe('凭证存取', () => {
  it('保存时自动清洗，不会把 SESSDATA= 前缀存进去', () => {
    setBiliSession('SESSDATA=abc123def456ghi789; bili_jct=x')
    expect(getBiliSession()).toBe('abc123def456ghi789')
  })

  it('存空串等于清除', () => {
    setBiliSession('abc123def456ghi789')
    setBiliSession('')
    expect(getBiliSession()).toBe('')
  })

  it('太短的不认为是有效凭证', () => {
    setBiliSession('short')
    expect(hasBiliSession()).toBe(false)
    setBiliSession('a'.repeat(30))
    expect(hasBiliSession()).toBe(true)
  })
})

describe('换号', () => {
  it('换成另一份凭证后存的是新的', () => {
    setBiliSession('first-account-sessdata-xxxxxxxx')
    replaceBiliSession('second-account-sessdata-yyyyyyyy')
    expect(getBiliSession()).toBe('second-account-sessdata-yyyyyyyy')
  })

  it('换号时会清洗整段 cookie', () => {
    replaceBiliSession('SESSDATA=abc%2Cdef%2C123; bili_jct=x')
    expect(getBiliSession()).toBe('abc,def,123')
  })

  it('换成空串等于清空，返回 false', () => {
    setBiliSession('a'.repeat(30))
    expect(replaceBiliSession('')).toBe(false)
    expect(getBiliSession()).toBe('')
  })
})

describe('请求头只给 B 站接口带', () => {
  it('B 站搜索带 SESSDATA', () => {
    setBiliSession('a'.repeat(30))
    expect(biliAuthHeaders('/api/bili/search?kw=x')).toEqual({
      'X-Bili-Session': 'a'.repeat(30),
    })
  })

  it('Bangumi / 爱奇艺不带', () => {
    setBiliSession('a'.repeat(30))
    expect(biliAuthHeaders('/api/bgm/search?kw=x')).toEqual({})
    expect(biliAuthHeaders('/api/iqiyi/search?kw=x')).toEqual({})
  })

  it('没登录就不带', () => {
    expect(biliAuthHeaders('/api/bili/search?kw=x')).toEqual({})
  })
})
