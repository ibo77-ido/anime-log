import { describe, expect, it } from 'vitest'
import { coverFallbackSrc, coverSrc, initialOf } from '@/lib/cover'

it('封面首字保留非基本平面的汉字，跳过书名号', () => {
  expect(initialOf('《𠮷日》')).toBe('𠮷')
  expect(initialOf('  【')).toBe('?')
})

describe('封面地址', () => {
  it('B 站图直连 CDN，并要缩略图', () => {
    expect(coverSrc('https://i0.hdslb.com/bfs/x.jpg', 'bili')).toBe(
      'https://i0.hdslb.com/bfs/x.jpg@240w_320h.jpg'
    )
  })

  it('Bangumi 图走后端代理', () => {
    const url = 'http://lain.bgm.tv/pic/cover/l/a.jpg'
    const https = 'https://lain.bgm.tv/pic/cover/l/a.jpg'
    const primary = `/api/img?u=${encodeURIComponent(https)}`
    expect(coverSrc(url, 'bgm')).toBe(primary)
    expect(coverSrc('//lain.bgm.tv/pic/cover/l/a.jpg', 'bgm')).toBe(primary)
    expect(coverFallbackSrc(url, primary)).toBe(https)
  })

  it('source 存成 bili 的老数据也要走代理——按域名判断，不只看字段', () => {
    expect(coverSrc('http://lain.bgm.tv/pic/cover/l/a.jpg', 'bili')).toContain('/api/img?u=')
    expect(coverSrc('https://bgm.tv/x.jpg', undefined)).toContain('/api/img?u=')
  })

  it('外站图原样返回', () => {
    expect(coverSrc('https://pic1.iqiyipic.com/a.jpg', 'iqiyi')).toBe(
      'https://pic1.iqiyipic.com/a.jpg'
    )
  })

  it('AniBT 的 Bangumi 封面使用 HTTPS 代理，并可回退到直连', () => {
    const url = 'http://bgmimg.anibt.net/pic/cover/l/a.jpg'
    const https = 'https://bgmimg.anibt.net/pic/cover/l/a.jpg'
    const proxy = `/api/img?u=${encodeURIComponent(https)}`
    expect(coverSrc(url, 'bgm')).toBe(proxy)
    expect(coverSrc(url, undefined)).toBe(proxy)
    expect(coverFallbackSrc(url, proxy)).toBe(https)
    expect(coverFallbackSrc('https://bgmimg.anibt.net/other', proxy)).toBeNull()
  })

  it('已带缩略参数的 B 站搜索结果也能回退到原图', () => {
    const original = 'https://i0.hdslb.com/bfs/x.png'
    const url = original + '@240w_320h.jpg'
    expect(coverFallbackSrc(url, url)).toBe(original)
    expect(coverFallbackSrc(original, original)).toBeNull()
  })

  it('没有地址就返回 null，让调用方退回首字色块', () => {
    expect(coverSrc(null, 'bili')).toBeNull()
  })
})
