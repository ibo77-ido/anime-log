import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import R7Nav, { CategoryBar } from '@/components/R7Nav'
import { categories } from '@/lib/r7'

describe('R7 业务导航与工具入口', () => {
  it('日程是独立业务入口，助手和设置保留唯一的入口地标', () => {
    const html = renderToStaticMarkup(<R7Nav area="weekly" onArea={vi.fn()} onAsk={vi.fn()} onSettings={vi.fn()} />)
    const navs = html.match(/<nav\b[^>]*>.*?<\/nav>/g) ?? []
    expect(navs).toHaveLength(2)
    const main = navs.find(nav => nav.includes('aria-label="主导航"')) ?? ''
    const tools = navs.find(nav => nav.includes('aria-label="入口"')) ?? ''
    expect(main.match(/<button\b/g)).toHaveLength(4)
    expect(main.match(/aria-current="page"/g)).toHaveLength(1)
    expect(main.match(/<button\b[^>]*aria-current="page".*?<\/button>/)?.[0]).toContain('日程')
    expect(tools.match(/<button\b/g)).toHaveLength(2)
    expect(tools).toContain('aria-label="AI 助手"')
    expect(tools).toContain('aria-label="设置"')
  })

  it('分类来自共享契约，只有已选分类被按下', () => {
    const html = renderToStaticMarkup(<CategoryBar category="novel" onCategory={vi.fn()} />)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html).toContain('aria-pressed="true">小说</button>')
    expect(html.replace(/<[^>]+>/g, '')).toBe(Object.values(categories).join(''))
  })
})
