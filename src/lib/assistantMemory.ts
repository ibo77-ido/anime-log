import type { SeasonRow } from '@/types'
import { deadline, resolvePreferences } from './assistantMemoryRules'
import {
  MEMORY_KEY, changedMemory, isFeedbackKind, memoryTextError, readPrivate, validId, writePrivate,
  type FeedbackKind, type InboxItem, type MemoryEntry, type PrivateMemory,
} from './assistantMemoryStore'

export interface MemoryPreview {
  id: string
  kind: 'preference' | 'inbox'
  text: string
  clue: string
  expiresAt: number
}

// 仅本次的条件、推测授权和待核对文本不落盘，也不从历史对话重建。
let temporary: MemoryEntry[] = []
let previews: MemoryPreview[] = []
let skipSaved = false
let storageWarning: string | null = null
let revision = 0
const listeners = new Set<() => void>()
function notify() {
  revision++
  for (const listener of listeners) listener()
}
export const memoryRevision = () => revision
export function subscribeMemory(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function onStorage(e: StorageEvent) {
  if (e.key !== null && e.key !== MEMORY_KEY) return
  // 撤掉另一页已删内容的副本，但不改变这个标签页自己的临时条件。
  if (!e.newValue) previews = []
  notify()
}
if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)

export function getMemory() {
  const { data, error, damaged, upgrade } = readPrivate()
  const now = Date.now()
  return { ...data, error: error ?? storageWarning, damaged, upgrade, skipSaved,
    temporary: temporary.filter(e => e.until === null || e.until > now),
    previews: previews.filter(p => p.expiresAt > now) }
}

function change(mutator: (data: PrivateMemory) => string | void) {
  const before = readPrivate()
  const invalid = before.error || mutator(before.data)
  if (invalid) return invalid
  storageWarning = writePrivate(before, before.data)
  notify()
  return storageWarning
}

/** 旧版迁移和配额失败都可显式重试；未知新版或坏数据不会被自动重写。 */
export function retryMemory() {
  storageWarning = null
  const before = readPrivate()
  if (before.upgrade) storageWarning = writePrivate(before, before.data)
  notify()
  return before.error ?? storageWarning
}

export function resetDamagedMemory() {
  const before = readPrivate()
  if (!before.damaged) return changedMemory
  const error = writePrivate(before, null)
  if (!error) { storageWarning = null; clearSessionMemory() }
  return error
}

/** 由本机推荐/规划在实际使用时调用。只输出条件，不携带证据、作品资料或待定项。 */
export function getPreferences(): string[] {
  const now = Date.now()
  const before = readPrivate()
  const { data } = before
  const paused = skipSaved || data.paused || !!before.error
  const { values, used } = resolvePreferences(paused ? temporary.filter(e => e.source === '本次要求') : temporary,
    paused ? [] : data.entries, now)
  // 以分钟为显示精度，避免同一轮多次筛选重写存储。使用时间写失败也不影响普通查询。
  const touch = (e: MemoryEntry) => used.has(e.id) && (e.usedAt === null || Math.floor(e.usedAt / 60000) !== Math.floor(now / 60000))
  temporary = temporary.map(e => touch(e) ? { ...e, usedAt: now } : e)
  if (data.entries.some(touch)) {
    for (const e of data.entries) if (touch(e)) e.usedAt = now
    const error = writePrivate(before, data)
    if (error) storageWarning = error
  }
  return values
}

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}
function entry(text: string, source: MemoryEntry['source'], until: number | null): MemoryEntry {
  return { id: newId(), text, source, until, createdAt: Date.now(), usedAt: null, paused: false }
}

export function rememberFeedback(row: SeasonRow, kind: FeedbackKind): void {
  const { season, work } = row
  if (!isFeedbackKind(kind) || !validId(season.id) || work.deletedAt != null) {
    throw new Error('季度已失效，未保存反馈。请重新选择。')
  }
  const label = [work.title, season.label].filter(Boolean).join(' · ')
  const text = memoryTextError(label) ? '该季度' : label
  const error = change(data => {
    // 只按真实季 ID 去重，不写观看状态、进度或日志，也不复制剧集资料。
    const previous = data.entries.find(e => e.feedback?.seasonId === season.id)
    if (previous?.feedback?.kind === kind && !previous.paused && previous.until === null) return
    data.entries = data.entries.filter(e => e.feedback?.seasonId !== season.id)
    data.entries.unshift({ ...entry(text, '推荐反馈', null), feedback: { kind, seasonId: season.id } })
  })
  if (error) throw new Error(error)
}

