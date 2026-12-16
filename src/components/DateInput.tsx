import { useEffect, useState } from 'react'
import { parseWatchDate, relativeDate, toInputValue, type WatchDate } from '@/lib/watchdate'

interface Props {
  value: string
  onChange: (value: string) => void
  /** 带「今天/昨天/本月/今年」快捷按钮 */
  quick?: boolean
}

type Precision = WatchDate['precision']

const LABEL: Record<Precision, string> = { day: '日', month: '月', year: '年' }

function precisionOf(value: string): Precision {
  return parseWatchDate(value)?.precision ?? 'day'
}

function withPrecision(value: string, next: Precision): string {
  const wd = parseWatchDate(value)
  const now = new Date()
  const y = wd ? new Date(wd.ts).getFullYear() : now.getFullYear()
  const m = wd ? new Date(wd.ts).getMonth() + 1 : now.getMonth() + 1
  const mm = String(m).padStart(2, '0')
  if (next === 'year') return String(y)
  if (next === 'month') return `${y}-${mm}`
  const d = wd && wd.precision === 'day' ? new Date(wd.ts).getDate() : now.getDate()
  return `${y}-${mm}-${String(d).padStart(2, '0')}`
}

/**
 * 日期输入：日/月/年三种精度用原生控件，不再让用户手打格式。
 * value 本身就是精度信息（2026 / 2026-11 / 2026-11-28），切换时自动补齐或截断。
 */
export default function DateInput({ value, onChange, quick = false }: Props) {
  const [precision, setPrecision] = useState<Precision>(() => precisionOf(value))

  /*
   * 值本身带着精度，外部把它换成另一种精度时按钮得跟上。
   * 不加这段的话，同一份控件被复用来编辑另一条记录（比如补记里删掉中间一行，
   * 后面的行整体上移）时，chips 还停在「日」而值是「2026-11」，
   * 于是 date 输入框拿到一个非法值，界面直接空掉。
   * 只认解析得出来的值：年份框逐位输入时中间态（「2」）不该把控件切成日精度。
   */
  const parsed = parseWatchDate(value)?.precision
  useEffect(() => {
    if (parsed && parsed !== precision) setPrecision(parsed)
  }, [parsed, precision])

  const switchTo = (next: Precision) => {
    setPrecision(next)
    onChange(withPrecision(value, next))
  }

  const current = value || toInputValue({ ts: Date.now(), precision })

  return (
    <div className="date-input">
      <div className="date-precision">
        {(Object.keys(LABEL) as Precision[]).map((p) => (
          <button
            key={p}
            className={`lt-chip${precision === p ? ' on' : ''}`}
            onClick={() => switchTo(p)}
          >
            {LABEL[p]}
          </button>
        ))}
      </div>
      {precision === 'day' && (
        <input
          type="date"
          value={current.slice(0, 10)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {precision === 'month' && (
        <input
          type="month"
          value={current.slice(0, 7)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {precision === 'year' && (
        <input
          type="number"
          min="1900"
          max="2200"
          value={current.slice(0, 4)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {quick && (
        <div className="hist-quick">
          <button onClick={() => { setPrecision('day'); onChange(relativeDate(0)) }}>今天</button>
          <button onClick={() => { setPrecision('day'); onChange(relativeDate(-1)) }}>昨天</button>
          <button onClick={() => {
            setPrecision('month')
            onChange(toInputValue({ ts: Date.now(), precision: 'month' }))
          }}>本月</button>
          <button onClick={() => {
            setPrecision('year')
            onChange(toInputValue({ ts: Date.now(), precision: 'year' }))
          }}>今年</button>
        </div>
      )}
    </div>
  )
}
