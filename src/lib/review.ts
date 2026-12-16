import type { ProgressLog, Season, Work } from '@/types'
import { netEpisodes } from '@/lib/stats'

/**
 * 回顾页的统计。
 *
 * 口径和 stats.ts 保持一致：只算正增量、排除 reset/fix、按「观看日期」而不是
 * 写入时间归类——补记到上周的集数就该出现在上周。
 */

export type ReviewKey = 'week' | 'month' | 'year'

export interface ReviewTop {
  title: string
  episodes: number
}

export interface ReviewBlock {
  key: ReviewKey
  label: string
  /** 日期范围说明，如「11.24 – 11.30」 */
  sub: string
  /** 期内看了多少集（正增量） */
  episodes: number
  /** 期内看完多少季 */
  finished: number
  /** 期内新收录多少部 */
  added: number
  /** 期内有观看记录的天数 */
  activeDays: number
  /** 最投入的番，按期内集数排 */
  top: ReviewTop[]
}

const DAY = 86400_000

function weekRange(now: Date): [number, number] {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  // 周一为一周起点；getDay 周日是 0，转成 6
  const offset = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - offset)
  return [d.getTime(), d.getTime() + 7 * DAY]
}

function monthRange(now: Date): [number, number] {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime()
  return [start, end]
}

function yearRange(now: Date): [number, number] {
  const start = new Date(now.getFullYear(), 0, 1).getTime()
  const end = new Date(now.getFullYear() + 1, 0, 1).getTime()
  return [start, end]
}

function rangeOf(key: ReviewKey, now: Date): [number, number] {
  if (key === 'week') return weekRange(now)
  if (key === 'month') return monthRange(now)
  return yearRange(now)
}

function fmtShort(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}.${d.getDate()}`
}

export function buildReview(
  logs: ProgressLog[],
  seasons: Season[],
  works: Work[],
  now = new Date()
): ReviewBlock[] {
  const alive = works.filter((w) => !w.deletedAt)
  // 名字查全量（回收站里的作品也要能显示原名），「新收录」才排除回收站
  const workById = new Map(works.map((w) => [w.id, w]))
  const seasonById = new Map(seasons.map((s) => [s.id, s]))
  const keys: ReviewKey[] = ['week', 'month', 'year']

  return keys.map((key) => {
    const [start, end] = rangeOf(key, now)

    /*
     * 集数全部来自 netEpisodes：和一级 tab 的「本月看了几集」是同一个函数，
     * 口径不会再有一个准一个不准的问题。归类按观看日期，先后按操作时间。
     */
    const { total: episodes, perSeason, days } = netEpisodes(logs, start, end)

    const perWork = new Map<string, number>()
    for (const [seasonId, n] of perSeason) {
      const season = seasonById.get(seasonId)
      if (!season) continue
      perWork.set(season.workId, (perWork.get(season.workId) ?? 0) + n)
    }

    const top = [...perWork.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([workId, n]) => ({
        title: workById.get(workId)?.title ?? '已移除的作品',
        episodes: n,
      }))
      .filter((x) => x.episodes > 0)

    const finished = seasons.filter(
      (s) => s.status === 'done' && s.finishedAt != null && s.finishedAt >= start && s.finishedAt < end
    ).length

    const added = alive.filter((w) => w.createdAt >= start && w.createdAt < end).length

    const sub =
      key === 'week'
        ? `${fmtShort(start)} – ${fmtShort(end - DAY)}`
        : key === 'month'
          ? `${now.getMonth() + 1} 月`
          : `${now.getFullYear()} 年`

    return { key, label: key === 'week' ? '本周' : key === 'month' ? '本月' : '今年', sub, episodes, finished, added, activeDays: days.size, top }
  })
}
