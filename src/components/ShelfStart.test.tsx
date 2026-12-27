import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { blankPosition, type ShelfRecord } from '@/lib/mediaShelf'
import ShelfStart, { shelfSummary } from './ShelfStart'

function entry(id: string, updatedAt: number, patch: Partial<ShelfRecord> = {}): ShelfRecord {
  return {
    id, updatedAt, kind: 'novel', title: '小城', year: '', author: '', edition: id, region: '',
    sourceRef: '', links: [], linksAt: 0, deletedAt: 0, restoredAt: 0, progressAt: 0,
    position: blankPosition('novel'), ...patch,
  }
}

describe('空番库与纯书架首页', () => {
  it('保留同名不同版，按有效位置计数，不把已完成、已移除和仅改链接计入进行中', () => {
    const records = [
      entry('初版', 1, { position: { unit: '章', number: 0, volume: '', chapter: '', part: '', page: 4, done: false } }),
      entry('修订版', 2, { position: { ...blankPosition('novel'), done: true, number: 17 } }),
      entry('合订本', 3, { linksAt: 8 }), entry('已删除', 4, { deletedAt: 7, restoredAt: 7 }),
      entry('恢复版', 5, { deletedAt: 1, restoredAt: 9 }), entry('精装本', 6),
    ]
    const summary = shelfSummary(records)
    expect(summary).toMatchObject({ total: 5, underway: 1, done: 1 })
    expect(summary?.recent.map(r => r.id)).toEqual(['恢复版', '合订本', '精装本', '修订版'])
    expect(records[0].id).toBe('初版')
    expect(shelfSummary([records[3]])).toBeNull()
  })

  it('试用前只显示说明入口，主动关闭后隐藏提示，恢复和追番入口保持可用', () => {
    const props = { onChoose: vi.fn(), onRestore: vi.fn(), onExample: vi.fn(), compact: true }
    const html = renderToStaticMarkup(<ShelfStart {...props} mode="new" />)
    expect(html.match(/了解试用：/g)).toHaveLength(6)
    expect(html).not.toContain('开启并查找')
    const hidden = renderToStaticMarkup(<ShelfStart {...props} mode="hidden" />)
    expect(hidden).not.toContain('影视与阅读')
    expect(hidden).toContain('从备份恢复')
    expect(hidden).toContain('试试搜')
    expect(props.onChoose).not.toHaveBeenCalled()
  })

  it('窄屏显示最近版本，宽屏交给右侧概览，首页不渲染来源地址', () => {
    const home = { ...shelfSummary([entry('大字版', 4, { links: [{ url: 'https://www.qidian.com/book/19/', level: 'work', label: '起点中文网' }] })])!, open: vi.fn() }
    const show = (compact: boolean) => renderToStaticMarkup(<ShelfStart compact={compact} home={home} mode="enabled" onChoose={vi.fn()} onExample={vi.fn()} />)
    expect(show(true)).toContain('大字版')
    expect(show(true)).not.toContain('qidian.com')
    expect(show(false)).not.toContain('大字版')
    expect(show(false)).toContain('查找小说')
  })
})