export function clearSessionMemory(): void {
  temporary = []
  previews = []
  skipSaved = false
  notify()
}
export function setSkipSaved(value: boolean) {
  skipSaved = value
  notify()
}
export function pausePersonalization(value: boolean) {
  return change(data => { data.paused = value })
}
export function clearMemory() {
  const error = change(data => { data.entries = [] })
  if (error) return error
  temporary = []
  previews = previews.filter(p => p.kind === 'inbox')
  skipSaved = false
  notify()
  return null
}

const normalized = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s/g, '')
const expired = '预览或期限已过，请重新核对。'
export function dismissPreview(id: string) {
  previews = previews.filter(p => p.id !== id)
  notify()
}
function previewValid(p: MemoryPreview, kind: MemoryPreview['kind']) {
  return p.kind === kind && p.expiresAt > Date.now() && previews.some(item => item.id === p.id)
}

export function savePreference(value: string, until: number | null, from?: MemoryPreview | 'habit') {
  const text = value.trim()
  if (from && from !== 'habit' && !previewValid(from, 'preference')) return expired
  if (until !== null && (!Number.isSafeInteger(until) || until <= Date.now())) return expired
  const invalid = memoryTextError(text)
  if (invalid) return invalid
  const error = change(data => {
    if (data.entries.some(e => !e.feedback && normalized(e.text) === normalized(text))) return '已有相同偏好，可直接编辑或恢复。'
    data.entries.unshift(entry(text, from === 'habit' ? '推测确认' : from ? '对话确认' : '手动保存', until))
  })
  if (!error) {
    if (from === 'habit') temporary = temporary.filter(e => e.source !== '记录推测')
    if (from && from !== 'habit') dismissPreview(from.id)
    else notify()
  }
  return error
}

export function setTemporary(value: string, until: number | null, inferred = false) {
  const text = value.trim()
  const invalid = memoryTextError(text)
  if (invalid) return invalid
  if (until !== null && (!Number.isSafeInteger(until) || until <= Date.now())) return expired
  const source = inferred ? '记录推测' : '本次要求'
  temporary = temporary.filter(e => e.source !== source || (!inferred && normalized(e.text) !== normalized(text)))
  temporary.unshift(entry(text, source, until))
  notify()
  return null
}

type Edit = { paused: boolean } | { text: string; until: number | null; kind?: FeedbackKind } | 'delete'
export function editMemory(original: MemoryEntry, edit: Edit) {
  const session = original.source === '记录推测' || original.source === '本次要求'
  function update(list: MemoryEntry[]) {
    const index = list.findIndex(e => e.id === original.id)
    const current = list[index]
    if (!current || current.text !== original.text || current.paused !== original.paused ||
        current.until !== original.until || current.feedback?.kind !== original.feedback?.kind) return changedMemory
    if (edit === 'delete') list.splice(index, 1)
    else if ('paused' in edit) list[index] = { ...current, paused: edit.paused }
    else {
      const text = edit.text.trim()
      const invalid = memoryTextError(text)
      if (invalid) return invalid
      if (edit.until !== null && (!Number.isSafeInteger(edit.until) || edit.until <= Date.now())) return expired
      const next = { ...current, until: edit.until, usedAt: null }
      if (current.feedback) {
        if (!isFeedbackKind(edit.kind)) return '请选择反馈类型。'
        next.feedback = { ...current.feedback, kind: edit.kind }
      } else {
        if (list.some(e => e.id !== current.id && !e.feedback && normalized(e.text) === normalized(text))) return '已存在相同条件。'
        next.text = text
        if (session) next.source = '本次要求'
      }
      list.splice(index, 1)
      list.unshift(next)
    }
  }
  const error = session ? update(temporary) ?? null : change(data => update(data.entries))
  if (!error && edit === 'delete' && !original.feedback) {
    const value = normalized(original.text)
    previews = previews.filter(p => p.kind !== 'preference' || normalized(p.text) !== value)
    if (!session) temporary = temporary.filter(e => e.source !== '记录推测' || normalized(e.text) !== value)
  }
  if (session || edit === 'delete') notify()
  return error
}

