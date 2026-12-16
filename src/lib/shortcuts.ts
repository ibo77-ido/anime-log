export const SHORTCUT_PREF = 'anime-log-shortcuts'

export const SHORTCUTS = [
  { id: 'watching', label: '切到在追', keys: ['1'] },
  { id: 'wish', label: '切到想看', keys: ['2'] },
  { id: 'library', label: '切到全库', keys: ['3'] },
  { id: 'done', label: '切到看完', keys: ['4'] },
  { id: 'dropped', label: '切到弃番', keys: ['5'] },
  { id: 'help', label: '打开快捷键设置', keys: ['?'] },
  { id: 'search', label: '聚焦搜索框', keys: ['/'] },
  { id: 'previous', label: '上一行', keys: ['ArrowUp', 'K'], range: true },
  { id: 'next', label: '下一行', keys: ['ArrowDown', 'J'], range: true },
  { id: 'open', label: '打开作品详情', keys: ['Enter'] },
  { id: 'increment', label: '记一集', keys: ['+', '=', 'ArrowRight'] },
  { id: 'decrement', label: '退一集', keys: ['-', '_', 'ArrowLeft'] },
  { id: 'pick', label: '勾选当前行', keys: ['Space'], range: true },
  { id: 'selectAll', label: '勾选当前筛选的全部行', keys: ['Mod+A'] },
] as const

type Shortcut = (typeof SHORTCUTS)[number]
export type ShortcutId = Shortcut['id']
export type ShortcutMap = Partial<Record<ShortcutId, string>>

export function bindingKeys(map: ShortcutMap, id: ShortcutId): readonly string[] {
  return map[id] ? [map[id]] : SHORTCUTS.find((item) => item.id === id)!.keys
}

const RESERVED = /^(?:Mod\+(?:D|F|L|N|P|R|S|T|W|0|[1-9]|\+|-|=)|Mod\+Shift\+(?:N|T|W))$/
const ALLOWED = /^(?:Mod\+)?(?:Shift\+)?(?:[A-Z0-9\u0021-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E]|Space|Enter|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/
const allowed = (key: string) => ALLOWED.test(key) && !RESERVED.test(key)

export function shortcutKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): string | null {
  if (e.altKey) return null
  const key = e.key === ' ' ? 'Space' : /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : e.key
  // Shift 已经产生的符号（如 ?、+）按符号录入；字母和方向键仍区分 Shift。
  const shift = e.shiftKey && (/^[A-Z0-9]$/.test(key) || key.length > 1) ? 'Shift+' : ''
  const chord = (e.ctrlKey || e.metaKey ? 'Mod+' : '') + shift + key
  return allowed(chord) ? chord : null
}

function extendKey(key: string) {
  if (!/^(?:Mod\+)?(?:[A-Z0-9]|Arrow(?:Up|Down|Left|Right)|Space|Home|End|PageUp|PageDown)$/.test(key)) return null
  return key.startsWith('Mod+') ? 'Mod+Shift+' + key.slice(4) : 'Shift+' + key
}

export function findShortcut(map: ShortcutMap, key: string | null): { id: ShortcutId; extend: boolean } | undefined {
  if (!key) return
  for (const item of SHORTCUTS) {
    const keys = bindingKeys(map, item.id)
    if (keys.includes(key)) return { id: item.id, extend: false }
    if ('range' in item && keys.some((base) => extendKey(base) === key)) return { id: item.id, extend: true }
  }
}

export function shortcutConflict(map: ShortcutMap, id: ShortcutId, key: string) {
  const item = SHORTCUTS.find((item) => item.id === id)!
  const range = 'range' in item ? extendKey(key) : null
  return SHORTCUTS.find((other) => other.id !== id && bindingKeys(map, other.id).some((base) => {
    const extended = 'range' in other ? extendKey(base) : null
    return key === base || key === extended || (range != null && (range === base || range === extended))
  }))
}

export function readShortcuts(raw: string | null): ShortcutMap {
  const map: ShortcutMap = {}
  try {
    const saved = JSON.parse(raw ?? '{}') as Record<string, unknown> | null
    for (const { id } of SHORTCUTS) {
      const key = saved?.[id]
      if (typeof key === 'string' && allowed(key)) map[id] = key
    }
    // 先读所有设置，再去冲突；否则前一项可能误撞上后一项已替换的默认键。
    let changed: boolean
    do {
      changed = false
      for (const { id } of SHORTCUTS) {
        const key = map[id]
        if (key && shortcutConflict(map, id, key)) { delete map[id]; changed = true }
      }
    } while (changed)
  } catch { /* 偏好损坏时继续使用默认键 */ }
  return map
}

export function formatShortcut(key: string): string {
  const labels: Record<string, string> = { Mod: 'Ctrl/⌘', Space: '空格', Enter: 'Enter', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }
  if (key === '+' || key.endsWith('++')) return key === '+' ? '+' : key.slice(0, -1).replace('Mod', labels.Mod) + '+'
  return key.split('+').map((part) => labels[part] ?? part).join('＋')
}
