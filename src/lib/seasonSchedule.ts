import { db } from '@/db'
import { isWeekday } from '@/lib/weeklyCalendar'
import type { Weekday } from '@/types'

export async function setAiringWeekday(seasonId: string, weekday: Weekday | null) {
  if (weekday !== null && !isWeekday(weekday)) throw new Error('无效的更新日')
  return db.transaction('rw', db.works, db.seasons, async () => {
    const season = await db.seasons.get(seasonId)
    const work = season && await db.works.get(season.workId)
    if (!season || !work || work.deletedAt) throw new Error('该季度已移出番库')
    if ((season.airingWeekday ?? null) === weekday) return false
    await db.seasons.update(seasonId, {
      airingWeekday: weekday,
      airingWeekdayAt: Math.max(Date.now(), (season.airingWeekdayAt ?? 0) + 1),
    })
    return true
  })
}
