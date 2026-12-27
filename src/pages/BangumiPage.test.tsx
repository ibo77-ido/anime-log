import 'fake-indexeddb/auto'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { createWork } from '@/db'
import type { BiliItem, SeasonRow } from '@/types'
import type { LocalKey } from '@/lib/r7'
import { previewBangumi } from '@/lib/discoverySearch'
import BangumiPage from './BangumiPage'

const card = { id: 17, title: '晴空', date: '2024-02-01', totalEps: 12, platform: 'TV', tags: [], cover: null, score: null, rank: null, collection: null }
afterEach(() => previewBangumi())

function preview(rows: SeasonRow[]) {
  previewBangumi(card)
  return renderToStaticMarkup(<BangumiPage rows={rows} onOpen={vi.fn<(id: LocalKey) => void>()}
    onCollect={vi.fn<(item: BiliItem) => void>()} onBack={vi.fn()}/>)
}

it('允许原有仅返回接口；发现移交的是精确条目，不按同名合并', async () => {
  expect(renderToStaticMarkup(<BangumiPage onBack={vi.fn()}/>)).toContain('返回番账')
  const row = { ...await createWork({ title: '晴空', source: 'bili', sourceId: 17 }), multi: false }
  const html = preview([row])
  expect(html).toContain('来自发现')
  expect(html).toContain('Bangumi 条目详情')
  expect(html).toContain('核对并收藏')
  expect(html).not.toContain('已在库 · 打开记录')
})

it('唯一整季可直达，分篇与多条关联要核对，不重复收录', async () => {
  const row = { ...await createWork({ title: '晴空', source: 'bgm', sourceId: 17 }), multi: false }
  const linked = { ...await createWork({ title: '晴空全集', totalEps: 24 }), multi: false }
  linked.season.sourceLinks = [{ key: 'bgm:17', title: '晴空', start: 1, end: 12 }]
  expect(preview([row])).toContain('已在库 · 打开记录')
  const part = preview([linked])
  expect(part).toContain('合集第 1–12 集')
  expect(part).not.toContain('已在库 · 打开记录')
  const many = preview([row, linked])
  expect(many).toContain('核对 2 条收藏')
  expect(many).not.toContain('核对并收藏')
})
