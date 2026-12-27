import 'fake-indexeddb/auto'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ProgressLog } from '@/types'
import HistorySheet from './HistorySheet'

// Node 静态渲染不订阅 Dexie；只替换读库边界，保留实际的筛选、分组和回顾计算。
const tables = vi.hoisted(() => ({
  works: { toArray: () => [{ id: 'w', title: '山海列车', coverUrl: 'https://private.invalid/cover' }] },
  seasons: { toArray: () => [
    { id: 'a', workId: 'w', label: '第一季' },
    { id: 'b', workId: 'w', label: '第二季' },
  ] },
  logs: { toArray: vi.fn<() => ProgressLog[] | undefined>() },
}))
vi.mock('@/db', () => ({ db: tables }))
vi.mock('@/lib/useLive', () => ({ useLive: (read: () => unknown) => read() }))

const at = new Date(2025, 10, 20, 18, 30).getTime()
const log: ProgressLog = { id: '1', at, seasonId: 'a', fromEp: 0, toEp: 3, source: 'tap' }

function render(logs?: ProgressLog[], props: { initialSeasonId?: string; initialReview?: boolean } = {}) {
  tables.logs.toArray.mockReturnValue(logs)
  return renderToStaticMarkup(<HistorySheet {...props} onClose={vi.fn()} onOpenSeason={vi.fn()} onToast={vi.fn()} />)
}

describe('观看记录面板', () => {
  it('读取中不显示空库或零统计；空记录可补记，单季入口不展示其他季的条目', () => {
    const loading = render()
    expect(loading).toContain('正在读取观看记录')
    expect(loading).not.toMatch(/还没有观看记录|本月看了/)
    expect(render([])).toContain('补记以前看的')
    const scoped = render([log], { initialSeasonId: 'b' })
    expect(scoped).toContain('本季还没有观看记录')
    expect(scoped).not.toContain('山海列车')
  })

  it('日期编辑与打开作品是同级按钮；保留季名、来源、补记时间和日月年精度', () => {
    const html = render([
      { ...log, id: '2', watchedAt: new Date(2025, 9, 1, 12).getTime(), datePrecision: 'month', source: 'backfill' },
      { ...log, id: '3', seasonId: 'b', watchedAt: new Date(2024, 0, 1, 12).getTime(), datePrecision: 'year', source: 'import' },
      log,
    ])
    expect(Array.from(html.matchAll(/<time dateTime="([^"]+)"/gi), m => m[1])).toEqual(['2025-11-20', '2025-10', '2024'])
    expect(html.match(/<button class="hist-time"[^>]*aria-label="修改观看日期[^>]*>.*?<\/button><button class="hist-entry"/g)).toHaveLength(3)
    expect(html).toContain('第一季')
    expect(html).toContain('第二季')
    expect(html).toContain('记于 18:30')
    expect(html).toContain('导入')
    expect(html).not.toContain('private.invalid')
  })

  it('按观看日期排序后分页，不把被截断的分组当成完整的当日净增', () => {
    const logs = Array.from({ length: 61 }, (_, i) => ({
      ...log, id: String(i), at: at + i, fromEp: i, toEp: i + 1,
    }))
    const html = render(logs)
    expect(html.match(/class="hist-entry"/g)).toHaveLength(60)
    expect(html).toContain('60 → 61 集')
    expect(html).not.toContain('>0 → 1 集<')
    expect(html).toContain('已显示 60 条')
    expect(html).not.toContain('hist-gained')
    expect(html).toContain('再显示 1 条')
  })

  it('保留回顾直达、视图按钮选中语义和三个回顾区间', () => {
    const html = render([log], { initialReview: true })
    expect(html).toMatch(/<button class="hist-tab on" aria-pressed="true"><span>回顾<\/span><\/button>/)
    expect(html.match(/class="rv-card"/g)).toHaveLength(3)
    expect(html).not.toContain('hist-entry')
  })
})
