import { useLayoutEffect, useRef } from 'react'

interface Bookmark { scroll: number; id?: string; next?: string; offset: number }
function visibleAnchor() {
  const rows = document.querySelectorAll<HTMLElement>('.library-scroll [data-doctor-work]')
  const top = document.querySelector('.library-scroll .topbar')?.getBoundingClientRect().bottom ?? 0
  for (let i = 0; i < rows.length; i++) {
    const rect = rows[i].getBoundingClientRect()
    if (rect.height && rect.bottom > top) return { id: rows[i].dataset.doctorWork, next: rows[i + 1]?.dataset.doctorWork, offset: rect.top }
  }
  return { offset: 0 }
}

// 只保留本次页面会话，不把过滤词、私链、来源卡或选择交给浏览器历史。
export function useBookmarks(key: string, split: boolean, missing: () => void) {
  const positions = useRef(new Map<string, Bookmark>())
  const save = () => {
    const box = document.querySelector('.library-scroll')
    const scroll = split && box ? box.scrollTop : window.scrollY
    positions.current.set(key, { scroll, ...visibleAnchor() })
    if (positions.current.size > 32) positions.current.delete(positions.current.keys().next().value!)
  }
  useLayoutEffect(() => {
    const pos = positions.current.get(key)
    const box = document.querySelector('.library-scroll')
    const container = split && box ? box : window
    container.scrollTo({ top: pos?.scroll ?? 0, behavior: 'instant' })
    if (!pos?.id || !box) return
    const find = (id: string) => box.querySelector<HTMLElement>(`[data-doctor-work="${CSS.escape(id)}"]`)
    const exact = find(pos.id)
    const anchor = exact ?? (pos.next && find(pos.next))
    if (anchor) container.scrollBy({ top: anchor.getBoundingClientRect().top - pos.offset, behavior: 'instant' })
    if (!exact) missing()
  }, [key])
  return save
}

// 同步到当前实际层数。浏览器返回有时只消耗了内部一步（图谱、草稿确认），
// 此时要补回当前层，不能用已经退掉的历史项再退出一次。历史项不含业务参数。
export function useWorkspaceBack(depth: number, back: () => void) {
  const latest = useRef(back)
  const desired = useRef(0)
  const tickets = useRef(0)
  const moving = useRef(false)
  const sync = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const original = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    let frame = 0
    const reconcile = () => {
      if (moving.current || frame) return
      const difference = desired.current - tickets.current
      try {
        if (difference < 0) {
          moving.current = true
          window.history.go(difference)
          tickets.current += difference
        } else for (let i = 0; i < difference; i++) {
          window.history.pushState({ r7: tickets.current + 1 }, '')
          tickets.current++
        }
      } catch { moving.current = false } // 文件宿主可能禁用 History API。
    }
    sync.current = reconcile
    const pop = () => {
      if (moving.current) { moving.current = false; reconcile(); return }
      if (!tickets.current) return
      tickets.current--
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { frame = 0; reconcile() })
      latest.current()
    }
    window.addEventListener('popstate', pop)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('popstate', pop)
      window.history.scrollRestoration = original
    }
  }, [])
  useLayoutEffect(() => {
    latest.current = back
    desired.current = Math.min(64, Math.max(0, depth))
    sync.current()
  })
}
