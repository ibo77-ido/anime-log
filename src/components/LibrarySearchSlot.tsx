import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

export const LibrarySearchHost = createContext<HTMLElement | null>(null)

// 桌面与手机共用同一份查询和事件处理。换栏前仅保存选区，不存储关键字或复制搜索框。
export function LibrarySearchSlot({ input, children }: {
  input: RefObject<HTMLInputElement | null>; children: ReactNode
}) {
  const host = useContext(LibrarySearchHost)
  const [slot, setSlot] = useState(host)
  const range = useRef<[number, number] | null>(null)
  useLayoutEffect(() => {
    const field = input.current
    if (slot !== host) {
      if (field && field === document.activeElement) range.current = [field.selectionStart ?? 0, field.selectionEnd ?? 0]
      setSlot(host)
    } else if (range.current) {
      field?.focus({ preventScroll: true })
      field?.setSelectionRange(...range.current)
      range.current = null
    }
  }, [host, slot, input])
  return slot ? createPortal(children, slot) : children
}
