import { db } from '@/db'
import type { SeasonRow } from '@/types'

/** null 只来自挂接方明确的全库授权。其余范围键固定季度 ID 和当时归属，空列表也不例外。 */
export function reviewScope(rows: SeasonRow[], fullLibrary = false): string | null {
  return fullLibrary ? null : JSON.stringify(rows.map(({ work, season }) => [season.id, work.id]))
}

export function readReviewHistory(scope: string | null) {
  return db.transaction('r', [db.logs, db.works, db.seasons, db.seasonTrash], async () => {
    if (scope === null) {
      // 同 HistorySheet，历史含回收站。单季删除快照只计份数，不取已删除的日志。
      const [logs, works, seasons, trash] = await Promise.all([db.logs.toArray(), db.works.toArray(), db.seasons.toArray(), db.seasonTrash.count()])
      return { logs, works, seasons, trash }
    }
    const targets = new Map<string, string>(JSON.parse(scope))
    const matches = await db.seasons.bulkGet([...targets.keys()])
    const linked = matches.flatMap(s => s && targets.get(s.id) === s.workId ? [s] : [])
    const owners = await db.works.bulkGet([...new Set(linked.map(s => s.workId))])
    const works = owners.flatMap(w => w && w.deletedAt == null ? [w] : [])
    const alive = new Set(works.map(w => w.id))
    const seasons = linked.filter(s => alive.has(s.workId))
    const logs = seasons.length ? await db.logs.where('seasonId').anyOf(seasons.map(s => s.id)).toArray() : []
    return { logs, works, seasons, trash: 0 }
  })
}
