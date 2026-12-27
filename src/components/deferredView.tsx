import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'

// 书架详情本身就是模态框。普通浮层在它下方既看不到，也无法聚焦或返回。
function LoadError({ name, retry, close, repeated }: {
  name: string; retry: () => void; close?: () => void; repeated: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    return () => el.close()
  }, [])
  const content = <>
    <strong>{name}暂时无法打开</strong>
    <p>{repeated ? '仍未载入。请先保存正在编辑的内容，再刷新页面。' : '请检查网络连接后重试。已填写的内容还在原页。'}</p>
    {close && <button type="button" onClick={close}>返回原页</button>}
    <button type="button" onClick={retry}>重新载入</button>
  </>
  if (!close) return <div className="r7-load-note" role="alert">{content}</div>
  return <dialog className="r7-load-error" ref={dialog} aria-label={name + '载入失败'}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); close() }}>{content}</dialog>
}

/** 每种面板只加载一次。保持组件类型稳定，父级更新不能重挂面板或丢弃草稿。 */
export function deferredView<P extends object>(name: string, load: () => Promise<{ default: ComponentType<P> }>,
  closeFor?: (props: P) => (() => void) | undefined) {
  let ready: ComponentType<P> | undefined
  let pending: ReturnType<typeof load> | undefined
  return function DeferredView(props: P) {
    const [View, setView] = useState(() => ready)
    const [failed, setFailed] = useState(false)
    const [retried, setRetried] = useState(false)
    const close = closeFor?.(props)
    const active = !closeFor || !!close
    useEffect(() => {
      if (View || failed || !active) return
      let current = true
      pending ??= load()
      pending.then(module => {
        ready = module.default
        if (current) setView(() => module.default)
      }, () => {
        pending = undefined
        if (current) setFailed(true)
      })
      return () => { current = false }
    }, [View, failed, active])
    if (View) return <View {...props} />
    if (!active) return null
    if (failed) return <LoadError name={name} close={close} repeated={retried}
      retry={() => { setRetried(true); setFailed(false) }} />
    return <div className="r7-load-note" role="status">正在打开{name}…</div>
  }
}
