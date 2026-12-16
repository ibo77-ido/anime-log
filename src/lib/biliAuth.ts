/**
 * B 站登录凭证（最小版）。
 *
 * 只存 SESSDATA 一个字段，用途单一：让后端 `nav` 换成真实的 wbi key
 * （匿名态拿到的默认 key 签名必被拒，这是搜索 -111 的根因）。
 *
 * 三条硬约束：
 * 1. 只放本机 localStorage，**不进备份/同步快照**（快照只读 IndexedDB 的业务表）。
 * 2. 只用于 GET 只读请求，代码里没有任何写操作路径。
 * 3. 设置里随时可清除，清除时连服务端按账号缓存的 wbi key 一起丢掉。
 */

const KEY = 'anime-log-bili-sessdata'

/**
 * 把用户粘进来的各种写法收敛成裸 SESSDATA。
 *
 * 从 DevTools 复制的人多半拿到的是整行 cookie：
 *   `SESSDATA=abc%2Cdef%2C123; bili_jct=xxx; DedeUserID=yyy`
 * 甚至带引号、带 "Cookie:" 前缀。原样存下去，后端会拼成
 * `SESSDATA=SESSDATA=abc...`，签名必然失败——而界面还显示「已填写凭证」，
 * 用户根本查不出为什么搜不到。
 */
export function cleanSessdata(raw: string): string {
  let s = String(raw ?? '').trim()
  if (!s) return ''

  // 整行 cookie：只取 SESSDATA 那一段（大小写、空格都容错）
  const m = s.match(/(?:^|[;\s])SESSDATA\s*=\s*([^;\s]+)/i)
  if (m) s = m[1]
  else if (/^SESSDATA\s*=/i.test(s)) s = s.replace(/^SESSDATA\s*=\s*/i, '')

  // 去掉 DevTools 复制时带的引号、"Cookie:" 前缀
  s = s.replace(/^Cookie\s*:\s*/i, '').trim()
  s = s.replace(/^["']+|["';]+$/g, '').trim()

  // 值本身可能被 URL 编码过（%2C 就是逗号），解码后再用更稳
  try {
    if (/%[0-9A-Fa-f]{2}/.test(s)) s = decodeURIComponent(s)
  } catch {
    /* 编码坏了就用原样 */
  }
  // 解码后可能又带出分号，再切一次
  s = s.split(';')[0].trim()
  return s
}

export function getBiliSession(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

export function setBiliSession(v: string): void {
  try {
    const t = cleanSessdata(v)
    if (t) localStorage.setItem(KEY, t)
    else localStorage.removeItem(KEY)
  } catch {
    /* 隐私模式下 localStorage 可能抛错 */
  }
}

/** 清除本地凭证，并顺手让服务端忘掉这个账号的 wbi key / 搜索缓存 */
export function clearBiliSession(): void {
  const old = getBiliSession()
  setBiliSession('')
  forgetOnServer(old)
}

/** 让服务端丢掉某份凭证对应的 wbi key 与搜索缓存；不 await，失败不影响本地 */
export function forgetOnServer(sessdata: string): void {
  const s = cleanSessdata(sessdata)
  if (!s) return
  fetch('/api/bili/forget', { headers: { 'X-Bili-Session': s } }).catch(() => {})
}

/**
 * 换成另一份凭证。
 *
 * 换号时旧账号的缓存必须一起丢掉，否则服务端还留着旧身份换来的 wbi key，
 * 新账号搜出来的仍是旧号的结果。同一份凭证重复保存则什么都不用做。
 */
export function replaceBiliSession(v: string): boolean {
  const next = cleanSessdata(v)
  const old = getBiliSession()
  setBiliSession(next)
  if (old && old !== next) forgetOnServer(old)
  return !!next
}

/** 粗略判断有没有填：SESSDATA 通常 30 个字符以上 */
export function hasBiliSession(): boolean {
  return getBiliSession().length >= 20
}

/** 只给 B 站接口带这个头，其它源不需要 */
export function biliAuthHeaders(url: string): Record<string, string> {
  if (!url.includes('/api/bili/')) return {}
  const s = getBiliSession()
  return s ? { 'X-Bili-Session': s } : {}
}

export interface BiliMe {
  ok: boolean
  isLogin: boolean
  uname?: string
  face?: string
  mid?: number
  error?: string
}

/**
 * 问服务端「这份凭证到底有没有用」。
 * 只读 nav，不涉及任何写操作；失败一律当「没登录」，不抛错给界面。
 */
export async function verifyBiliSession(sessdata = getBiliSession()): Promise<BiliMe> {
  const s = cleanSessdata(sessdata)
  if (!s) return { ok: true, isLogin: false }
  try {
    const r = await fetch('/api/bili/me', { headers: { 'X-Bili-Session': s } })
    const j = await r.json()
    if (!j?.ok) return { ok: false, isLogin: false, error: j?.error || '验证失败' }
    return {
      ok: true,
      isLogin: !!j.isLogin,
      uname: j.uname || '',
      face: j.face || '',
      mid: j.mid || 0,
    }
  } catch (e: any) {
    return { ok: false, isLogin: false, error: String(e?.message || e) }
  }
}