export function saveInbox(value: string, note: string, from?: MemoryPreview | InboxItem) {
  const title = value.trim(), clue = note.trim()
  const invalid = memoryTextError(title) || (clue ? memoryTextError(clue) : null)
  if (invalid) return invalid
  const preview = from && 'kind' in from ? from : undefined
  if (preview && !previewValid(preview, 'inbox')) return expired
  const error = change(data => {
    const original = from && 'title' in from ? from : null
    if (original && !data.inbox.some(i => i.id === original.id && i.title === original.title && i.clue === original.clue)) return changedMemory
    if (data.inbox.some(i => i.id !== original?.id && normalized(i.title) === normalized(title) && normalized(i.clue) === normalized(clue))) {
      return '待定箱已有相同作品和线索。'
    }
    if (original) data.inbox = data.inbox.map(i => i.id === original.id ? { ...i, title, clue } : i)
    else data.inbox.unshift({ id: newId(), title, clue, source: preview ? '对话确认' : '手动暂存', createdAt: Date.now() })
  })
  if (!error && preview) dismissPreview(preview.id)
  return error
}

export function removeInbox(item?: InboxItem) {
  const error = change(data => {
    if (item && !data.inbox.some(i => i.id === item.id && i.title === item.title && i.clue === item.clue)) return changedMemory
    data.inbox = item ? data.inbox.filter(i => i.id !== item.id) : []
  })
  if (!error) {
    previews = previews.filter(p => p.kind !== 'inbox' || (item && normalized(p.text) !== normalized(item.title)))
    notify()
  }
  return error
}

function preview(kind: MemoryPreview['kind'], value: string, clue = '') {
  const text = value.trim()
  const invalid = memoryTextError(text)
  if (invalid) return invalid
  const now = Date.now()
  previews = previews.filter(p => p.expiresAt > now && (kind !== p.kind || p.text !== text))
  previews.unshift({ id: newId(), kind, text, clue, expiresAt: now + 15 * 60_000 })
  notify()
  return kind === 'inbox'
    ? '已生成待定项预览。请在「总览 → 更多 → 待定箱」核对并暂存，尚未收录或订阅。'
    : '已生成偏好预览。请在「记忆」核对后保存，确认前不会用于推荐。'
}

