import 'fake-indexeddb/auto'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { DiscoveryProps } from '@/lib/r7'
import { draftRecord } from '@/lib/mediaStore'
import { lookupPlan } from '@/lib/discoverySearch'
import Discovery from './Discovery'
import { DiscoveryProgress } from './DiscoverySources'
import { MediaCandidate } from './DiscoveryCards'

function render(patch: Partial<DiscoveryProps>) {
  return renderToStaticMarkup(<Discovery category="all" query="晴空" mediaLab rows={[]}
    shelf={[draftRecord('novel', '晴空·本机版')]} onAnime={vi.fn()} onBangumi={vi.fn()} onCategory={vi.fn()}
    onOpen={vi.fn()} onPlan={vi.fn()} onCollect={vi.fn()} onSearch={vi.fn()} {...patch}/>)
}

afterEach(() => { vi.unstubAllGlobals() })

it('带词进入只显示本机命中，关闭试用不泄露书架、其他范围或分类入口', () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const all = render({})
  expect(all).toContain('晴空·本机版')
  expect(all).toContain('7 类作品')
  expect(all).toContain('手动收录')
  const anime = render({ mediaLab: false, category: 'novel' })
  expect(anime).toContain('动画 · 按标题查找')
  expect(anime).toContain('动画快速搜索')
  expect(anime).toContain('Bangumi 专区')
  expect(anime).not.toMatch(/小说|漫画|电影|书架|本机版|切到全部分类|分类查找/)
  const screen = render({ category: 'screen' })
  expect(screen).toContain('电视剧')
  expect(screen).not.toMatch(/本机版|动画快速搜索|Bangumi 专区/)
  expect(request).not.toHaveBeenCalled()
})

it('作者限定只展示阅读范围；未确认书目不能显示已确认体裁', () => {
  const html = render({ query: '晴空 作者：甲' })
  expect(html).not.toContain('动画快速搜索')
  expect(html).toContain('作者仅在本机核对')
  const card = renderToStaticMarkup(<MediaCandidate hit={{ source: 'openlibrary', kind: 'novel', sourceId: 'OL1W',
    sourceType: 'work', title: '晴空', reviewKind: true, missingForm: true }} shelf={[]} onOpen={vi.fn()} review={vi.fn()}/>)
  expect(card).toContain('未确认体裁')
  expect(card).toContain('核对为小说')
  expect(card).toContain('去哪读')
})

it('来源状态按本次范围展示重试、主书名补查与未完成提示', () => {
  const tasks = lookupPlan('manga', ['bgm', 'wikidata']).map(task => ({ ...task,
    update: { source: task.source, state: task.source === 'bgm' ? 'empty' as const : 'network' as const,
      aliases: [], items: [], partial: task.source !== 'bgm' } }))
  const html = renderToStaticMarkup(<DiscoveryProgress hasResults={false} active={['manga']} term="晴空 第２卷" tasks={tasks} retry={vi.fn()}/>)
  expect(html).toContain('部分来源未完成')
  expect(html).toContain('按主书名补查「晴空」')
  expect(html).toContain('重试 · 漫画 · 维基数据')
  expect(html).not.toContain('电视剧')
})
