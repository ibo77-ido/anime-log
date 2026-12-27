import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MediaResume from './MediaResume'
import { launchKey, platformKey } from '@/lib/mediaLaunch'
import type { ShelfRecord } from '@/lib/mediaShelf'
import type { SeasonRow } from '@/types'

const novel: ShelfRecord = {
  id: 'book1', kind: 'novel', title: '灯塔', year: '2022', author: '林间', edition: '修订版', region: '', sourceRef: '',
  position: { unit: '章', number: 4, volume: '上卷', chapter: '', part: '', page: 27, done: false },
  links: [{ level: 'work', label: '起点中文网 · 作品页', url: 'https://www.qidian.com/book/17/' }],
  linksAt: 1, progressAt: 2, updatedAt: 2, deletedAt: 0, restoredAt: 0,
}
const anime = {
  work: { id: 'w1', title: '星河' }, multi: true,
  season: { id: 's2', label: '第二季', source: 'bgm', sourceId: 11, status: 'watching', watchedEps: 3,
    resume: { episode: 4, seconds: 65 }, resumeAt: 3 },
} as SeasonRow
const bookKey = launchKey('novel', novel.id)
const saved = new Map<string, string>()

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null })
})
afterEach(() => {
  saved.clear()
  vi.unstubAllGlobals()
})

function render(rows: SeasonRow[] = []) {
  return renderToStaticMarkup(<MediaResume shelf={[novel]} rows={rows} openShelf={vi.fn()} openWork={vi.fn()} />)
}

describe('MediaResume 续看卡片', () => {
  it('隐藏首选后只撤下快捷按钮，保留阅读位置、版本信息和去哪读入口', () => {
    saved.set(bookKey, JSON.stringify({ favorite: '起点中文网' }))
    expect(render()).toContain('aria-label="打开首选 起点中文网 · 作品页"')

    saved.set(platformKey, JSON.stringify({ hidden: ['起点中文网'] }))
    const html = render()
    expect(html).not.toContain('打开首选')
    expect(html).not.toContain('mr-go')
    expect(html).toContain('class="mr-meta">小说 · 2022 · 林间 · 修订版<')
    expect(html).toContain('class="mr-position">上卷 · 第4章 · 第27页<')
    expect(html).toContain('aria-label="继续上次 灯塔 小说 · 2022 · 林间 · 修订版 · 上卷 · 第4章 · 第27页"')
    expect(html).toContain('去哪读')
  })

  it('最新番剧仅有资料首选时仍展示本季时间点，不回退到旧书的直达或重复展示作品名', () => {
    saved.set(bookKey, JSON.stringify({ favorite: '起点中文网' }))
    saved.set(launchKey('anime', anime.season.id), JSON.stringify({ favorite: 'Bangumi' }))
    const html = render([anime])
    expect(html).toContain('<strong>星河</strong>')
    expect(html).toContain('class="mr-meta">第二季<')
    expect(html).toContain('class="mr-position">第 4 集 1:05<')
    expect(html).toContain('去哪看')
    expect(html).not.toContain('去哪读')
    expect(html).not.toContain('mr-go')
  })

  it('折叠时标题和进度独立截断，不再把位置拼在长标题末尾', () => {
    saved.set('anime-log:r7:resume', 'closed')
    const html = render([anime])
    expect(html).toContain('aria-label="展开继续上次"')
    expect(html).toContain('class="mr-fold-title">星河</span>')
    expect(html).toContain('class="mr-fold-progress">第 4 集 1:05</span>')
    expect(html).not.toContain('mr-options')
  })

  it('与公开平台同名的私人首选保留独立按钮，不渲染公开作品页或可跟随的私人地址', () => {
    const bookmark = { name: '起点中文网', url: 'https://private.example.org/reading/17' }
    saved.set(bookKey, JSON.stringify({ favorite: 'local:起点中文网', bookmarks: [bookmark] }))
    const html = render()
    expect(html).toContain('aria-label="打开首选 起点中文网"')
    expect(html).toContain('去哪读')
    expect(html).not.toContain('起点中文网 · 作品页')
    expect(html).not.toContain('private.example.org')
    expect(html).not.toMatch(/<a\b|\bhref=/)
  })
})
