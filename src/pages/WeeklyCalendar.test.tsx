import 'fake-indexeddb/auto'
import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BILI_TIMELINE_CACHE, type BiliEvent } from '@/lib/updateCalendar'
import type { SeasonRow } from '@/types'
import WeeklyCalendar from './WeeklyCalendar'

vi.mock('@/components/WatchPlanner', () => ({ default: () => null }))

const now = Date.parse('2026-12-23T12:00:00+08:00') // 北京时间周三
const row: SeasonRow = {
  work: { id: 'w', title: '追更作品', aliases: [], titleOriginal: null, type: 'tv', coverSeed: 'a', coverUrl: null,
    bgmId: null, biliSeasonId: null, yearSeason: null, updatedAt: now, createdAt: now, deletedAt: null, pinned: true },
  season: { id: 's', workId: 'w', order: 1, label: '第一季', watchedEps: 1, airedEps: 6, totalEps: 12, status: 'watching',
    prevStatus: null, startedAt: null, finishedAt: null, updatedAt: now, lastWatchedAt: null, source: 'bili', sourceId: 80 },
  multi: false,
}
const aired: BiliEvent = {
  key: 'first', seasonId: 80, episodeId: 5, title: row.work.title, date: '2026-12-23', time: '10:00',
  at: Date.parse('2026-12-23T10:00:00+08:00'), episode: '第 5 集：剧情揭秘', published: true,
  delayed: false, cover: null, delayReason: '',
}
const upcoming: BiliEvent = { ...aired, key: 'next', date: '2026-12-25', at: Date.parse('2026-12-25T10:00:00+08:00'),
  episodeId: 7, episode: '第 7 集', published: false }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubGlobal('window', { setTimeout })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

type Button = Omit<ComponentProps<'button'>, 'onClick'> & { onClick: () => void }

function visibleButtons(tree: ReactNode): Button[] {
  return Children.toArray(tree).flatMap(child => {
    if (!isValidElement<Button>(child) || child.type === 'dialog') return []
    return child.type === 'button' ? [child.props] : visibleButtons(child.props.children)
  })
}

// Node 环境下由 React 服务端渲染管理状态，每轮调用一个真实按钮回调，下一轮读取更新后的页面。
function renderWeek(clicks: RegExp[] = [], items = [aired], rows = [row]) {
  const cache = JSON.stringify({ fetchedAt: now, dates: [...new Set(items.map(item => item.date))], items })
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === BILI_TIMELINE_CACHE ? cache : null })
  const onAdvance = vi.fn<(row: SeasonRow) => Promise<void>>().mockResolvedValue(undefined)
  const onNotice = vi.fn()
  const props = { rows, loading: false, onAdvance, onNotice, onOpen: vi.fn(), onAsk: vi.fn(), onSelectEntry: vi.fn(), onCollect: vi.fn() }
  let buttons: Button[] = []
  let step = 0
  const find = (name: RegExp) => buttons.filter(button => name.test(button['aria-label'] ?? Children.toArray(button.children).join('')))
  function Scenario() {
    const tree = WeeklyCalendar(props)
    buttons = visibleButtons(tree)
    if (step < clicks.length) {
      const name = clicks[step++]
      const button = find(name)[0]
      if (!button || button.disabled) throw new Error(`找不到可点击的按钮：${name}`)
      button.onClick()
    }
    return tree
  }
  const html = renderToStaticMarkup(<Scenario />)
  expect(step).toBe(clicks.length)
  return { html, find, onAdvance, onNotice }
}

