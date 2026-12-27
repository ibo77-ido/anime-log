import 'fake-indexeddb/auto'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftRecord } from '@/lib/mediaStore'
import MediaShelfPanel from './MediaShelfPanel'

vi.mock('react-dom', () => ({ createPortal: (children: ReactNode) => children }))
beforeEach(() => { vi.stubGlobal('document', { body: {} }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('书架收录和作品详情', () => {
  it('首次收录只要求作品名，允许不填阅读位置，保存前不展示版本工具', () => {
    const tools = vi.fn()
    const html = renderToStaticMarkup(<MediaShelfPanel initial={draftRecord('novel', '')} close={vi.fn()} tools={tools}/>)
    expect(html).toMatch(/作品名<input[^>]*required=""/)
    expect(html.match(/required=""/g)).toHaveLength(1)
    expect(html).toContain('阅读位置')
    expect(html).toContain('选填')
    expect(html).toContain('确认收藏')
    expect(html).not.toContain('保存进度')
    expect(tools).not.toHaveBeenCalled()
  })

  it('详情先给出当前进度和保存操作，再展示关联工具；秒数换算为分秒但不改变输入单位', () => {
    const row = draftRecord('series', '海岸车站')
    row.updatedAt = 1
    Object.assign(row.position, { number: 3, seconds: 125 })
    const html = renderToStaticMarkup(<MediaShelfPanel initial={row} close={vi.fn()} tools={() => <button>关系网</button>}/>)
    expect(html).toContain('第3集 · 2:05')
    expect(html).toMatch(/已播放秒数<\/label><small>2:05<\/small>/)
    expect(html).toMatch(/type="number"[^>]*value="125"/)
    expect(html).toMatch(/保存进度[\s\S]*关系网/)
    expect(html).not.toContain('确认收藏')
  })
})
