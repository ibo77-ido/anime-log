import { useEffect, useRef, useState } from 'react'

/**
 * 一格滚筒里排的是 [9, 0, 1, …, 9, 0]：
 * 真值 v 落在 v+1 的位置，两头的 9 和 0 是复制出来给进位用的。
 *
 * 为什么需要它们：9 → 0 如果直接滚到 0 号格，鼓会从 9 倒着滑回 0，
 * 穿过 8、7、6…，看着像数字在往回数；真正的里程表是「9 之后接 0」，
 * 只滚一格。复制一个 0 放在末尾，先滚到那儿，落定后再无动画跳回开头，
 * 视觉上就只有一格，而且下次从 0 起步也是对的。退格（0 → 9）同理，用开头那个 9。
 */
const CELLS = '9\n0\n1\n2\n3\n4\n5\n6\n7\n8\n9\n0'
const HEAD = 1
const POS_0 = HEAD
const POS_9 = HEAD + 9
const TAIL_0 = 11
const HEAD_9 = 0
/** 和 .odo-strip 的 transition 对齐，稍微多留一点余量 */
const ROLL_MS = 520
const CELL_EM = 1.16

function Digit({ v }: { v: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  // 初次渲染直接排在正确格位；千季列表不能在每个数字挂载时强制回流。
  // 样式保持初始值不变，后续过渡和进位由 place 接管。
  const [initial] = useState(v)
  const prev = useRef(v)
  const snap = useRef<number | null>(null)

  const place = (pos: number, animate: boolean) => {
    const el = ref.current
    if (!el) return
    const y = `translateY(${-pos * CELL_EM}em)`
    if (animate) {
      el.style.transform = y
      return
    }
    // 无动画落位：关掉过渡、写入、强制回流、再打开，避免下一次改动被吞
    el.style.transition = 'none'
    el.style.transform = y
    void el.offsetHeight
    el.style.transition = ''
  }

  useEffect(() => {
    const from = prev.current
    prev.current = v

    if (from === v) return

    if (snap.current) {
      window.clearTimeout(snap.current)
      snap.current = null
      // 上一轮的进位还没落定就又变了：先无动画归位，再从真正的格位滚
      place(from + HEAD, false)
    }

    if (from === 9 && v === 0) {
      place(TAIL_0, true)
      snap.current = window.setTimeout(() => {
        snap.current = null
        place(POS_0, false)
      }, ROLL_MS)
      return
    }
    if (from === 0 && v === 9) {
      place(HEAD_9, true)
      snap.current = window.setTimeout(() => {
        snap.current = null
        place(POS_9, false)
      }, ROLL_MS)
      return
    }
    place(v + HEAD, true)
  }, [v])

  useEffect(() => () => {
    if (snap.current) window.clearTimeout(snap.current)
  }, [])

  return (
    <span className="odo">
      <span className="odo-strip" ref={ref} style={{ transform: `translateY(${-(initial + HEAD) * CELL_EM}em)` }}>{CELLS}</span>
    </span>
  )
}

interface Props {
  value: number
  /** 预留位数：避免 9→10 时整行宽度突然变一下 */
  digits?: number
}

/** 行内集数：多位数就并排多个滚筒 */
export default function Odometer({ value, digits }: Props) {
  const n = Math.max(0, Math.floor(value))
  const chars = String(n).split('')
  const reserve = Math.max(chars.length, digits ?? 0)

  return (
    <span
      className="odo-group"
      role="img"
      aria-label={String(n)}
      style={{ minWidth: `${(reserve * 0.62).toFixed(2)}em` }}
    >
      {/*
       * key 从右往左数：个位永远是同一个节点，9→10 时只有最高位是新挂的。
       * 按 index 做 key 的话，9→10 会把原来那个「9」直接改成「1」，
       * 看上去像数字往回滚了一格，而不是前面多出一位。
       */}
      {chars.map((c, i) => (
        <Digit key={chars.length - i} v={Number(c)} />
      ))}
    </span>
  )
}
