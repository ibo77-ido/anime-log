/** 同步推荐只读取独立的本机命名空间。绝不把私有字段挂到 Work / Season / 番库快照上。 */
export const MEMORY_KEY = 'anime-log-assistant-memory'
export const maxMemoryLength = 120
export type FeedbackKind = '不感兴趣' | '看过了'
export interface MemoryEntry {
  id: string
  text: string
  source: '手动保存' | '对话确认' | '推测确认' | '推荐反馈' | '本次要求' | '记录推测'
  createdAt: number
  usedAt: number | null
  until: number | null
  paused: boolean
  feedback?: { kind: FeedbackKind; seasonId: string }
}
export interface InboxItem {
  id: string
  title: string
  source: '手动暂存' | '对话确认'
  clue: string
  createdAt: number
}
export interface PrivateMemory {
  version: 2
  paused: boolean
  entries: MemoryEntry[]
  inbox: InboxItem[]
}

export function emptyMemory(): PrivateMemory {
  return { version: 2, paused: false, entries: [], inbox: [] }
}

// 不接收凭证、附件正文、网址或伪装成推荐反馈协议的自由文本。错误里也不回显输入。
const privateData = /密钥|密码|口令|令牌|验证码|配对码|登录信息|私钥|api[\s_-]*key|bearer\s|password|cookie|sessdata|(?:access|refresh|pair)[_ -]?token|\btoken\b|sk-[\w-]{6,}|[\w-]{32,}\.[\w-]+\.|(?:https?|file|data|blob):|[\x00-\x1f\x7f\u2028\u2029]/i
export function memoryTextError(value: string): string | null {
  if (!value.trim() || value.length > maxMemoryLength) return `请输入 1–${maxMemoryLength} 个字。`
  if (privateData.test(value.normalize('NFKC')) || /(?:不感兴趣|看过了|season)\s*[:：]/i.test(value)) {
    return '只填简短的偏好或作品线索，不要包含凭证、链接、附件原文或反馈指令。'
  }
  return null
}

export const isFeedbackKind = (v: unknown): v is FeedbackKind => v === '不感兴趣' || v === '看过了'
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[\p{L}\p{N}_.:-]{1,160}$/u.test(id) && !privateData.test(id)
const validDate = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 8.64e15
const validText = (v: unknown): v is string => typeof v === 'string' && !memoryTextError(v)
const damaged = '本机记忆格式异常，未覆盖原数据。请重试，或确认后重置本机记忆和待定箱。'
const unavailable = '无法访问本机存储。请允许站点存储后重试；仍可使用仅本次的要求。'
export const changedMemory = '内容已变化，请重新核对后再操作。'

/** v1 只接收带确认标志的条目，不猜测无来源的旧文本，更不从对话或备份提取偏好。 */
function decode(value: ReturnType<typeof JSON.parse>): PrivateMemory {
  const legacy = value?.version === 1
  if ((!legacy && value?.version !== 2) || !Array.isArray(value.entries) ||
      !Array.isArray(value.inbox ?? []) || (value.paused != null && typeof value.paused !== 'boolean')) throw new Error()
  const result = emptyMemory()
  result.paused = value.paused === true
  const ids = new Set<string>()
  function checkId(id: unknown) {
    if (!validId(id) || ids.has(id)) throw new Error()
    ids.add(id)
  }
  for (const item of value.entries) {
    if (legacy && item?.confirmed !== true) continue
    const { id, text, createdAt, usedAt = null, until = null, paused = false, feedback } = item
    const source = item.source ?? (legacy ? '手动保存' : null)
    checkId(id)
    if (!validText(text) || !validDate(createdAt) || (usedAt !== null && !validDate(usedAt)) ||
        (until !== null && !validDate(until)) || typeof paused !== 'boolean' ||
        !['手动保存', '对话确认', '推测确认', '推荐反馈'].includes(source) ||
        (source === '推荐反馈' ? !isFeedbackKind(feedback?.kind) || !validId(feedback?.seasonId) : feedback != null)) throw new Error()
    const entry: MemoryEntry = { id, text, source, createdAt, usedAt, until, paused }
    if (feedback) entry.feedback = { kind: feedback.kind, seasonId: feedback.seasonId }
    result.entries.push(entry)
  }
  for (const item of value.inbox ?? []) {
    const { id, title, source = '手动暂存', clue = '', createdAt } = item
    checkId(id)
    if (!validText(title) || !validDate(createdAt) || (clue !== '' && !validText(clue)) ||
        !['手动暂存', '对话确认'].includes(source)) throw new Error()
    result.inbox.push({ id, title, source, clue, createdAt })
  }
  return result
}

export function readPrivate() {
  let raw: string | null = null
  let data = emptyMemory(), error: string | null = null, upgrade = false
  try {
    raw = localStorage.getItem(MEMORY_KEY)
    if (raw !== null) {
      const parsed = JSON.parse(raw)
      const version = parsed?.version
      if (typeof version === 'number' && version > 2) error = '记忆由新版番账保存，已停止读写。请关闭旧页面并升级后重试。'
      else {
        data = decode(parsed)
        upgrade = version === 1
      }
    }
  } catch { error = raw === null ? unavailable : damaged }
  return { raw, data, error, upgrade, damaged: error === damaged }
}

/** 只提交基于最新值的整份变更。写入失败不更新内存镜像，不用默认值覆盖旧格式。 */
export function writePrivate(before: ReturnType<typeof readPrivate>, next: PrivateMemory | null): string | null {
  if (before.error && !(before.damaged && next === null)) return before.error
  try {
    if (localStorage.getItem(MEMORY_KEY) !== before.raw) return changedMemory
    if (next === null || (!next.entries.length && !next.inbox.length && !next.paused)) localStorage.removeItem(MEMORY_KEY)
    else localStorage.setItem(MEMORY_KEY, JSON.stringify(next))
    return null
  } catch (e) {
    return (e as Error)?.name === 'QuotaExceededError'
      ? '本机存储空间不足，未保存本次更改。请释放空间后重试。' : unavailable
  }
}
