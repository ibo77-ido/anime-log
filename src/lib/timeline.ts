import { dateHeading, dateKeyOf, watchDateOf, type WatchDate } from '@/lib/watchdate'
import type { LogSource, ProgressLog, Season, Work } from '@/types'

/** 观看记录的筛选范围。week 是滚动的近 7 天，不是自然周。 */
export type LogRange = 'all' | 'week' | 'month'

export const SOURCE_LABEL: Record<LogSource, string> = {
  tap: '点按',
  hold: '长按',
  input: '手填',
  undo: '撤销',
  import: '导入',
  reset: '弃番',
  fix: '体检',
  backfill: '补记',
}

export interface TimelineEntry {
  log: ProgressLog
  date: WatchDate
  title: string
  /** 多季作品才显示季名 */
  sub: string
  delta: number
}

export interface TimelineDay {
  key: string
  label: string
  /** 当天真实看了几集（修正与弃番不计） */
  gained: number
  entries: TimelineEntry[]
}

const DAY = 86_400_000

function startOfMonth(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
}

export function filterLogs(logs: ProgressLog[], range: LogRange, now = new Date()): ProgressLog[] {
  if (range === 'all') return [...logs]
  const from = range === 'week' ? now.getTime() - 7 * DAY : startOfMonth(now)
  return logs.filter((l) => watchDateOf(l).ts >= from)
}

/**
 * 按观看日期从新到旧排；同一天的按 id 倒序（后写的在上）。
 *
 * 观看日期可以被改（补记、改日期），所以库里的物理顺序（按 id，也就是写入顺序）
 * 和「按日期」不是一回事。分页必须在按日期排完之后再切，否则「再显示 60 条」
 * 切到的是写入顺序里的下一段，页面上会漏掉真正最新的记录。
 */
export function sortLogs(logs: ProgressLog[]): ProgressLog[] {
  return [...logs].sort((a, b) => {
    const d = watchDateOf(b).ts - watchDateOf(a).ts
    return d !== 0 ? d : b.id.localeCompare(a.id)
  })
}

/**
 * 按观看日期分组，新的在前。
 * 「近 7 天」这类筛选也看观看日期，不是你点按钮的时间；
 * 只记到月/年的记录用它们自己的 key，不会硬塞进某一天。
 */
export function groupTimeline(
  logs: ProgressLog[],
  works: Work[],
  seasons: Season[],
  now = new Date()
): TimelineDay[] {
  const workById = new Map(works.map((w) => [w.id, w]))
  const seasonById = new Map(seasons.map((s) => [s.id, s]))
  const seasonCount = new Map<string, number>()
  for (const s of seasons) seasonCount.set(s.workId, (seasonCount.get(s.workId) ?? 0) + 1)

  const sorted = sortLogs(logs)
  const days: TimelineDay[] = []
  const byKey = new Map<string, TimelineDay>()

  for (const log of sorted) {
    const date = watchDateOf(log)
    const key = dateKeyOf(date)
    let day = byKey.get(key)
    if (!day) {
      day = { key, label: dateHeading(date, now), gained: 0, entries: [] }
      byKey.set(key, day)
      days.push(day)
    }

    const season = seasonById.get(log.seasonId)
    const work = season ? workById.get(season.workId) : undefined
    const delta = log.toEp - log.fromEp

    day.entries.push({
      log,
      date,
      title: work?.title ?? '已删除的作品',
      sub: season && (seasonCount.get(season.workId) ?? 0) > 1 ? season.label : '',
      delta,
    })
  }

  /*
   * 每天「看了几集」按季算净变化，和 stats.netEpisodes / 回顾页同一口径。
   * 逐条累加正增量的话，同一天点错 +1 再 −1 改回来，日行会写「+5」，
   * 而页面顶部写「本月 4 集」，两个数字当场打架。
   */
  for (const day of days) {
    const bySeason = new Map<string, typeof day.entries>()
    for (const e of day.entries) {
      if (e.log.source === 'reset' || e.log.source === 'fix') continue
      const arr = bySeason.get(e.log.seasonId)
      if (arr) arr.push(e)
      else bySeason.set(e.log.seasonId, [e])
    }
    let gained = 0
    for (const list of bySeason.values()) {
      list.sort((a, b) => a.log.at - b.log.at || a.log.fromEp - b.log.fromEp)
      const net = list[list.length - 1].log.toEp - list[0].log.fromEp
      if (net > 0) gained += net
    }
    day.gained = gained
  }

  return days
}

export function clockOf(at: number): string {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}
