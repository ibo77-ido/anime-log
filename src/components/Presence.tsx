import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

/**
 * 让「关掉」也有动画。
 *
 * 面板都是 `{open && <Sheet/>}` 这样挂的：open 一变 false 就整棵卸载，
 * 于是只有入场、退场是瞬断——滑上来 0.24 秒，消失 0 秒，看着像闪一下。
 * 这里在 open 变 false 后先留 `duration` 毫秒，期间挂 .sheet-closing
 * 让子元素跑反向动画，时间到了再真卸载。
 *
 * 关闭的那一帧 children 已经是 null，所以要把上一次真正渲染的东西留住
 * （退场期间没人点得到它，用旧 props 渲染 200ms 无害）。
 */
export default function Presence({
  open,
  children,
  duration = 220,
}: {
  open: boolean
  children: ReactNode
  duration?: number
}) {
  const [alive, setAlive] = useState(open)
  const last = useRef<ReactNode>(null)

  // 渲染期就切回「活着」，否则打开的那一帧会先返回 null，闪一下才出来
  if (open && !alive) setAlive(true)
  if (open && children) last.current = children

  useLayoutEffect(() => {
    if (open) return
    if (!alive) return
    // 没有退场动画时不应继续挡住导航，也不要让焦点停在旧内容上。
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || duration <= 0) {
      setAlive(false)
      return
    }
    const t = window.setTimeout(() => setAlive(false), duration)
    return () => window.clearTimeout(t)
  }, [open, alive, duration])

  if (!alive) return null
  return (
    <div
      className={open ? 'sheet-alive' : 'sheet-alive sheet-closing'}
      inert={!open}
      aria-hidden={open ? undefined : true}
    >
      {open ? children : last.current}
    </div>
  )
}
