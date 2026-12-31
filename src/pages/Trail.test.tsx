import 'fake-indexeddb/auto'
import { Children, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { draftRecord } from '@/lib/mediaStore'
import { buildTrail } from '@/lib/trail'
import { backfillTrail } from '@/lib/trailStore'
import type { Position } from '@/lib/mediaShelf'
import type { SeasonRow } from '@/types'
import { TrailEditor } from './Trail'

vi.mock('@/lib/trailStore', () => ({ backfillTrail: vi.fn() }))
beforeEach(() => { vi.clearAllMocks() })

const row: SeasonRow = {
  work: { id: 'w', title: '渡口', aliases: ['Ferry'], titleOriginal: null, type: 'tv', coverSeed: 'a', coverUrl: null,
    bgmId: null, biliSeasonId: null, yearSeason: null, updatedAt: 1, createdAt: 1, deletedAt: null, pinned: false },
  season: { id: 'one', workId: 'w', order: 1, label: '第一季', watchedEps: 1, airedEps: 8, totalEps: 12, status: 'watching',
    prevStatus: null, startedAt: null, finishedAt: null, updatedAt: 1, lastWatchedAt: null },
  multi: true,
}
const other = { ...row, season: { ...row.season, id: 'two', label: '第二季', order: 2, watchedEps: 3, sourceYear: '2025' } }
const rows = [row, other]
const book = { ...draftRecord('novel', '渡口'), id: 'two', edition: '精装版' }
const entries = buildTrail(rows, [], { deleted: [], trash: [], events: [], logs: [
  { id: 'l', source: 'tap', at: new Date(2025, 9, 3).getTime(), seasonId: 'two', fromEp: 2, toEp: 3 },
] }, false).entries

type Control = {
  children?: ReactNode; type?: string; className?: string; position?: Position; quick?: boolean
  ref?: { current: unknown }; onClick?: () => void; onChange?: (value: unknown) => void; onKeyDown?: (event: unknown) => void
}
// 与周历测试一样，按轮触发真实控件回调。焦点只检查调用，不在 Node 模拟浏览器布局。
function controls(tree: ReactNode) {
  const nodes: ReactElement<Control>[] = []
  function visit(children: ReactNode) {
    Children.forEach(children, child => {
      if (!isValidElement<Control>(child)) return
      nodes.push(child)
      visit(child.props.children)
    })
  }
  visit(tree)
  const choices = nodes.filter(n => n.props.className === 'trail-choice')
  const field = (type: string) => nodes.find(n => type === 'select' ? n.type === 'select' : n.type === 'input' && n.props.type === type)!.props
  return {
    choose: (index: number) => choices[index].props.onClick!(),
    click: (name: string) => nodes.find(n => n.type === 'button' && Children.toArray(n.props.children).includes(name))!.props.onClick!(),
    change: (type: string, value: string) => field(type).onChange!({ target: { value } }),
    animeDate: (value: string) => nodes.find(n => n.props.quick)!.props.onChange!(value),
    position: (number: number) => {
      const props = nodes.find(n => n.props.position)!.props
      props.onChange!({ ...props.position, number })
    },
    press: (key: string, isComposing = false) => {
      const input = { focus: vi.fn() }, buttons = choices.map(() => ({ focus: vi.fn() }))
      field('search').ref!.current = input
      nodes.find(n => n.props.className === 'trail-search')!.props.onKeyDown!({ key, target: input,
        currentTarget: { querySelectorAll: () => buttons }, nativeEvent: { isComposing }, preventDefault: vi.fn(), stopPropagation: vi.fn() })
      return buttons
    },
  }
}

type Step = (ui: ReturnType<typeof controls>) => void
function render(steps: Step[], overrides: Partial<ComponentProps<typeof TrailEditor>> = {}) {
  const props: ComponentProps<typeof TrailEditor> = { edit: { kind: 'add' }, rows, shelf: [book], category: 'all', entries,
    onCancel: vi.fn(), onSaved: vi.fn(), onHistory: vi.fn(), ...overrides }
  let i = 0
  function Scenario() {
    const tree = TrailEditor(props)
    if (i < steps.length) steps[i++](controls(tree))
    return tree
  }
  const html = renderToStaticMarkup(<Scenario />)
  expect(i).toBe(steps.length)
  return { html, props }
}

const recent: Step = ui => ui.choose(0)
const fill: Step = ui => ui.change('number', '7')
const search = (text: string): Step => ui => ui.change('search', text)
const click = (name: string): Step => ui => ui.click(name)

describe('补记足迹', () => {
  it('最近记录点选精确季，预览当前位置，保留全部原选项和本季历史，未确认不写入', () => {
    const start = render([]).html
    expect(start).toContain('最近记录')
    expect(start).toContain('第二季 · 2025')
    expect(start).toContain('已看 3 集')
    expect(start.match(/<option /g)).toHaveLength(4)
    expect(start).not.toContain('trail-preview')
    const { html, props } = render([recent, click('打开本季历史与批量补记')])
    expect(html).toContain('value="season:two" selected')
    expect(html).not.toContain('trail-choice')
    expect(props.onHistory).toHaveBeenCalledExactlyOnceWith('two')
    expect(backfillTrail).not.toHaveBeenCalled()
  })

  it('键盘可到首尾选项，不替用户猜同名目标，输入法确认不选中，唯一结果回车只选不记', () => {
    const ambiguous = render([search('渡口'), ui => {
      expect(ui.press('ArrowDown')[0].focus).toHaveBeenCalledOnce()
      expect(ui.press('ArrowUp')[2].focus).toHaveBeenCalledOnce()
      ui.press('Enter')
    }])
    expect(ambiguous.html).not.toContain('trail-preview')
    const find = search('ＦＥＲＲＹ 第二季')
    expect(render([find, ui => ui.press('Enter', true)]).html).not.toContain('trail-preview')
    expect(render([find, ui => ui.press('Enter')]).html).toContain('value="season:two" selected')
    expect(backfillTrail).not.toHaveBeenCalled()
  })

  it('改查无结果、清搜索、重选本季和返回继续均保留季、集数及发生日期', () => {
    const draft: Step[] = [recent, fill, ui => ui.animeDate('2025-08'), search('未收藏')]
    const missing = render(draft).html
    expect(missing).toContain('没有匹配的收藏')
    expect(missing).toContain('value="season:two" selected')
    expect(missing).toContain('value="7"')
    const { html, props } = render([...draft, ui => ui.press('Escape'), search('第二季'), recent, click('返回足迹'), click('继续编辑')])
    expect(html).toContain('value="7"')
    expect(html).toContain('value="2025-08"')
    expect(props.onCancel).not.toHaveBeenCalled()
    expect(backfillTrail).not.toHaveBeenCalled()
  })

  it('不同目标须确认丢弃旧进度，取消改选不丢草稿，不串到同 ID 的书架版本', () => {
    const change = [recent, fill, search('精装版'), recent]
    const prompt = render(change).html
    expect(prompt).toContain('放弃并改选')
    expect(prompt).toContain('value="season:two" selected')
    expect(render([...change, click('继续编辑')]).html).toContain('value="7"')
    const switched = render([...change, click('放弃并改选')]).html
    expect(switched).toContain('value="record:two" selected')
    expect(switched).not.toContain('value="7"')
    expect(backfillTrail).not.toHaveBeenCalled()
  })

  it('完全同名且尾号相同时，预览和改选确认分别显示各自编号', () => {
    const a = { ...book, id: 'a-123456' }, b = { ...book, id: 'b-123456' }
    const { html } = render([ui => ui.change('select', `record:${a.id}`), ui => ui.position(4),
      ui => ui.change('select', `record:${b.id}`)], { shelf: [a, b] })
    expect(html).toContain('改选「渡口 · 小说 · 精装版 · b-123456」')
    expect(html).toContain('<b>渡口 · 小说 · 精装版 · a-123456</b>')
    expect(backfillTrail).not.toHaveBeenCalled()
  })

  it('切换到同 ID 的书架版本时独立留稿，换回原季恢复集数和日期', () => {
    const change: Step[] = [recent, fill, ui => ui.animeDate('2025-08'), search('精装版'), recent, click('保留草稿并改选')]
    const switched = render(change).html
    expect(switched).toContain('value="record:two" selected')
    expect(switched).not.toContain('value="7"')
    const restored = render([...change, ui => ui.position(9), ui => ui.change('date', '2025-08-03'), search('第二季'), recent, click('保留草稿并改选')])
    expect(restored.html).toContain('value="season:two" selected')
    expect(restored.html).toContain('value="7"')
    expect(restored.html).toContain('value="2025-08"')
    expect(restored.html).not.toContain('value="9"')
    expect(render([...change, click('返回足迹')]).html).toContain('放弃更改')
    expect(backfillTrail).not.toHaveBeenCalled()
  })

  it('完全同名且尾号相同时，切到另一项仍显示各自完整编号', () => {
    const a = { ...book, id: 'a-123456' }, b = { ...book, id: 'b-123456' }
    const steps: Step[] = [ui => ui.change('select', `record:${a.id}`), ui => ui.position(4), ui => ui.change('select', `record:${b.id}`), click('保留草稿并改选')]
    expect(render(steps, { shelf: [a, b] }).html).toContain('<b>渡口 · 小说 · 精装版 · b-123456</b>')
    expect(render([...steps, ui => ui.change('select', `record:${a.id}`)], { shelf: [a, b] }).html)
      .toContain('<b>渡口 · 小说 · 精装版 · a-123456</b>')
    expect(backfillTrail).not.toHaveBeenCalled()
  })

  it('原下拉的书架位置输入不随过滤丢失，确认补记仅提交当前版本一次', () => {
    const draft: Step[] = [ui => ui.change('select', 'record:two'), ui => ui.change('date', '2025-08-03'), ui => ui.position(9), search('第一季')]
    expect(render([...draft, click('取消'), click('继续编辑')]).html).toContain('value="9"')
    expect(backfillTrail).not.toHaveBeenCalled()
    render([...draft, ui => ui.press('Escape'), click('确认补记')])
    expect(backfillTrail).toHaveBeenCalledExactlyOnceWith({ kind: 'shelf', row: book }, '2025-08-03', { ...book.position, number: 9 })
  })

  it('无收藏时不显示假候选，动画范围不混入书架；原本季补记保持锁定及离开保护', () => {
    const empty = render([], { rows: [], shelf: [] }).html
    expect(empty).toContain('暂无可补记的收藏')
    expect(empty).not.toContain('trail-choice')
    expect(render([], { shelf: [] }).html).not.toContain('精装版')
    const { html, props } = render([fill, click('返回足迹'), click('放弃更改')], { edit: { kind: 'add', target: { kind: 'anime', row } } })
    expect(html).not.toContain('查找收藏')
    expect(html).not.toContain('原季或版本')
    expect(props.onCancel).toHaveBeenCalledOnce()
    expect(backfillTrail).not.toHaveBeenCalled()
  })
})