/** 只接收本轮本人输入，不从引用、模型答复、附件或任务对象提取记忆。 */
export function handleMemoryRequest(text: string): string | null {
  const q = text.trim().replace(/[。！!]+$/, '').replace(/^(?:请)?(?:帮我|给我|麻烦你)?\s*/, '')
  // 先截住夹带凭证、多行原文等的显式请求，不能让它们因正则未匹配而落入模型分支。
  if (/^(?:以后|长期)?(?:记住|记下我的偏好|保存偏好|临时偏好|临时要求)|待定箱/.test(q)) {
    const invalid = memoryTextError(q)
    if (invalid) return invalid
  }
  if (!q || /[?？]|(?:吗|么|呢|没有|了没|行不行|好不好)$|^(?:如果|假如|假设|比如|别|不要|不用|先别|能否|可以|能不能|想问)|(?:朋友|别人|他|她|截图|文件|网页|附件)(?:里|上)?(?:说|写|提到)|[“”「」『』]/.test(q)) return null
  if (/^(?:这次|本次|这轮|这次对话|本次对话)(?:先)?(?:别|不要|不|忽略)(?:再)?(?:用|参考|使用|考虑|按)?(?:我的?)?(?:已保存的|长期)?偏好$/.test(q)) {
    setSkipSaved(true)
    return '本次对话不再参考已保存的偏好、反馈和推测，仍按你当前的要求选番。'
  }
  if (/^(?:这次|本次|这次对话|本次对话)?(?:恢复|重新|继续)(?:使用|参考|用)?(?:我的|已保存的)?偏好$/.test(q)) {
    setSkipSaved(false)
    return '已取消本次忽略，是否参考偏好仍按「记忆」中的设置。'
  }
  if (/^(?:清除|清空|取消)(?:本次|这次|临时|会话)(?:对话)?(?:偏好|条件|要求|记忆)$/.test(q)) {
    clearSessionMemory()
    return '已清除本次条件和未保存的预览，没有改动已保存的内容。'
  }
  if (/^(?:清空|清除|忘掉|删除|暂停|关闭|管理|查看)(?:全部|所有|我的|长期|个性化)?(?:记忆|偏好|反馈)$/.test(q)) {
    return '请在「记忆」里核对并操作。还没有更改任何内容。'
  }
  if (/^(?:先记着|先暂存)(?:[，, ]*等完结再考虑)?$/.test(q)) return '请告诉我作品名，例如“把《灵笼》放进待定箱”。'
  const title = q.match(/^(?:先)?(?:加入|放入|放进|添加到|暂存到|存到)待定箱[：:，, ]*(.+)$/)?.[1]
    ?? q.match(/^(?:把|将)?(.+?)(?:先)?(?:加入|放入|放进|放到|放|添加到|暂存到|存到)待定箱$/)?.[1]
    ?? q.match(/^(?:把)?《([^《》]+)》[，, ]*先记着(?:[，, ]*等完结再考虑)?$/)?.[1]
    ?? q.match(/^先记着[：: ]*《([^《》]+)》(?:[，, ]*等完结再考虑)?$/)?.[1]
  if (title) {
    if (/不要|不用|不想|别|不必|假如|如果|说|转述|[，,；;]/.test(title)) return null
    return preview('inbox', title.trim().replace(/^《(.+)》$/, '$1'), q.includes('等完结再考虑') ? '等完结再考虑' : '')
  }
  const remember = q.match(/^(?:以后|长期)?(?:记住|记下我的偏好|保存偏好)(?:我的偏好)?[：:，, ]*(.*)$/)
  if (remember) {
    const content = remember[1]
    if (!content) return '请写出要核对的偏好，例如“记住：优先国漫”。'
    if (/^(?:了|没|过|这些|这个|那|以下|我说过|附件|截图|图片)|第[一二三四五六七八九十\d]+个|选中的|这几(?:部|季)|刚才|(?:不要|别|不用)记|(?:加|减|记)一集|修改进度|标为看完/.test(content)) return null
    return preview('preference', content)
  }
  // 仅接管清楚的条件语句；带推荐、查询或写任务的请求仍交还对话处理。
  if (!/^(?:仅这次|这次|本次|临时(?:偏好|要求)|今晚|今天|今日|今夜|这周|本周|这个星期|本月|这个月)/.test(q) ||
      /推荐一|推荐几|帮我|给我|看看|什么|哪些|抽一|安排|查一下|提醒|记录|加一集|看了|订阅|收录|如果/.test(q)) return null
  const clauses = q.split(/[，,；;]/).map(part => part.trim())
  const conditions: { value: string; until: number | null }[] = []
  let until: number | null = null
  for (const part of clauses) {
    const piece = part.match(/^(仅这次|这次|本次|临时偏好|临时要求|今晚|今天|今日|今夜|这周|本周|这个星期|本月|这个月)?[：: ]*(?:我)?(.+)$/)
    if (!piece || (!/^临时(?:要求|偏好)[：:]/.test(part) &&
        !/^(?:只想看|想看|想要|偏好|优先|不想看|不要|别推|不推|不看|只看|只要|喜欢|有?\s*\d+\s*(?:分钟|小时))/.test(piece[2]))) return null
    if (piece[1]) until = deadline(piece[1])
    const value = piece[2].replace(/^(?:想看|想要)(?:点)?/, '')
    const invalid = memoryTextError(value)
    if (invalid) return invalid
    conditions.push({ value, until })
  }
  for (const condition of conditions) setTemporary(condition.value, condition.until)
  return '已设为本次要求。到指定期限或本次对话结束时失效，不会保存为长期偏好。'
}
