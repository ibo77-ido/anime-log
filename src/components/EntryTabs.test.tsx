import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import EntryTabs from '@/components/EntryTabs'
import type { EntryTab } from '@/lib/entries'

const entries: EntryTab[] = [
  { key: 'home', label: '番账' },
  { key: 'bangumi', label: 'Bangumi', href: 'https://bgm.lat/', title: 'Bangumi 镜像' },
  { key: 'bili', label: 'B站', href: 'https://www.bilibili.com/bangumi' },
  { key: 'iqiyi', label: '爱奇艺', href: 'https://www.iqiyi.com/' },
]

describe('EntryTabs', () => {
  it('按配置渲染多个入口，站内入口高亮，外部入口新标签页打开', () => {
    const html = renderToStaticMarkup(<EntryTabs entries={entries} activeKey="home" />)

    expect((html.match(/class="entry-tab(?:\s|")/g) ?? [])).toHaveLength(4)
    expect((html.match(/aria-current="page"/g) ?? [])).toHaveLength(1)
    expect(html).toContain('番账')
    expect(html).toContain('href="https://bgm.lat/"')
    expect(html).toContain('href="https://www.bilibili.com/bangumi"')
    expect((html.match(/target="_blank"/g) ?? [])).toHaveLength(3)
    expect((html.match(/rel="noopener noreferrer"/g) ?? [])).toHaveLength(3)
  })
})
