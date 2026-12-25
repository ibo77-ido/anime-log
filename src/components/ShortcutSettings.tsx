import { useLayoutEffect, useRef, useState } from 'react'
import { bindingKeys, formatShortcut, SHORTCUTS, shortcutConflict, shortcutKey } from '@/lib/shortcuts'
import type { ShortcutControl } from '../../shared/assistant-app-actions.mjs'
import type { ShortcutId, ShortcutMap } from '@/lib/shortcuts'

/**
 * 快捷键编辑区。
 *
 * 它以前自带 <dialog>，顶栏的「设置」直接开它；现在「设置」变成
 * 快捷键 / 数据 / 导入 三页的容器，这里只负责其中一页的内容，
 * 弹层、Esc、焦点还给由 SettingsSheet 统一管。
 */
export default function ShortcutPanel({ shortcuts, onChange, requested }: {
  requested?: ShortcutControl
  shortcuts: ShortcutMap
  onChange: (value: ShortcutMap) => void
}) {
  const recorder = useRef<HTMLInputElement>(null)
  const editButton = useRef<HTMLButtonElement | null>(null)
  const reset = useRef<HTMLButtonElement>(null)
  const [recording, setRecording] = useState<ShortcutId | null>(requested === 'reset' ? null : requested ?? null)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    if (recording) recorder.current?.focus()
    else if (requested === 'reset') reset.current?.focus()
    else editButton.current?.focus({ preventScroll: true })
  }, [recording, requested])

  const stop = () => { setRecording(null); setError('') }

  return (
    <div className="shortcut-panel">
      <p className="merge-confirm-hint">点击按键后，录入新按键或 Ctrl／⌘、Shift 组合键。更改立即生效，仅保存在当前浏览器。</p>
      <div className="shortcut-list">
        {SHORTCUTS.map(({ id, label }) => (
          <div className="shortcut-row" key={id}>
            <span>{label}</span>
            <button className="data-btn shortcut-binding" aria-label={`更改：${label}`} disabled={recording === id}
              onClick={(e) => { editButton.current = e.currentTarget; setError(''); setRecording(id) }}>
              {bindingKeys(shortcuts, id).map(formatShortcut).join(' / ')}
            </button>
            {recording === id && (
              <div className="shortcut-record">
                <input ref={recorder} aria-label={`录入：${label}`} readOnly placeholder="按下新的快捷键…"
                  onKeyDown={(e) => {
                    if (e.key === 'Tab') return
                    e.preventDefault()
                    if (e.key === 'Escape') { stop(); return }
                    if (e.repeat || e.nativeEvent.isComposing || /^(?:Control|Shift|Meta|Alt)$/.test(e.key)) return
                    const key = shortcutKey(e)
                    if (!key) { setError('系统保留键或不支持的按键，请换一个。'); return }
                    const conflict = shortcutConflict(shortcuts, id, key)
                    if (conflict) { setError(`「${formatShortcut(key)}」已用于「${conflict.label}」。`); return }
                    onChange({ ...shortcuts, [id]: key })
                    stop()
                  }} />
                <button className="data-btn" onClick={stop}>取消</button>
                {error && <p role="alert">{error}</p>}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="shortcut-foot">
        <p>先点「选择」才允许勾选。Shift＋点击选范围，Shift＋上下移动键扩选。Esc 保留用于退出。</p>
        <button ref={reset} className="data-btn" onClick={() => { stop(); onChange({}) }}>恢复默认</button>
      </div>
    </div>
  )
}
