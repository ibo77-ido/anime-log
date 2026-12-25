import { describe, expect, it } from 'vitest'
import { clockOf, filterLogs, groupTimeline, SOURCE_LABEL } from '@/lib/timeline'
import type { LogSource, ProgressLog, Season, Work } from '@/types'

const NOW = new Date(2026, 10, 28, 20, 45)

function work(id: string, title: string): Work {
  return {
    id, title, titleOriginal: null, aliases: [], type: 'tv',
    coverUrl: null, coverSeed: title, biliSeasonId: null, bgmId: null,
    pinned: false, deletedAt: null, yearSeason: null, createdAt: 1, updatedAt: 1,
  }
}

function season(id: string, workId: string, label = '第 1 季'): Season {
  return {
    id, workId, label, order: 1, totalEps: 12, airedEps: 12, watchedEps: 0,
    status: 'watching', prevStatus: null, startedAt: null, finishedAt: null,
    lastWatchedAt: null, updatedAt: 1,
  }
}

function log(id: string, at: number, fromEp: number, toEp: number, source: LogSource = 'tap'): ProgressLog {
  return { id, at, seasonId: 's1', fromEp, toEp, source }
}

describe('观看记录筛选', () => {
  it('全部就是原样一份，不改原数组', () => {
    const logs = [log('a', 1, 0, 1)]
    const out = filterLogs(logs, 'all', NOW)
    expect(out).toEqual(logs)
    expect(out).not.toBe(logs)
  })

  it('近 7 天按滚动窗口算', () => {
    const logs = [
      log('in', NOW.getTime() - 6 * 86400_000, 0, 1),
      log('out', NOW.getTime() - 8 * 86400_000, 0, 1),
    ]
    expect(filterLogs(logs, 'week', NOW).map((l) => l.id)).toEqual(['in'])
  })

  it('本月按自然月起点算', () => {
    const logs = [
      log('in', new Date(2026, 10, 1).getTime(), 0, 1),
      log('out', new Date(2026, 9, 30, 23, 59).getTime(), 0, 1),
    ]
    expect(filterLogs(logs, 'month', NOW).map((l) => l.id)).toEqual(['in'])
  })
})

describe('观看记录分组', () => {
  it('新的在前，同一天并到一起', () => {
    const early = new Date(2026, 10, 27, 9, 0).getTime()
    const late = new Date(2026, 10, 28, 20, 0).getTime()
    const days = groupTimeline(
      [log('a', early, 0, 2), log('b', late, 2, 3), log('c', late, 3, 5)],
      [work('w1', '鬼灭之刃')], [season('s1', 'w1')], NOW
    )
    expect(days.map((d) => d.entries.length)).toEqual([2, 1])
    expect(days[0].label).toContain('今天')
    expect(days[0].gained).toBe(3)
    expect(days[1].label).toContain('昨天')
  })

  it('退回和弃番、体检都不算当天看了几集，但记录仍在', () => {
    const at = new Date(2026, 10, 28, 20, 0).getTime()
    const days = groupTimeline([
      log('a', at, 0, 5),
      log('b', at + 1, 5, 4),
      log('c', at + 2, 4, 0, 'reset'),
      log('d', at + 3, 0, 12, 'fix'),
    ], [work('w1', '鬼灭之刃')], [season('s1', 'w1')], NOW)
    expect(days[0].gained).toBe(4)
    expect(days[0].entries.length).toBe(4)
    expect(days[0].entries[0].log.id).toBe('d')
  })

  it('多季作品的每一季都显示季名', () => {
    const at = NOW.getTime()
    const s2 = season('s2', 'w1', '柱训练篇')
    const days = groupTimeline(
      [log('a', at - 1, 0, 1), { ...log('b', at, 0, 1), seasonId: 's2' }],
      [work('w1', '鬼灭之刃')], [season('s1', 'w1'), s2], NOW
    )
    expect(days[0].entries.map((e) => e.sub)).toEqual(['柱训练篇', '第 1 季'])
  })

  it('只有一季的作品不用啰嗦季名', () => {
    const days = groupTimeline(
      [log('a', NOW.getTime(), 0, 1)],
      [work('w1', '鬼灭之刃')], [season('s1', 'w1')], NOW
    )
    expect(days[0].entries[0].sub).toBe('')
  })

  it('按观看日期排，不按点按钮的时间排', () => {
    const oldWatch = new Date(2026, 9, 3, 12).getTime()
    const days = groupTimeline([
      { ...log('a', NOW.getTime(), 0, 2), watchedAt: NOW.getTime() },
      { ...log('b', NOW.getTime() - 1000, 0, 1), watchedAt: oldWatch },
    ], [work('w1', '鬼灭之刃')], [season('s1', 'w1')], NOW)
    expect(days.map((d) => d.key)).toEqual(['2026-11-28', '2026-10-03'])
    expect(days[0].entries[0].log.id).toBe('a')
  })

  it('只记到年/月的记录单独成组，不硬塞进某天', () => {
    const days = groupTimeline([
      { ...log('a', NOW.getTime(), 0, 1), watchedAt: new Date(2026, 10, 1, 12).getTime(), datePrecision: 'month' },
      { ...log('b', NOW.getTime(), 1, 2), watchedAt: new Date(2026, 0, 1, 12).getTime(), datePrecision: 'year' },
    ], [work('w1', '鬼灭之刃')], [season('s1', 'w1')], NOW)
    expect(days.map((d) => d.key)).toEqual(['2026-11', '2026'])
    expect(days[0].label).toBe('2026 年 11 月')
  })

  it('作品被删了也能看到当时的标题', () => {
    const days = groupTimeline(
      [log('a', NOW.getTime(), 0, 1)], [], [], NOW
    )
    expect(days[0].entries[0].title).toBe('已删除的作品')
  })
})

describe('来源文案与时间', () => {
  it('每种来源都有中文标签', () => {
    expect(Object.values(SOURCE_LABEL)).toHaveLength(8)
    expect(SOURCE_LABEL.fix).toBe('体检')
    expect(SOURCE_LABEL.reset).toBe('弃番')
    expect(SOURCE_LABEL.backfill).toBe('补记')
  })

  it('时间补零', () => {
    expect(clockOf(new Date(2026, 10, 28, 9, 5).getTime())).toBe('09:05')
  })
})
