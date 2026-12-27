import { checkedPosition } from './media-shelf.mjs'

// 只有本人的决定和记录可跨设备。缓存、查询正文、书签和 AI 上下文不属于此格式。
export const journalKeys = ['relations', 'recordEvents', 'recordStates', 'personalPlans']
const kinds = ['sequel', 'adaptation', 'part', 'edition', 'side', 'prequel', 'recap', 'remake', 'personal']
const positionKinds = { '集': 'series', '期': 'variety', '部': 'movie', '章': 'novel', '话': 'manga' }
const stamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000
const local = key => typeof key === 'string' && /^(?:season|record|work):[\w.:-]{1,150}$/.test(key)
const safe = (value, length) => typeof value === 'string' && value.length <= length && !/[\x00-\x1f\x7f]|:\/\/|www\./i.test(value)
const record = id => typeof id === 'string' && /^media_[a-zA-Z0-9_-]{6,100}$/.test(id)
const identifier = id => typeof id === 'string' && /^[\w.:-]{1,220}$/.test(id)
const fields = (row, names) => Object.keys(row).every(key => ['id','updatedAt', ...names].includes(key))
const validDate = day => typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
function position(p) {
  if (!p || !Object.hasOwn(positionKinds, p.unit)) return false
  const cleaned = checkedPosition(positionKinds[p.unit], p)
  return Object.keys(cleaned).length === Object.keys(p).length && Object.keys(cleaned).every(k => cleaned[k] === p[k])
}
const valid = {
  relations: r => fields(r, ['from','to','kind','status','source','evidence','scope','deletedAt']) &&
    r.source === 'user' && ['confirmed','ignored','conflict'].includes(r.status) && kinds.includes(r.kind) &&
    local(r.from) && local(r.to) && r.from !== r.to && safe(r.evidence, 240) && (r.scope === undefined || safe(r.scope, 160)),
  recordEvents: r => fields(r, ['recordId','before','after','occurredAt','recordedAt','undoOf','deletedAt']) && record(r.recordId) &&
    stamp(r.occurredAt) && (r.recordedAt === undefined || (stamp(r.recordedAt) && r.recordedAt <= r.updatedAt)) &&
    (r.undoOf === undefined || (identifier(r.undoOf) && r.undoOf !== r.id)) &&
    position(r.before) && position(r.after) && r.before.unit === r.after.unit,
  recordStates: r => fields(r, ['intent','release']) && record(r.id) && ['none','wish','doing','done','hold','drop'].includes(r.intent) &&
    ['unknown','upcoming','ongoing','finished'].includes(r.release),
  personalPlans: r => fields(r, ['target','day','deletedAt']) && local(r.target) && !r.target.startsWith('work:') && validDate(r.day),
}
// 两端位置均已通过 position 的字段和值校验；不能依赖 JSON 键顺序。
const samePosition = (a, b) => Object.keys(a).every(key => a[key] === b[key])
// 与 trailStore 一致：旧补记的写入时间是首次 updatedAt，而不是发生日期。
const recordedTime = event => event.recordedAt ?? event.updatedAt
function checkSameEvent(prev, row) {
  if (prev.recordId !== row.recordId) throw new Error('进度事件版本冲突，已停止合并')
  if (prev.undoOf !== row.undoOf || recordedTime(prev) !== recordedTime(row) ||
      !samePosition(prev.before, row.before) || !samePosition(prev.after, row.after)) {
    throw new Error('同一进度事件的内容或录入时间冲突，已停止合并')
  }
}
function checkUndos(events) {
  for (const event of events.values()) {
    if (!event.undoOf) continue
    const original = events.get(event.undoOf)
    // 增量可能只含撤销或只含原事件，等两端记录合并后再核对已知引用。
    if (original && (original.undoOf || original.recordId !== event.recordId ||
        !samePosition(original.before, event.after) || !samePosition(original.after, event.before))) {
      throw new Error('进度撤销与原事件不符，已停止合并')
    }
  }
}
export function checkedJournal(input) {
  if (!input || !fields(input, journalKeys) || 'id' in input || 'updatedAt' in input) throw new Error('个人记录格式不兼容，请先升级')
  for (const key of journalKeys) {
    const rows = input[key]
    if (!Array.isArray(rows) || rows.length > 500000) throw new Error('个人记录表不完整或超限')
    const byId = new Map()
    for (const r of rows) {
      if (!r || !identifier(r.id) || byId.has(r.id) || !stamp(r.updatedAt) ||
          (r.deletedAt !== undefined && (!stamp(r.deletedAt) || r.deletedAt > r.updatedAt)) || !valid[key](r)) throw new Error('个人记录重复或无效：' + key)
      byId.set(r.id, r)
    }
    if (key === 'recordEvents') checkUndos(byId)
  }
  return input
}
export function hasJournal(value) {
  return !!value && journalKeys.some(key => value[key].length > 0)
}
// 全量推送会原样保存顶层字段；旧版增量升级也会继承它们。允许旧表、备份校验值与服务端版本信息。
const snapshotKeys = new Set(['app', 'version', 'exportedAt', 'works', 'seasons', 'logs', 'graves', 'mediaShelf', 'journal',
  'checksum', 'savedAt', 'rev'])
export function validJournalVersion(data) {
  try {
    if (Object.keys(data).some(key => !snapshotKeys.has(key))) return false
    if (data.version === 2) return !!checkedJournal(data.journal)
    return (data.version === 1 || data.version === undefined) && data.journal === undefined
  } catch { return false }
}
const ordered = row => JSON.stringify(row, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v)
export function mergeJournal(current, incoming) {
  if (current) checkedJournal(current)
  checkedJournal(incoming)
  const result = {}
  for (const key of journalKeys) {
    const byId = new Map((current?.[key] ?? []).map(r => [r.id,r]))
    for (const row of incoming[key]) {
      const prev = byId.get(row.id)
      // 旧副本和同刻删除也不能绕过事件身份校验。
      if (prev && key === 'recordEvents') checkSameEvent(prev, row)
      if (prev && row.updatedAt === prev.updatedAt && !!row.deletedAt === !!prev.deletedAt && ordered(row) !== ordered(prev)) {
        throw new Error('个人记录同时被修改，请核对两端后再合并')
      }
      if (!prev || row.updatedAt > prev.updatedAt || (row.updatedAt === prev.updatedAt && row.deletedAt)) byId.set(row.id, row)
    }
    if (current && key === 'recordEvents') checkUndos(byId)
    result[key] = [...byId.values()].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  }
  return result
}
