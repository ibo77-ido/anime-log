import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Season, SeasonRow } from '@/types'
import LibraryOverview from './LibraryOverview'

function row(id: string, changes: Partial<Season> = {}): SeasonRow {
  return {
    work: { id: 'one', title: '山海列车', aliases: [], titleOriginal: null, type: 'tv', coverSeed: 'a', coverUrl: null,
      bgmId: null, biliSeasonId: null, yearSeason: null, updatedAt: 10, createdAt: 1, deletedAt: null, pinned: false },
    season: { id, workId: 'one', order: 1, label: id, watchedEps: 3, airedEps: 8, totalEps: 12, status: 'watching',
      prevStatus: null, startedAt: null, finishedAt: null, updatedAt: 10, lastWatchedAt: 2, ...changes },
    multi: true,
  }
}

function render(rows: SeasonRow[]) {
  const noop = () => undefined
  const counts = { watching: 0, wish: 0, done: 0, dropped: 0 }
  for (const { season } of rows) counts[season.status]++
  return renderToStaticMarkup(<LibraryOverview rows={rows} counts={counts} active="watching" onFilter={noop}
    onOpen={noop} onWeekly={noop} onHistory={noop} onSearch={noop} onImport={noop} />)
}

describe('番库概览', () => {
  it('统计作品与分季时不混算，同一作品保留不同季的有效位置，不拿编辑时间给它们排序', () => {
    const html = render([
      row('过期位置', { resume: { episode: 3, seconds: 66 }, resumeAt: 90, updatedAt: 100 }),
      row('分段续看', { resume: { episode: 4, seconds: 72 }, resumeAt: 6 }),
      row('追到这里', { lastWatchedAt: 4 }),
      row('已弃', { status: 'dropped', lastWatchedAt: 80 }),
      row('未看', { watchedEps: 0, lastWatchedAt: 50 }),
    ])
    expect(html).toContain('1 部作品 · 5 条分季记录')
    expect(html).toContain('分段续看 第 4 集 · 1:12')
    expect(html).toContain('过期位置 已看 3 / 8 集')
    expect(html.indexOf('分段续看')).toBeLessThan(html.indexOf('追到这里'))
    expect(html.indexOf('追到这里')).toBeLessThan(html.indexOf('过期位置'))
    expect(html).not.toMatch(/已弃|未看|1:06/)
  })

  it('空库只提供起步操作；未知总量不造进度，番外剧场版按一部计', () => {
    expect(render([])).toContain('搜索作品')
    expect(render([])).not.toContain('最近在追')
    const html = render([row('待更新', { totalEps: null, airedEps: null }), row('剧场版', { kind: 'extra', watchedEps: 1 })])
    expect(html).toContain('待更新 已看 3 集')
    expect(html).toContain('剧场版 已观看')
    expect(html).not.toContain('1 / 8')
  })
})
