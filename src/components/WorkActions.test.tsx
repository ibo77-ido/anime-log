import 'fake-indexeddb/auto'
import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PersonalPlan } from '@/lib/r7'
import { useLive } from '@/lib/useLive'
import { setPlan } from '@/lib/workConnections'
import { PlanEditor } from './WorkActions'

vi.mock('@/lib/useLive', () => ({ useLive: vi.fn() }))
vi.mock('@/lib/workConnections', () => ({ setPlan: vi.fn() }))

const target = 'record:novel'
const tomorrow = '2027-01-01'
const plan: PersonalPlan = { id: 'a', target, day: tomorrow, updatedAt: 1 }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-30T16:05:00Z'))
  vi.mocked(useLive).mockReturnValue([])
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

type Button = Omit<ComponentProps<'button'>, 'onClick'> & { onClick: () => void }

function buttons(tree: ReactNode): Button[] {
  return Children.toArray(tree).flatMap(child => {
    if (!isValidElement<Button>(child)) return []
    return child.type === 'button' ? [child.props] : buttons(child.props.children)
  })
}

function text(tree: ReactNode): string {
  return Children.toArray(tree).map(child => isValidElement<{ children?: ReactNode }>(child) ? text(child.props.children) : child).join('')
}

// 与周历测试一样，在 Node 的每轮 React 渲染中点击一个真实按钮，只模拟读写边界。
function render(clicks: string[] = [], day?: string) {
  const onCalendar = vi.fn()
  const onClose = vi.fn()
  let list: Button[] = []
  let step = 0
  function button(name: string) {
    const matches = list.filter(b => (b['aria-label'] ?? text(b.children)).startsWith(name))
    expect(matches, name).toHaveLength(1)
    return matches[0]
  }
  function Scenario() {
    const tree = PlanEditor({ target, day, title: '旧译本', onClose, onCalendar })
    list = buttons(tree)
    if (step < clicks.length) {
      const next = button(clicks[step++])
      expect(next.disabled).not.toBe(true)
      next.onClick()
    }
    return tree
  }
  const html = renderToStaticMarkup(<Scenario />)
  expect(step).toBe(clicks.length)
  return { html, button, onCalendar, onClose }
}

it('默认北京今天；保留旧弹窗、原生日期和明确加入入口', () => {
  const { html, button } = render()
  expect(html).toContain('我的计划')
  expect(html).toContain('计划日期 · 北京时间')
  expect(html).toMatch(/type="date"[^>]+value="2026-12-31"/)
  expect(button('今天 · 周四')['aria-pressed']).toBe(true)
  expect(text(button('明天').children)).toContain(tomorrow)
  expect(setPlan).not.toHaveBeenCalled()
  button('加入日程').onClick()
  expect(setPlan).toHaveBeenCalledExactlyOnceWith(target, '2026-12-31', false)
})

it('日程传入日期优先；快选仅换日期，跨年周末需再确认才写入', () => {
  expect(render([], '2026-11-30').html).toContain('value="2026-11-30"')
  const { html, button, onCalendar } = render(['明天', '本周末'], '2026-11-30')
  expect(html).toContain('value="2027-01-02"')
  expect(button('本周末 · 周六')['aria-pressed']).toBe(true)
  expect(button('明天')['aria-pressed']).toBe(false)
  expect(setPlan).not.toHaveBeenCalled()
  expect(onCalendar).not.toHaveBeenCalled()
  button('加入日程').onClick()
  expect(setPlan).toHaveBeenCalledExactlyOnceWith(target, '2027-01-02', false)
})

it('同日多条仅显示一天，过滤已删日期；已有计划可直达日程或先选中再查看', () => {
  vi.mocked(useLive).mockReturnValue([plan, { ...plan, id: 'b' }, { ...plan, id: 'c', day: '2026-11-01', deletedAt: 1 }])
  const other = render()
  expect(other.html).toContain('已有 1 天计划')
  expect(other.html).not.toContain('2026-11-01')
  expect(text(other.button('明天').children)).toContain('已安排')
  other.button(`查看 ${tomorrow} 的日程`).onClick()
  expect(other.onCalendar).toHaveBeenCalledExactlyOnceWith(tomorrow)
  const picked = render([tomorrow])
  expect(picked.html).toContain('<details open')
  expect(picked.html).not.toContain('加入日程')
  picked.button('查看日程').onClick()
  expect(picked.onCalendar).toHaveBeenCalledExactlyOnceWith(tomorrow)
  expect(setPlan).not.toHaveBeenCalled()
})

it('取消须单独确认，保留、关闭或换到另一已有日期都不会误取消', () => {
  vi.mocked(useLive).mockReturnValue([plan, { ...plan, id: 'b', day: '2027-01-02' }])
  const cancel = '取消这天的计划'
  const pending = render([cancel], tomorrow)
  expect(pending.html).toContain(`确定取消 ${tomorrow} 的计划？`)
  pending.button('关闭计划').onClick()
  expect(pending.onClose).toHaveBeenCalledOnce()
  expect(render(['明天', cancel, '保留计划']).html).not.toContain('确认取消')
  expect(render(['明天', cancel, '本周末']).html).not.toContain('确认取消')
  expect(setPlan).not.toHaveBeenCalled()
  render(['明天', cancel, '确认取消'])
  expect(setPlan).toHaveBeenCalledExactlyOnceWith(target, tomorrow, true)
})

it('读取中不允许写入；空日期和非法日期不能加入或跳转', () => {
  for (const day of ['', '2027-02-29']) {
    const { button } = render([], day)
    expect(button('加入日程').disabled).toBe(true)
    expect(button('查看日程').disabled).toBe(true)
  }
  vi.mocked(useLive).mockReturnValue(undefined)
  expect(render().button('加入日程').disabled).toBe(true)
  expect(setPlan).not.toHaveBeenCalled()
})
