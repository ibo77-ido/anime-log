import { describe, expect, it } from 'vitest'
import { bindingKeys, findShortcut, readShortcuts, shortcutConflict, shortcutKey } from './shortcuts'

const key = (key: string, mods = {}) => shortcutKey({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods })

describe('番账快捷键', () => {
  it('1–5 按底栏顺序切分类；问号不用再匹配一次 Shift', () => {
    expect(['1', '2', '3', '4', '5'].map((pressed) => findShortcut({}, pressed)?.id))
      .toEqual(['watching', 'wish', 'library', 'done', 'dropped'])
    expect(findShortcut({}, key('?', { shiftKey: true }))).toEqual({ id: 'help', extend: false })
  })

  it('自定义按键替代该项已有按键，Ctrl 和 Command 共享设置', () => {
    expect(findShortcut({ watching: 'G', selectAll: 'Mod+Y' }, '1')).toBeUndefined()
    expect(findShortcut({ watching: 'G' }, key('g'))?.id).toBe('watching')
    expect(key('y', { ctrlKey: true })).toBe('Mod+Y')
    expect(key('y', { metaKey: true })).toBe('Mod+Y')
  })

  it('范围快捷键随方向键重绑；不能分配给另一项', () => {
    const map = { next: 'N' }
    expect(findShortcut(map, key('N', { shiftKey: true }))).toEqual({ id: 'next', extend: true })
    expect(shortcutConflict(map, 'help', 'Shift+N')?.id).toBe('next')
    expect(shortcutConflict({}, 'help', '2')?.id).toBe('wish')
    expect(shortcutConflict({}, 'next', 'N')).toBeUndefined()
  })

  it('可在刷新后保留前一项借用后一项释放的默认键', () => {
    expect(readShortcuts(JSON.stringify({ watching: '5', dropped: 'Z' }))).toEqual({ watching: '5', dropped: 'Z' })
  })

  it('拒绝 Esc、系统保留按键和只按修饰键；坏的存储不影响默认快捷键', () => {
    expect(key('Escape')).toBeNull()
    expect(key('w', { ctrlKey: true })).toBeNull()
    expect(key('Control', { ctrlKey: true })).toBeNull()
    expect(readShortcuts('{broken')).toEqual({})
    const restored = readShortcuts(JSON.stringify({ help: 'Escape', selectAll: 'Mod+R', library: 'Q', done: '2', mystery: 'M' }))
    expect(restored).toEqual({ library: 'Q' })
    expect(bindingKeys(restored, 'help')).toEqual(['?'])
  })
})
