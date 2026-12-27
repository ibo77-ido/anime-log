import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import './libraryFilters.css'

/** 即时筛选：复用原列表状态。关闭只收起面板，不再额外派发一遍筛选。 */
export default function LibraryFilters({ count, onClose, onReset, children }: {
  count: number
  onClose: () => void
  onReset: () => void
  children: ReactNode
}) {
  const panel = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = panel.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog className="lf-panel" ref={panel} aria-labelledby="lf-title"
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect()
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose()
    }}>
    <div className="lf-head">
      <h3 id="lf-title">筛选和排序</h3>
      <button type="button" aria-label="关闭筛选" onClick={onClose}><X size={20} /></button>
    </div>
    <div className="lf-body">{children}</div>
    <div className="lf-actions">
      <button type="button" onClick={onReset}>重置条件</button>
      <button type="button" onClick={onClose} aria-live="polite">{count ? `查看 ${count} 季` : '返回列表 · 无匹配'}</button>
    </div>
  </dialog>
}
