import { db } from '@/db'
import { primarySourceKey } from '@/lib/source'
import { beijingDate } from '@/lib/updateCalendar'
import type { SeasonRow } from '@/types'

export interface MonthPlanEntry {
  month: string
  seasonId: string
}

const migration = 'month-plan-local-storage-v1'
const legacyMonth = /^anime-log-watch-plan-(\d{4})-(1[0-2]|[1-9])$/

export function currentPlanMonth(now = Date.now()) {
  return beijingDate(now).slice(0, 7)
}

export function monthPlanLabel(month: string) {
  return `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`
}

export async function migrateMonthPlans(storage?: Pick<Storage, 'length' | 'key' | 'getItem'>) {
  return db.transaction('rw', db.monthPlans, db.localMigrations, async () => {
    if (await db.localMigrations.get(migration)) return
    const source = storage ?? localStorage
    const entries: MonthPlanEntry[] = []
    for (let index = 0; index < source.length; index++) {
      const key = source.key(index)
      const parts = key?.match(legacyMonth)
      if (!key || !parts) continue
      const raw = source.getItem(key)
      if (!raw) continue
      let saved: unknown
      try { saved = JSON.parse(raw) } catch { continue }
      if (!Array.isArray(saved)) continue
      const month = `${parts[1]}-${parts[2].padStart(2, '0')}`
      for (const ref of new Set(saved)) {
        if (typeof ref === 'string' && ref.startsWith('season:') && ref.length > 7) {
          entries.push({ month, seasonId: ref.slice(7) })
        }
      }
    }
    await db.monthPlans.bulkPut(entries)
    await db.localMigrations.add({ id: migration, completedAt: Date.now() })
  })
}

export function readMonthPlan(month: string) {
  return db.monthPlans.where('month').equals(month).toArray()
}

export function monthPlanTarget({ season, work }: SeasonRow) {
  return { seasonId: season.id, workId: work.id, source: primarySourceKey(season) }
}

type MonthPlanTarget = ReturnType<typeof monthPlanTarget>

export async function addToMonthPlan(month: string, targets: MonthPlanTarget[]) {
  return db.transaction('rw', db.monthPlans, db.seasons, db.works, async () => {
    if (currentPlanMonth() !== month) throw new Error('月份已切换，请重新查看本月计划')
    const unique = [...new Map(targets.map(target => [target.seasonId, target])).values()]
    const additions: MonthPlanEntry[] = []
    for (const target of unique) {
      const season = await db.seasons.get(target.seasonId)
      const work = season && await db.works.get(season.workId)
      if (!work || !season || work.deletedAt || target.workId !== work.id || primarySourceKey(season) !== target.source) {
        throw new Error('有季度已移出番库或变更来源，请重新选择')
      }
      if (await db.monthPlans.get([month, season.id])) continue
      if (season.status !== 'wish' && season.status !== 'watching') {
        throw new Error('有季度已看完或弃番，请重新选择')
      }
      additions.push({ month, seasonId: season.id })
    }
    await db.monthPlans.bulkAdd(additions)
    return { added: additions.length, existing: unique.length - additions.length }
  })
}

export async function removeFromMonthPlan(month: string, seasonId: string) {
  await db.transaction('rw', db.monthPlans, async () => {
    if (currentPlanMonth() !== month) throw new Error('月份已切换，请重新查看本月计划')
    await db.monthPlans.delete([month, seasonId])
  })
}
