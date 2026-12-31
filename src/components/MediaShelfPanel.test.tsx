import 'fake-indexeddb/auto'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { blankPosition } from '@/lib/mediaShelf'
import { draftRecord, saveRecord } from '@/lib/mediaStore'
import { jinjiangBook } from '@/lib/jinjiang'
import MediaShelfPanel, { saveShelfDraft } from './MediaShelfPanel'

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

describe('手动添加入口', () => {
  it.each(['movie', 'series', 'documentary', 'variety', 'novel', 'manga'] as const)('%s 直达全新可填写进度的编辑器，不挂载搜索页', kind => {
    const html = renderToStaticMarkup(<MediaShelfPanel manual initialKind={kind} initialQuery="海岸车站（２０２４）" close={vi.fn()}/>)
    expect(html).toContain('class="ms-editor" data-fresh="true"')
    expect(html).toContain(`data-kind="${kind}"`)
    expect(html).toMatch(/作品名<input[^>]*value="海岸车站"/)
    expect(html).toMatch(/年份<input[^>]*value="2024"/)
    expect(html).toContain(kind === 'novel' || kind === 'manga' ? '页码' : '已播放秒数')
    expect(html).toContain('确认收藏')
    expect(html).toContain('返回书架')
    expect(html).not.toContain('ms-find')
    expect(html).not.toContain('手动添加')
  })

  it('按阅读分类解析作者，不拆书名号内的年份', () => {
    const html = renderToStaticMarkup(<MediaShelfPanel manual initialKind="novel" initialQuery="《海岸 2023》 2024 作者：云间" close={vi.fn()}/>)
    expect(html).toMatch(/作品名<input[^>]*value="海岸 2023"/)
    expect(html).toMatch(/年份<input[^>]*value="2024"/)
    expect(html).toMatch(/作者 \/ 笔名<input[^>]*value="云间"/)
  })

  it('默认仍进分类搜索；没有分类时 manual 也不能猜测类型建档', () => {
    for (const props of [{ initialKind: 'series' }, { manual: true }] as const) {
      const html = renderToStaticMarkup(<MediaShelfPanel {...props} close={vi.fn()}/>)
      expect(html).toContain('class="ms-find"')
      expect(html).toContain('手动添加')
      expect(html).not.toContain('class="ms-editor"')
    }
  })

  it('已有记录优先，不让手动入口的类型和关键词串入详情', () => {
    const prior = { ...draftRecord('movie', '现有电影'), updatedAt: 1 }
    const html = renderToStaticMarkup(<MediaShelfPanel manual initialKind="novel" initialQuery="新书" initial={prior} close={vi.fn()}/>)
    expect(html).toContain('现有电影')
    expect(html).toContain('保存进度')
    expect(html).toContain('返回上一页')
    expect(html).not.toContain('新书')
    expect(html).not.toContain('确认收藏')
  })
})

describe('面板新建保存事务', () => {
  beforeEach(async () => {
    await db.mediaShelf.clear()
    await db.recordEvents.clear()
  })

  it('首条足迹从空白位置开始；未开始的不造足迹，直接完成也算一条', async () => {
    const draft = draftRecord('novel', '海岸车站')
    const position = { ...draft.position, number: 32, page: 175 }
    await saveShelfDraft({ ...draft, position })
    const row = await db.mediaShelf.get(draft.id)
    expect(row?.position).toEqual(position)
    await saveShelfDraft(draftRecord('movie', '空白收藏'))
    expect(await db.recordEvents.toArray()).toEqual([expect.objectContaining({
      recordId: draft.id, before: blankPosition('novel'), after: position, occurredAt: row?.progressAt,
    })])
    const finished = draftRecord('movie', '已看完')
    finished.position.done = true
    await saveShelfDraft(finished)
    expect(await db.recordEvents.where('recordId').equals(finished.id).count()).toBe(1)
  })

  it('并发添加同一手动版本只保存一次，另一份返回已有记录，不覆盖进度', async () => {
    const first = draftRecord('series', '车站 A')
    const second = draftRecord('series', '车站ａ')
    const results = await Promise.all([first, second].map((draft, index) => {
      Object.assign(draft.position, { number: index + 1, seconds: 125 })
      return saveShelfDraft(draft)
    }))
    const rows = await db.mediaShelf.toArray()
    expect(rows).toHaveLength(1)
    expect(results).toContainEqual({ saved: rows[0] })
    expect(results).toContainEqual({ duplicates: rows })
    expect(await db.recordEvents.toArray()).toEqual([expect.objectContaining({ recordId: rows[0].id, after: rows[0].position })])
  })

  it('相同资料的多个书号分别列出，填了书号则只认同源同版；不向任何已有记录写草稿进度', async () => {
    const book = (id: string) => ({ ...draftRecord('novel', '旧名'), ...jinjiangBook(id)! })
    const a = await saveRecord(book('101'))
    const b = await saveRecord(book('102'))
    const draft = draftRecord('novel', '旧名')
    draft.position.number = 8
    const result = await saveShelfDraft(draft)
    expect(result).toEqual({ duplicates: expect.arrayContaining([a, b]) })
    expect(await saveShelfDraft({ ...draft, ...jinjiangBook('102'), title: '新名' })).toEqual({ duplicates: [b] })
    expect(await db.mediaShelf.count()).toBe(2)
    expect(await db.mediaShelf.get(b.id)).toEqual(b)
    expect(await db.recordEvents.count()).toBe(0)
    await saveShelfDraft({ ...draft, edition: '修订版' })
    expect(await db.recordEvents.toArray()).toEqual([expect.objectContaining({ recordId: draft.id })])
  })

  it('足迹写入失败时，收藏也回滚', async () => {
    const draft = draftRecord('movie', '回滚样本')
    Object.assign(draft.position, { seconds: 12 })
    const write = vi.spyOn(db.recordEvents, 'add').mockRejectedValueOnce(new Error('足迹写入失败'))
    try {
      await expect(saveShelfDraft(draft)).rejects.toThrow('足迹写入失败')
      expect(await db.mediaShelf.get(draft.id)).toBeUndefined()
      expect(await db.recordEvents.count()).toBe(0)
    } finally { write.mockRestore() }
  })
})
