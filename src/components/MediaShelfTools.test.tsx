import 'fake-indexeddb/auto'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultShelfView, type ShelfView } from '@/lib/mediaShelfFilter'
import { draftRecord } from '@/lib/mediaStore'
import MediaShelfPanel from './MediaShelfPanel'
import MediaShelfTools from './MediaShelfTools'

vi.mock('react-dom', () => ({ createPortal: (children: ReactNode) => children }))
afterEach(() => { vi.unstubAllGlobals() })

const book = { ...draftRecord('novel', '北方港口'), author: '远山', updatedAt: 1 }
const film = { ...draftRecord('movie', '灯塔'), updatedAt: 2 }
const removed = { ...draftRecord('manga', '群星'), deletedAt: 3 }

function render(patch: Partial<ShelfView> = {}, records = [book, film, removed]) {
  return renderToStaticMarkup(<MediaShelfTools view={{ ...defaultShelfView, ...patch }} records={records} onChange={vi.fn()}>
    {row => <button key={row.id} className="ms-summary">{row.title}</button>}
  </MediaShelfTools>)
}

describe('书架收藏工具', () => {
  it('initialKind 只初始化查找分类；不传时默认为电影，传入记录时优先展示该记录', () => {
    vi.stubGlobal('document', { body: {} })
    const html = renderToStaticMarkup(<MediaShelfPanel initialKind="novel" initial={null} close={vi.fn()}/>)
    expect(html).toContain('placeholder="搜索小说标题"')
    expect(html).toContain('aria-label="作品标题"')
    expect(html).toContain('class="ms-library"')
    expect(html).toMatch(/<option[^>]*selected=""[^>]*>全部分类<\/option>/)
    expect(renderToStaticMarkup(<MediaShelfPanel close={vi.fn()}/>)).toContain('placeholder="搜索电影标题"')
    const detail = renderToStaticMarkup(<MediaShelfPanel initialKind="novel" initial={film} close={vi.fn()}/>)
    expect(detail).toContain('灯塔')
    expect(detail).toContain('观看位置')
  })

  it('检索、分类、状态和排序可独立定位，清筛仅在修改后出现，数量按当前范围统计', () => {
    const html = render()
    for (const label of ['搜索本机收藏', '筛选收藏分类', '筛选收藏状态', '收藏排序']) {
      expect(html).toContain(`aria-label="${label}"`)
    }
    expect(html).not.toContain('<form')
    expect(html).not.toContain('清空筛选')
    expect(html).not.toContain('群星')
    expect(render({ sort: 'title' })).toContain('清空筛选')
    const filtered = render({ query: '远山', kind: 'novel', status: 'unstarted' })
    expect(filtered).toContain('· 1 / 2')
    expect(filtered).toContain('北方港口')
    expect(filtered).not.toContain('灯塔')
    expect(filtered).toContain('清空筛选')
  })

  it('区分空书架、空回收区、分类为空与条件无匹配，移除范围有返回入口', () => {
    expect(render({}, [removed])).toContain('书架还是空的')
    expect(render({ trash: true }, [book])).toContain('没有移除的作品')
    expect(render({ kind: 'variety' })).toContain('查看全部分类')
    expect(render({ status: 'completed' })).toContain('没有符合条件的收藏')
    const trash = render({ trash: true, query: '北方' })
    expect(trash).toContain('没有符合条件的已移除作品')
    expect(trash).toContain('返回收藏')
    expect(trash).toContain('清空筛选')
    expect(render({ trash: true })).toContain('群星')
  })

  it('本机与查找区使用不同的键盘提示，筛选数量按当前范围播报', () => {
    vi.stubGlobal('document', { body: {} })
    const panel = renderToStaticMarkup(<MediaShelfPanel close={vi.fn()}/>)
    expect(panel).toMatch(/<input[^>]*aria-label="作品标题"[^>]*enterkeyhint="search"/i)
    expect(panel).toMatch(/<input[^>]*enterkeyhint="done"[^>]*aria-label="搜索本机收藏"/i)
    expect(render()).toContain('共 2 条')
    expect(render({ query: '远山' })).toContain('匹配 1 条，共 2 条')
    expect(render({ trash: true, query: '灯塔' })).toContain('匹配 0 条，共 1 条')
    expect(render({ status: 'completed' })).toContain('试试其他状态')
    expect(render({ query: '未知 2024' })).toContain('空格组合')
  })

  it('长列表只挂载当前页的卡片，末页可回退', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ ...book, id: `book${i}`, updatedAt: i + 1 }))
    expect(render({}, rows).match(/class="ms-summary"/g)).toHaveLength(24)
    const last = render({ page: 2 }, rows)
    expect(last.match(/class="ms-summary"/g)).toHaveLength(1)
    expect(last).toContain('上一页')
    expect(last).toContain('2 / 2')
  })
})