describe('周历快捷记录', () => {
  it('同季两条更新共享记录锁，连点只写一次，其他季仍可操作', async () => {
    const other = { ...row, season: { ...row.season, id: 's2', sourceId: 81, order: 2, label: '第二季' } }
    const { find, onAdvance, onNotice } = renderWeek([/^追更作品：记录一集，当前 1$/], [
      aired, { ...aired, key: 'second', episodeId: 6, episode: '第 6 集' }, { ...aired, key: 'other', seasonId: 81 },
    ], [row, other])
    const sameSeason = find(/^追更作品：记录一集/)
    expect(sameSeason.map(button => button['aria-disabled'])).toEqual([true, true])
    expect(find(/第二季：记录一集/)[0]['aria-disabled']).toBe(false)
    sameSeason[1].onClick()
    expect(onAdvance).toHaveBeenCalledExactlyOnceWith(row)
    await vi.runAllTimersAsync()
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('个人排期显示进度和集号，不泄露分集标题', () => {
    const { html, find } = renderWeek()
    expect(html).toContain('已看 1 · 已播 6')
    expect(html).toContain('待看 5 集')
    expect(html).toContain('第 5 集')
    expect(html).not.toContain('剧情揭秘')
    expect(find(/记录一集/)).toHaveLength(1)
  })

  it('同集重复来源只计一次，同名的未核实季不算零，追平后显示待看归零', () => {
    const episode = { ...aired, episodeId: 8, episode: '第 8 集' }
    const other = { ...row, multi: true, season: { ...row.season, id: 'different', sourceId: 81,
      label: '第二季', order: 2, airedEps: null } }
    const season = { ...row.season, watchedEps: 7, airedEps: 8 }
    const current = renderWeek([], [episode, { ...episode, key: 'another-batch' },
      { ...episode, key: 'other', seasonId: 81 }], [{ ...row, multi: true, season }, other])
    expect(current.find(/^周三，今天，.*2 条日程$/)).toHaveLength(1)
    expect(current.html.match(/待看 1 集/g)).toHaveLength(1)
    expect(current.html).toContain('已播待核实')
    expect(current.html).not.toContain('待看 0 集')
    const caughtUp = renderWeek([], [episode], [{ ...row, season: { ...season, watchedEps: 8 } }])
    expect(caughtUp.html).toContain('待看 0 集')
    expect(caughtUp.find(/记录一集/)).toHaveLength(0)
  })

  it('平台排期和未发布的个人排期只提供详情，不可快捷记录', () => {
    for (const page of [renderWeek([/^平台排期$/]), renderWeek([/^周五，/], [aired, upcoming])]) {
      expect(page.find(/追更作品：详情/)).toHaveLength(1)
      expect(page.find(/记录一集/)).toHaveLength(0)
    }
  })
})

describe('周历日期导航', () => {
  it('追更按目标合并计数，切换计划和平台后使用对应口径', () => {
    const events = [aired, { ...aired, key: 'second', episodeId: 6, episode: '第 6 集' }]
    const mine = renderWeek([], events)
    expect(mine.find(/记录一集/)).toHaveLength(2)
    expect(mine.find(/^周三，今天，.*1 条日程$/)).toHaveLength(1)
    const plans = renderWeek([/^我的计划$/], events)
    expect(plans.find(/^周三，今天，.*0 条计划$/)).toHaveLength(1)
    expect(plans.html).toContain('今天计划')
    const platform = renderWeek([/^平台排期$/], events)
    expect(platform.find(/^周三，今天，.*1 条排期$/)).toHaveLength(1)
    expect(platform.html).toContain('今天排期')
  })

  it('选中空日只移动选中标记，今天标记仍在周三', () => {
    const { html, find } = renderWeek([/^周四，/])
    const days = find(/^周[一二三四五六日]，/)
    expect(days).toHaveLength(7)
    expect(days.filter(day => day['aria-current'] === 'date').map(day => day['aria-label'])).toEqual([expect.stringMatching(/^周三，今天，.*1 条日程$/)])
    expect(days.filter(day => day['aria-pressed']).map(day => day['aria-label'])).toEqual([expect.stringMatching(/^周四，.*0 条日程$/)])
    expect(html).toContain('12月24日 · 周四日程')
    expect(html).toContain('所选日期暂无更新条目')
    expect(find(/记录一集/)).toHaveLength(0)
  })

  it('空态回今天恢复当天排期，而不是跳到下一个有更新的日期', () => {
    const { html, find } = renderWeek([/^周四，/, /^回今天$/], [aired, upcoming])
    expect(find(/^周三，今天，/)[0]['aria-pressed']).toBe(true)
    expect(html).toContain('今天日程')
    expect(find(/记录一集/)).toHaveLength(1)
    expect(find(/^回今天$/)).toHaveLength(0)
    expect(html).not.toContain('所选日期暂无更新条目')
  })

  it('空态也可以直接查看下一次有排期的日期', () => {
    const { html, find } = renderWeek([/^周四，/, /^查看周五日程$/], [aired, upcoming])
    expect(find(/^周五，/)[0]['aria-pressed']).toBe(true)
    expect(html).toContain('12月25日 · 周五日程')
    expect(html).toContain('第 7 集')
    expect(html).not.toContain('所选日期暂无更新条目')
  })
})
