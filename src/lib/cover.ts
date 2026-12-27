import { hashString } from '@/lib/text'

/** 预设 8 个和谐色相，避免随机取色导致界面花掉 */
const HUES = [14, 42, 88, 158, 198, 248, 288, 332]

export function hueOf(seed: string): number {
  return HUES[hashString(seed) % HUES.length]
}

/** 取用于色块封面的首字，跳过书名号之类的符号 */
export function initialOf(title: string): string {
  const cleaned = title.replace(/^[《「『【（(\s]+/, '').trim()
  const first = cleaned.codePointAt(0)
  return first == null ? '?' : String.fromCodePoint(first)
}

/**
 * B 站原图动辄 2MB，CDN 支持 @240w_320h.jpg 这种缩略参数，能压到 20KB 左右。
 * 只对 hdslb.com 生效，其他来源原样返回。
 */
export function thumbUrl(url: string | null, w = 240, h = 320): string | null {
  if (!url) return null
  if (!/hdslb\.com/.test(url)) return url
  if (url.includes('@')) return url
  return `${url}@${w}w_${h}h.jpg`
}

/**
 * 封面地址。
 * - B 站图片在国内，直连 CDN 并要缩略图，省流量
 * - Bangumi 图片在墙外，走后端代理：第一次抓下来存本地，之后梯子关了也能看
 *
 * 判断不只看 source：早期版本添加的 Bangumi 条目 source 默认写成了 'bili'，
 * 结果是浏览器直连 lain.bgm.tv 拉不到图，封面一直是空白。
 * 域名比字段可靠，凡是 bgm.tv 的图一律走代理。
 */
export function coverSrc(
  url: string | null,
  source: 'bili' | 'bgm' | 'iqiyi' | undefined,
  w = 240,
  h = 320
): string | null {
  if (!url) return null
  if (source === 'bgm' || /(^|\/\/|\.)bgm\.tv\//i.test(url) || /^(?:https?:)?\/\/bgmimg\.anibt\.net\//i.test(url)) {
    return `/api/img?u=${encodeURIComponent(httpsCover(url))}`
  }
  return thumbUrl(url, w, h)
}

function httpsCover(url: string): string {
  return url.replace(/^(?:https?:)?\/\//i, 'https://')
}

const biliCdnCover = /^(?:https?:)?\/\/i\d+\.hdslb\.com\/bfs\/(?:bangumi|archive)\/[\w/.-]+\.(?:jpe?g|png|webp)(?:@\d+w_\d+h\.(?:jpe?g|png|webp))?$/i

export function cachedBiliCover(url: string | null): string | null {
  if (!url || !biliCdnCover.test(url)) return null
  const original = httpsCover(url).replace(/@[^/]+$/, '')
  return `/api/img?u=${encodeURIComponent(`${original}@120w_160h.jpg`)}`
}

export function coverFallbackSrc(url: string, primary: string): string | null {
  if (primary.startsWith('/api/img?')) {
    const direct = httpsCover(url)
    if (biliCdnCover.test(url)) return thumbUrl(direct, 120, 160)
    return /^https:\/\/(?:(?:lain\.)?bgm\.tv\/|bgmimg\.anibt\.net\/(?:r\/\d+\/)?pic\/cover\/)/i.test(direct) ? direct : null
  }
  if (/^(?:https?:)?\/\/(?:[^/]+\.)?hdslb\.com\//i.test(primary)) {
    const original = primary.replace(/@\d+w_\d+h\.(?:jpg|jpeg|png|webp)(?=[?#]|$)/i, '')
    if (original !== primary) return original
  }
  return null
}
