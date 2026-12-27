import { buildSnapshot, parseSnapshot, saveTextFile, SNAPSHOT_VERSION, type Snapshot } from '@/lib/backup'
import { hashString } from '@/lib/text'

interface BackupPayload extends Omit<Snapshot, 'exportedAt'> {
  exportedAt: number | null
}

export interface CheckedBackup {
  snapshot: Snapshot
  exportedAt: number | null
  verified: boolean
}

// 番账也运行在普通 HTTP 的局域网地址。校验意外损坏，避免依赖安全上下文中的 Web Crypto。
function checksum(data: BackupPayload): string {
  const { app, version, exportedAt, works, seasons, logs, graves, mediaShelf } = data
  const parts: unknown[] = [app, version, exportedAt, works, seasons, logs, graves]
  if (mediaShelf !== undefined) parts.push(mediaShelf)
  if (data.journal !== undefined) parts.push(data.journal)
  const json = JSON.stringify(parts)
  return `fnv1a32:${hashString(json).toString(16).padStart(8, '0')}`
}

function uniqueIds(records: { id: string }[], label: string): Set<string> {
  const ids = new Set(records.map(row => row.id))
  if (ids.size !== records.length) throw new Error(`备份存在重复的${label}编号，请从旧设备重新导出`)
  return ids
}

function checkFullSnapshot(snapshot: Snapshot) {
  const workIds = uniqueIds(snapshot.works, '作品')
  const seasonIds = uniqueIds(snapshot.seasons, '季度')
  uniqueIds(snapshot.logs, '观看记录')
  if (snapshot.seasons.some(season => !workIds.has(season.workId))) throw new Error('备份中的季度缺少所属作品，请从旧设备重新导出')
  if (snapshot.logs.some(log => !seasonIds.has(log.seasonId))) throw new Error('备份中的观看记录缺少所属季度，请从旧设备重新导出')
  uniqueIds(snapshot.graves ?? [], '删除记录')
}

export function inspectBackup(text: string): CheckedBackup {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('文件里的 JSON 无法读取。请检查文件是否传完整，或在旧设备重新导出')
  }
  const snapshot = parseSnapshot(raw)
  const data = raw as Partial<BackupPayload> & { checksum?: unknown }
  if (data.version !== 1 && data.version !== SNAPSHOT_VERSION) throw new Error('备份版本无效，请选择番账导出的 JSON 文件')
  if (data.graves !== undefined && (!Array.isArray(data.graves) || data.graves.some(g =>
    !g || typeof g.id !== 'string' || !g.id || !Number.isSafeInteger(g.at) || g.at <= 0 ||
    (g.kind !== undefined && g.kind !== 'work' && g.kind !== 'season' && g.kind !== 'log')))) {
    throw new Error('备份包含无效的删除记录，请从旧设备重新导出')
  }
  const exportedAt = typeof data.exportedAt === 'number' && Number.isFinite(new Date(data.exportedAt).getTime()) && data.exportedAt > 0
    ? data.exportedAt : null
  const verified = data.checksum !== undefined
  if (verified && (exportedAt === null || !Array.isArray(data.graves) ||
    data.checksum !== checksum({ ...snapshot, mediaShelf: data.mediaShelf, exportedAt }))) {
    throw new Error('文件校验值不匹配。请重新复制备份，或在旧设备重新导出')
  }
  checkFullSnapshot(snapshot)
  return { snapshot, exportedAt, verified }
}

export async function readBackupFile(file: File): Promise<CheckedBackup> {
  let text: string
  try { text = await file.text() }
  catch { throw new Error('读不了这个文件，请确认已下载到本机再选一次') }
  return inspectBackup(text)
}

export function serializeBackup(snapshot: Snapshot): string {
  // 校验值以实际写入 JSON 的内容为准，例如旧字段为 undefined 时会被省略。
  const data: Snapshot = { ...snapshot, graves: snapshot.graves ?? [], mediaShelf: snapshot.mediaShelf ?? [] }
  return JSON.stringify({ ...data, checksum: checksum(data) }, null, 2)
}

export async function downloadBackup() {
  const data = await buildSnapshot()
  const date = new Date(data.exportedAt)
  const pad = (n: number) => String(n).padStart(2, '0')
  const name = `番账备份-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.json`
  saveTextFile(name, serializeBackup(data), 'application/json')
  return { name, snapshot: data }
}
