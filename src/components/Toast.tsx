import { useEffect, useLayoutEffect, useRef } from 'react'

export interface ToastAction {
  label: string
  run: () => void
}

export interface ToastState {
  message: string
  target?: string
  logId: string | null
  /** 除了「撤销」之外的主动作，比如「看下一季 →」 */
  action?: ToastAction
  /** 这个提示停留多久；带动作的多给两秒，免得还没看清就没了 */
  ttl?: number
}

interface Props {
  toast: ToastState | null
  onUndo: () => void
  onClose: () => void
}

export default function Toast({ toast, onUndo, onClose }: Props) {
  /*
   * 只按 toast 本身的身份重起计时，不把 onClose 放进依赖。
   * onClose 是调用方每次渲染新建的箭头函数，放进去等于「只要重渲染就重置计时」——
   * 记进度时 liveQuery 每隔几秒推一次，提示就会一直挂着不走。
   */
  const bar = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(
      () => closeRef.current(),
      toast.ttl ?? (toast.action ? 5000 : 3000)
    )
    return () => clearTimeout(t)
  }, [toast])

  // 动画快记和跨媒介快记各自有撤销期限；换行、缩放时按实际高度给另一条提示让位。
  useLayoutEffect(() => {
    const el = bar.current
    const host = el?.closest<HTMLElement>('.assistant-host')
    if (!toast || !el || !host) return
    const measure = () => host.style.setProperty('--r7-toast-space', `${el.offsetHeight + 12}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      observer.disconnect()
      host.style.removeProperty('--r7-toast-space')
    }
  }, [toast])

  return (
    <div ref={bar} className={`toast${toast ? ' show' : ''}`}>
      <span role="status">
        {toast?.target && <span className="toast-target" title={toast.target}>{toast.target}</span>}
        {toast?.message ?? ''}
      </span>
      {toast?.action && (
        <button
          className="toast-action"
          onClick={() => {
            toast.action?.run()
            onClose()
          }}
        >
          {toast.action.label}
        </button>
      )}
      {toast?.logId && <button onClick={onUndo}>撤销</button>}
      {toast && <span className="bar" key={toast.message} />}
    </div>
  )
}
