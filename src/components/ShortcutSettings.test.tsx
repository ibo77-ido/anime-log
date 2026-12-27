import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SHORTCUTS } from '@/lib/shortcuts'
import ShortcutPanel, { filterShortcuts } from './ShortcutSettings'

describe('设置 · 快捷键', () => {
  it('分组不漏项、不重复，保留原操作名及多键绑定', () => {
    const html = renderToStaticMarkup(<ShortcutPanel shortcuts={{}} onChange={vi.fn()} />)
    expect(html).toContain('aria-label="查找快捷键"')
    expect([...html.matchAll(/aria-label="更改：([^"]+)"/g)].map(match => match[1])).toEqual(SHORTCUTS.map(item => item.label))
    expect(html).toContain('↑ / K')
    expect(html).toContain('+ / = / →')
    expect(html).not.toContain('录入：')
  })

  it('按分组、操作、按键或当前组合键筛选，不匹配已经替换的旧键', () => {
    const ids = (query: string) => filterShortcuts({ increment: 'Mod+Shift+Q' }, query).map(item => item.id)
    expect(ids('  ')).toHaveLength(SHORTCUTS.length)
    expect(ids('进度')).toEqual(['increment', 'decrement'])
    expect(ids('记一集')).toEqual(['increment'])
    expect(ids('↑')).toEqual(['previous'])
    expect(ids('k')).toEqual(['previous'])
    expect(ids('Ctrl + Shift + q')).toEqual(['increment'])
    expect(ids('⌘＋A')).toEqual(['selectAll'])
    expect(ids('→')).toEqual([])
    expect(ids('没有这项')).toEqual([])
  })

  it('助手直达只准备指定的录入框或恢复按钮，不更改绑定', () => {
    const onChange = vi.fn()
    const render = (requested: 'pick' | 'reset') => renderToStaticMarkup(
      <ShortcutPanel requested={requested} shortcuts={{ pick: 'B' }} onChange={onChange} />,
    )
    expect(render('pick').match(/aria-label="录入：[^"]+"/g)).toEqual(['aria-label="录入：勾选当前行"'])
    const reset = render('reset')
    expect(reset).not.toContain('录入：')
    expect(reset).toContain('恢复默认')
    expect(reset).toContain('>B</kbd>')
    expect(onChange).not.toHaveBeenCalled()
  })
})
