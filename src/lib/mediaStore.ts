import { userWorkLink } from '../../shared/media-shelf.mjs'
import { hasProgress } from './mediaResume'
import type { RecordEvent } from './r7'
import { db, uid } from '@/db'
import { blankPosition, checkedPosition, checkedRecord, removed, shelfTime, type Position, type ShelfRecord } from './mediaShelf'
import { type MediaKind } from '../../shared/media-discovery.mjs'

export function draftRecord(kind: MediaKind, title: string): ShelfRecord {
  return { id: uid('media_'), kind, title, sourceRef: '', year: '', edition: '', author: '', region: '', position: blankPosition(kind),
    updatedAt: 0, progressAt: 0, linksAt: 0, deletedAt: 0, restoredAt: 0, links: [] }
}
// 相同来源可有多个版次；新增、改名、恢复都不能悄悄覆盖另一个版次的进度。
async function requireDistinctEdition(row: ShelfRecord) {
  if (!row.sourceRef) return
  const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  const peers = await db.mediaShelf.where('sourceRef').equals(row.sourceRef).toArray()
  if (peers.some(r => r.id !== row.id && r.kind === row.kind && key(r.edition) === key(row.edition) && !removed(r))) {
    throw new Error('此版本已在书架中，请填写不同的版本 / 季度，或先修改现有收藏。')
  }
}
// 读后写在同一事务中；拒绝过期编辑，避免两窗口互相覆盖。
export async function saveRecord(draft: ShelfRecord): Promise<ShelfRecord> {
  const record = checkedRecord(draft)
  const started = hasProgress(record.position) || record.position.done
  return db.transaction('rw', started ? [db.mediaShelf, db.recordEvents] : [db.mediaShelf], async () => {
    if (await db.mediaShelf.get(record.id)) throw new Error('此记录已经保存')
    await requireDistinctEdition(record)
    const at = Date.now()
    const row = { ...record, updatedAt: at, linksAt: at, progressAt: at }
    await db.mediaShelf.add(row)
    if (started) await db.recordEvents.add({ id: uid('event_'), recordId: row.id, before: blankPosition(row.kind),
      after: row.position, occurredAt: at, updatedAt: at })
    return row
  })
}
export type Change = { action: 'remove' | 'restore' | 'unbind' } | { action: 'progress'; position: Position; commandId?: string; occurredAt?: number; undo?: boolean } |
  { action: 'link' | 'unlink'; url: string } |
  { action: 'metadata'; title: string; year: string; edition: string; author: string; region: string }
export function changeRecord(base: ShelfRecord, change: Change): Promise<ShelfRecord> {
  return db.transaction('rw', db.mediaShelf, db.recordEvents, async () => {
    const current = await db.mediaShelf.get(base.id)
    if (current && change.action === 'progress' && change.commandId) {
      if (!/^[\w.:-]{1,180}$/.test(change.commandId)) throw new Error('无效的进度命令')
      const prior = await db.recordEvents.get(change.commandId)
      if (prior) {
        if (prior.recordId !== base.id || JSON.stringify(checkedPosition(base.kind, prior.after)) !== JSON.stringify(checkedPosition(base.kind, change.position))) {
          throw new Error('进度命令与原记录不一致')
        }
        return current
      }
    }
    if (!current || JSON.stringify(checkedRecord(current)) !== JSON.stringify(checkedRecord(base))) throw new Error('记录已变化，请关闭后重开核对')
    const next = { ...current }, at = Math.max(Date.now(), shelfTime(current) + 1)
    if (removed(current) && change.action !== 'restore') throw new Error('请先恢复收藏')
    switch (change.action) {
      case 'remove': next.deletedAt = at; break
      case 'restore': next.restoredAt = at; break
      case 'unbind': next.links = next.links.filter(l => l.origin === 'user'); next.linksAt = at; break
      case 'link': {
        const page = userWorkLink(next.kind, change.url)
        if (!page) throw new Error('请填写本分类支持的公开作品页')
        next.links = [...next.links, page]; next.linksAt = at
        break
      }
      case 'unlink': {
        if (!next.links.some(l => l.url === change.url)) throw new Error('作品页已变化，请重新核对')
        next.links = next.links.filter(l => l.url !== change.url); next.linksAt = at
        break
      }
      case 'progress': {
        next.position = checkedPosition(next.kind, change.position)
        if (JSON.stringify(checkedPosition(current.kind, current.position)) === JSON.stringify(next.position)) return current
        const occurredAt = change.occurredAt ?? at
        if (!Number.isSafeInteger(occurredAt) || occurredAt <= 0 || occurredAt > at) throw new Error('记录日期无效')
        const event: RecordEvent = { id: change.commandId ?? uid('event_'), recordId: current.id,
          before: current.position, after: next.position, occurredAt, updatedAt: at }
        if (change.undo) {
          const candidates = (await db.recordEvents.where('recordId').equals(base.id).toArray())
            .filter(e => !e.deletedAt && !e.undoOf && (e.recordedAt ?? e.updatedAt) === current.progressAt &&
              JSON.stringify(checkedPosition(current.kind, e.before)) === JSON.stringify(next.position) &&
              JSON.stringify(checkedPosition(current.kind, e.after)) === JSON.stringify(checkedPosition(current.kind, current.position)))
          if (candidates.length !== 1) throw new Error('进度已有变化，无法安全撤销')
          event.undoOf = candidates[0].id
        }
        await db.recordEvents.add(event)
        next.progressAt = at
        break
      }
      case 'metadata': {
        const { title, year, edition, author, region } = change
        Object.assign(next, { title, year, edition, author, region, updatedAt: at })
        break
      }
    }
    const row = checkedRecord(next)
    if (change.action === 'metadata' || change.action === 'restore') await requireDistinctEdition(row)
    await db.mediaShelf.put(row)
    return row
  })
}
