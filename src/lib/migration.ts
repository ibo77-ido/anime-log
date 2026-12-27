import { db } from '@/db'
import { hasJournal, journalKeys } from '../../shared/journal.mjs'
import { snapshotTables, applyJournal } from './r7Journal'

export const journalLabels = { relations: '个人关系', personalPlans: '日程计划', recordStates: '意愿与发行', recordEvents: '进度事件' }
import { buildSnapshot, findIdentityConflicts, mergeSnapshot, projectSnapshot, type Snapshot } from '@/lib/backup'

export const LIBRARY_ROWS = [
  { key: 'works', label: '作品', unit: '部' },
  { key: 'seasons', label: '季度', unit: '季' },
  { key: 'logs', label: '观看记录', unit: '条' },
  { key: 'mediaShelf', label: '影视与阅读进度', unit: '条' },
] as const
const ALL_ROWS = [...LIBRARY_ROWS, { key: 'graves', label: '删除记录', unit: '条' }] as const

type LibraryKey = typeof LIBRARY_ROWS[number]['key']
type Counts = { works: number; seasons: number; logs: number; mediaShelf: number }

function countRows({ works, seasons, logs, mediaShelf = [] }: Pick<Snapshot, LibraryKey>): Counts {
  return { works: works.length, seasons: seasons.length, logs: logs.length, mediaShelf: mediaShelf.length }
}

function activeLibrary(snapshot: Snapshot) {
  const works = snapshot.works.filter(work => !work.deletedAt)
  const workIds = new Set(works.map(work => work.id))
  const seasons = snapshot.seasons.filter(season => workIds.has(season.workId))
  const seasonIds = new Set(seasons.map(season => season.id))
  return { works, seasons, logs: snapshot.logs.filter(log => seasonIds.has(log.seasonId)), mediaShelf: snapshot.mediaShelf ?? [] }
}

export function backupCounts(snapshot: Snapshot) {
  const active = countRows(activeLibrary(snapshot))
  return { active, trash: {
    works: snapshot.works.length - active.works,
    seasons: snapshot.seasons.length - active.seasons,
    logs: snapshot.logs.length - active.logs,
    mediaShelf: (snapshot.mediaShelf?.length ?? 0) - active.mediaShelf,
  } }
}

function sameRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (JSON.stringify(a) === JSON.stringify(b)) return true
  const sorted = (_: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value
  return JSON.stringify(a, sorted) === JSON.stringify(b, sorted)
}

function changedIds(expected: { id: string }[], actual: { id: string }[]) {
  const entries = new Map(actual.map(row => [row.id, row]))
  const differences: { id: string; issue: string }[] = []
  for (const row of expected) {
    const found = entries.get(row.id)
    if (!found) differences.push({ id: row.id, issue: '未找到' })
    else if (!sameRecord(row, found)) {
      const issue = 'watchedEps' in row && 'watchedEps' in found && row.watchedEps !== found.watchedEps
        ? `预览已看 ${row.watchedEps} 集，实际已看 ${found.watchedEps} 集`
        : '内容与预览不一致'
      differences.push({ id: row.id, issue })
    }
    entries.delete(row.id)
  }
  for (const id of entries.keys()) differences.push({ id, issue: '出现了预览之外的记录' })
  return differences
}

function indexLabels(snapshot: Snapshot) {
  const works = new Map(snapshot.works.map(work => [work.id, work.title]))
  const seasons = new Map(snapshot.seasons.map(season => [season.id, `${works.get(season.workId) ?? season.workId} · ${season.label}`]))
  const logs = new Map(snapshot.logs.map(log => [log.id, `${seasons.get(log.seasonId) ?? log.seasonId} · 第 ${log.fromEp}${log.toEp === log.fromEp ? '' : `–${log.toEp}`} 集`]))
  const mediaShelf = new Map((snapshot.mediaShelf ?? []).map(row => [row.id, `${row.title} · ${row.kind}`]))
  return { works, seasons, logs, mediaShelf, graves: new Map<string, string>() }
}

function absent<T extends { id: string }>(rows: T[], inRows: { id: string }[]): T[] {
  const ids = new Set(inRows.map(row => row.id))
  return rows.filter(row => !ids.has(row.id))
}

