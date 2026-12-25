import { useEffect, useRef } from 'react'
import type { MouseEvent, PointerEvent, RefObject } from 'react'

interface Swipe {
  id: number
  row: string
  startY: number
  x: number
  y: number
  frame: number
  visit?: () => void
}

/** 多选时从封面勾选区起手；列表正文仍走原生滚动。 */
export function useSwipePick(
  enabled: boolean, scope: string, scrollPane: RefObject<HTMLDivElement | null>,
  bar: RefObject<HTMLDivElement | null>, add: (from: string, to: string) => void,
) {
  const active = useRef<Swipe | null>(null)
  const swallowClick = useRef(false)
  const stop = (id?: number) => {
    const swipe = active.current
    if (!swipe || (id != null && swipe.id !== id)) return
    cancelAnimationFrame(swipe.frame)
    active.current = null
  }
  useEffect(() => () => stop(), [enabled, scope, scrollPane])

  return {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (active.current) return
      swallowClick.current = false
      const row = (e.target as HTMLElement).closest('.coverwrap')?.closest<HTMLElement>('[data-pick-row]')?.dataset.pickRow
      if (!enabled || e.pointerType !== 'touch' || !e.isPrimary || !row) return
      active.current = { id: e.pointerId, row, startY: e.clientY, x: e.clientX, y: e.clientY, frame: 0 }
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      const swipe = active.current
      if (!swipe || swipe.id !== e.pointerId) return
      swipe.x = e.clientX
      swipe.y = e.clientY
      if (swipe.visit) { swipe.visit(); return }
      if (Math.abs(swipe.y - swipe.startY) < 8) return
      swallowClick.current = true
      const list = e.currentTarget
      list.setPointerCapture(swipe.id)
      add(swipe.row, swipe.row)
      const pane = scrollPane.current
      const scroller = pane && getComputedStyle(pane).overflowY === 'auto' ? pane : null
      const visit = (scroll: boolean) => {
        const top = Math.max(0, pane?.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0)
        const bottom = Math.min(window.innerHeight, bar.current?.getBoundingClientRect().top ?? window.innerHeight)
        if (bottom > top && swipe.y >= 0 && swipe.y <= window.innerHeight) {
          const y = Math.max(top + 1, Math.min(bottom - 1, swipe.y))
          const hit = document.elementFromPoint(swipe.x, y)?.closest<HTMLElement>('[data-pick-row]')
          const row = hit?.dataset.pickRow
          if (row && row !== swipe.row && list.contains(hit)) {
            add(swipe.row, row)
            swipe.row = row
          }
          if (scroll) {
            const edge = 42
            const upper = Math.min(0, y - top - edge)
            const lower = Math.max(0, y - bottom + edge)
            const speed = (upper + lower) / 3
            if (speed) (scroller ?? window).scrollBy(0, speed)
          }
        }
      }
      const update = () => {
        if (active.current !== swipe || !list.isConnected) return
        visit(true)
        swipe.frame = requestAnimationFrame(update)
      }
      swipe.visit = () => visit(false)
      update()
    },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      const swipe = active.current
      if (!swipe || swipe.id !== e.pointerId) return
      swipe.x = e.clientX
      swipe.y = e.clientY
      swipe.visit?.()
      stop(e.pointerId)
    },
    onPointerCancel(e: PointerEvent<HTMLDivElement>) { stop(e.pointerId) },
    onLostPointerCapture(e: PointerEvent<HTMLDivElement>) {
      if (e.target === e.currentTarget) stop(e.pointerId)
    },
    onClickCapture(e: MouseEvent<HTMLDivElement>) {
      if (!swallowClick.current || e.detail === 0) return
      swallowClick.current = false
      e.stopPropagation()
    },
  }
}
