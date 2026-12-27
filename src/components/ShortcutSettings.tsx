import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { RotateCcw, Search, X } from 'lucide-react'
import { bindingKeys, formatShortcut, SHORTCUTS, shortcutConflict, shortcutKey } from '@/lib/shortcuts'
import type { ShortcutControl } from '../../shared/assistant-app-actions.mjs'
import type { ShortcutId, ShortcutMap } from '@/lib/shortcuts'

const GROUP: Record<ShortcutId, string> = {
  watching: '番库切换', wish: '番库切换', library: '番库切换', done: '番库切换', dropped: '番库切换',
  help: '查找与浏览', search: '查找与浏览', previous: '查找与浏览', next: '查找与浏览', open: '查找与浏览',
  increment: '观看进度', decrement: '观看进度',
  pick: '批量选择', selectAll: '批量选择',
}
const groups = [...new Set(Object.values(GROUP))]

function normalize(text: string) {
  return text.toLowerCase().replace(/\s/g, '').replaceAll('＋', '+').replace(/ctrl\/⌘|cmd|⌘/g, 'ctrl')
}

export function filterShortcuts(shortcuts: ShortcutMap, query: string) {
  const keyword = normalize(query)
  return SHORTCUTS.filter(({ id, label }) => !keyword || GROUP[id].includes(keyword) || label.includes(keyword) ||
    bindingKeys(shortcuts, id).some(key => key.toLowerCase() === keyword || normalize(formatShortcut(key)).includes(keyword)))
}

export default function ShortcutPanel({ shortcuts, onChange, requested }: {
  requested?: ShortcutControl
  shortcuts: ShortcutMap
  onChange: (value: ShortcutMap) => void
}) {
  const search = useRef<HTMLInputElement>(null)
  const recorder = useRef<HTMLInputElement>(null)
  const editButton = useRef<HTMLButtonElement | null>(null)
  const reset = useRef<HTMLButtonElement>(null)
  const [recording, setRecording] = useState<ShortcutId | null>(requested === 'reset' ? null : requested ?? null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const visible = filterShortcuts(shortcuts, query)

  // 等父级 showModal 后再接收助手指定的录入或恢复入口。
  useEffect(() => {
    if (requested === 'reset') reset.current?.focus()
  }, [requested])

  useEffect(() => {
    if (recording) recorder.current?.focus()
    else if (editButton.current) {
      editButton.current.focus()
      editButton.current = null
    }
  }, [recording])

  const stop = () => { setRecording(null); setError('') }

  function filter(value: string) {
    if (recording) {
      editButton.current = null
      stop()
    }
    setQuery(value)
  }

  function record(e: KeyboardEvent<HTMLInputElement>, id: ShortcutId) {
    if (e.key === 'Tab') return
    e.preventDefault()
    if (e.key === 'Escape') { stop(); return }
    if (e.repeat || e.nativeEvent.isComposing || /^(?:Control|Shift|Meta|Alt)$/.test(e.key)) return
    const key = shortcutKey(e)
    if (!key) { setError('系统保留键或不支持的按键，请换一个。'); return }
    const conflict = shortcutConflict(shortcuts, id, key)
    if (conflict) { setError(`「${formatShortcut(key)}」已用于「${conflict.label}」。`); return }
    const updated = { ...shortcuts, [id]: key }
    // 按旧键查找时，改键后仍需把焦点还给原按钮。
    if (query && !filterShortcuts(updated, query).some(item => item.id === id)) setQuery('')
    onChange(updated)
    stop()
  }

  return (
    <div className="shortcut-panel">
      <div className="shortcut-search">
        <Search size={17} aria-hidden="true" />
        <input ref={search} type="search" aria-label="查找快捷键" placeholder="按操作或按键查找" value={query}
          onChange={event => filter(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
              event.preventDefault()
              filter('')
            }
          }} />
        {query && <button type="button" aria-label="清空查找" onClick={() => { filter(''); search.current?.focus() }}>
          <X size={16} aria-hidden="true" />
        </button>}
        <span role="status">{visible.length} 项</span>
      </div>
      <p className="merge-confirm-hint">点击按键后录入新按键或 Ctrl／⌘、Shift 组合键。更改立即生效，仅保存在当前浏览器。</p>
      {!visible.length && <p className="shortcut-empty">没有匹配的快捷键，试试「记一集」或「Enter」。</p>}
      <div className="shortcut-list">
        {groups.map(group => {
          const items = visible.filter(item => GROUP[item.id] === group)
          if (!items.length) return null
          return <section key={group} className="shortcut-group">
            <h4>{group}</h4>
            {items.map(({ id, label }) => (
              <div className="shortcut-row" key={id}>
                <span>{label}</span>
                <button type="button" className="data-btn shortcut-binding" aria-label={`更改：${label}`}
                  aria-describedby={`binding-${id}`} disabled={recording === id}
                  ref={button => { if (button && recording === id) editButton.current = button }}
                  onClick={() => { setError(''); setRecording(id) }}>
                  <kbd id={`binding-${id}`}>{bindingKeys(shortcuts, id).map(formatShortcut).join(' / ')}</kbd>
                </button>
                {recording === id && (
                  <div className="shortcut-record">
                    <input ref={recorder} aria-label={`录入：${label}`} readOnly placeholder="按下新的快捷键…"
                      aria-invalid={!!error} aria-describedby={error ? 'shortcut-error' : undefined}
                      onKeyDown={event => record(event, id)} />
                    <button type="button" className="data-btn" onClick={stop}>取消</button>
                    {error && <p id="shortcut-error" role="alert">{error}</p>}
                  </div>
                )}
              </div>
            ))}
          </section>
        })}
      </div>
      <div className="shortcut-foot">
        <p>{query ? '恢复默认会重置全部快捷键，不仅是查找结果。' : '先点「选择」才允许勾选。Shift＋点击选范围，Shift＋上下移动键扩选。Esc 保留用于退出。'}</p>
        <button ref={reset} type="button" className="data-btn" title="恢复全部快捷键的默认设置"
          onClick={() => { filter(''); onChange({}) }}><RotateCcw size={15} aria-hidden="true" />恢复默认</button>
      </div>
    </div>
  )
}