export async function planMigration(incoming: Snapshot, local?: Snapshot) {
  const before = local ?? await buildSnapshot()
  const empty = !before.works.length && !before.seasons.length && !before.logs.length && !before.graves?.length && !before.mediaShelf?.length && !hasJournal(before.journal)
  const { expected, conflicts, identities } = empty
    ? { expected: incoming, conflicts: [], identities: findIdentityConflicts(incoming.works, incoming.seasons) }
    : await projectSnapshot(incoming, before)
  const source = activeLibrary(incoming)
  const prior = activeLibrary(before)
  const target = activeLibrary(expected)
  const beforeLabels = indexLabels(before)
  const incomingLabels = indexLabels(incoming)
  const targetSeasons = new Map(target.seasons.map(season => [season.id, season]))
  const localSeasons = new Map(prior.seasons.map(season => [season.id, season]))
  const keptProgress = source.seasons.flatMap(season => {
    const existing = localSeasons.get(season.id)
    const final = targetSeasons.get(season.id)
    if (!existing || !final || existing.watchedEps !== final.watchedEps || existing.status !== final.status ||
      (season.watchedEps === final.watchedEps && season.status === final.status)) return []
    return [{ name: beforeLabels.seasons.get(season.id) ?? season.label, incoming: season, final }]
  })
  return {
    incoming, before, expected, empty,
    sourceCounts: countRows(source), beforeCounts: countRows(prior), targetCounts: countRows(target),
    added: countRows({ works: absent(target.works, prior.works), seasons: absent(target.seasons, prior.seasons), logs: absent(target.logs, prior.logs),
      mediaShelf: absent(expected.mediaShelf ?? [], before.mediaShelf ?? []) }),
    removed: {
      works: absent(prior.works, target.works).map(({ id }) => beforeLabels.works.get(id) ?? id),
      seasons: absent(before.seasons, expected.seasons).map(({ id }) => beforeLabels.seasons.get(id) ?? id),
      logs: absent(before.logs, expected.logs).map(({ id }) => beforeLabels.logs.get(id) ?? id),
      mediaShelf: absent(before.mediaShelf ?? [], expected.mediaShelf ?? []).map(({ id }) => beforeLabels.mediaShelf.get(id) ?? id),
    },
    excluded: LIBRARY_ROWS.flatMap(({ key, label }) => absent<{ id: string }>(source[key], target[key]).map(({ id }) => ({
      label, name: incomingLabels[key].get(id) ?? id, issue: '合并后未进入在库清单，请核对删除状态',
    }))),
    keptProgress,
    conflicts: conflicts.map(({ kind, id }) => {
      const key = kind === 'work' ? 'works' : kind === 'season' ? 'seasons' : 'logs'
      return { name: beforeLabels[key].get(id) ?? incomingLabels[key].get(id) ?? id, issue: '删除和后续修改存在冲突' }
    }),
    identities,
  }
}

export type MigrationPlan = Awaited<ReturnType<typeof planMigration>>

export class MigrationChangedError extends Error {
  constructor() { super('本机番库在预览后有变动。请重新核对预览，再确认一次') }
}

export async function applyMigration(plan: MigrationPlan): Promise<void> {
  return db.transaction('rw', snapshotTables(), async () => {
    const current = await buildSnapshot()
    if (!sameRecord(plan.before.journal, current.journal) || ALL_ROWS.some(({ key }) => changedIds(plan.before[key] ?? [], current[key] ?? []).length > 0)) {
      throw new MigrationChangedError()
    }
    if (!plan.empty) {
      await mergeSnapshot(plan.incoming)
      return
    }
    // 全新库完整接收文件，也保留软删除条目和随它一起导出的关联数据。
    await db.works.bulkAdd(plan.expected.works)
    await db.seasons.bulkAdd(plan.expected.seasons)
    await db.logs.bulkAdd(plan.expected.logs)
    await db.graves.bulkAdd(plan.expected.graves ?? [])
    await db.mediaShelf.bulkAdd(plan.expected.mediaShelf ?? [])
    if (plan.expected.journal) await applyJournal(plan.expected.journal)
  })
}

export async function auditMigration(plan: MigrationPlan, actual?: Snapshot) {
  const stored = actual ?? await buildSnapshot()
  const expectedLabels = indexLabels(plan.expected)
  const storedLabels = indexLabels(stored)
  const checked = activeLibrary(stored)
  const actualWorkIds = new Set(checked.works.map(work => work.id))
  const actualSeasons = new Map(checked.seasons.map(season => [season.id, season]))
  const actualLogs = new Map(checked.logs.map(log => [log.id, log]))
  type Difference = {
    key: typeof ALL_ROWS[number]['key'] | keyof typeof journalLabels
    label: string; id: string; issue: string; name: string
    target?: { workId: string; seasonId?: string }
  }
  const differences: Difference[] = ALL_ROWS.flatMap(({ key, label }) => (
    changedIds(plan.expected[key] ?? [], stored[key] ?? []).map(({ id, issue }) => {
      const season = key === 'seasons' ? actualSeasons.get(id)
        : key === 'logs' ? actualSeasons.get(actualLogs.get(id)?.seasonId ?? '') : undefined
      const target = season ? { workId: season.workId, seasonId: season.id }
        : key === 'works' && actualWorkIds.has(id) ? { workId: id } : undefined
      return { key, id, label, issue, target, name: expectedLabels[key].get(id) ?? storedLabels[key].get(id) ?? id }
    })
  ))
  for (const key of journalKeys) {
    for (const { id, issue } of changedIds(plan.expected.journal?.[key] ?? [], stored.journal?.[key] ?? [])) {
      differences.push({ key, label: journalLabels[key], name: id, id, issue })
    }
  }
  const wrong = new Set(differences.map(item => `${item.key}:${item.id}`))
  const source = activeLibrary(plan.incoming)
  const works = new Set(checked.works.filter(row => !wrong.has(`works:${row.id}`)).map(row => row.id))
  const seasons = new Set(checked.seasons.filter(row => works.has(row.workId) && !wrong.has(`seasons:${row.id}`)).map(row => row.id))
  const logs = new Set(checked.logs.filter(row => seasons.has(row.seasonId) && !wrong.has(`logs:${row.id}`)).map(row => row.id))
  const mediaShelf = new Set((checked.mediaShelf ?? []).filter(row => !wrong.has(`mediaShelf:${row.id}`)).map(row => row.id))
  return {
    actualCounts: countRows(checked),
    verifiedCounts: countRows({
      works: source.works.filter(row => works.has(row.id)),
      seasons: source.seasons.filter(row => seasons.has(row.id)),
      logs: source.logs.filter(row => logs.has(row.id)),
      mediaShelf: (source.mediaShelf ?? []).filter(row => mediaShelf.has(row.id)),
    }),
    differences,
  }
}
