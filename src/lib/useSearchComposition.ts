import { useRef, type KeyboardEvent } from 'react'

// 有些输入法在确认候选字的 Enter 上已清除原生 isComposing，但尚未触发 compositionend。
export function useSearchComposition() {
  const composing = useRef(false)
  const end = () => { composing.current = false }
  return {
    events: { onCompositionStart: () => { composing.current = true }, onCompositionEnd: end },
    active: () => composing.current,
    guard(event: KeyboardEvent<HTMLInputElement>) {
      const pending = composing.current || event.nativeEvent.isComposing || event.keyCode === 229
      if (pending && event.key === 'Enter') event.preventDefault()
      return pending
    },
  }
}
