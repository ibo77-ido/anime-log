import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, CalendarPlus, History, Network as NetworkIcon, X } from 'lucide-react'
import { db } from '@/db'
import type { LocalKey, Network } from '@/lib/r7'
import { useLive } from '@/lib/useLive'
import { edgeLabel } from '@/lib/network'
import { setPlan } from '@/lib/workConnections'
import { planDates } from '@/lib/planDates'
import { validPlanDay } from '@/lib/r7Week'
import { beijingDate, shiftDate, weekdayOf } from '@/lib/updateCalendar'
import { WEEKDAY_NAMES } from '@/lib/weeklyCalendar'
import './workActions.css'

interface Actions {
  graph: Network; target: LocalKey; onGraph: (id: LocalKey) => void; onPlan: (id: LocalKey) => void
  onOpen: (id: LocalKey) => void; onHistory?: () => void
}
export default function WorkActions({ graph, target, onGraph, onOpen, onPlan, onHistory }: Actions) {
  const related = graph.edges.filter(e => e.status === 'confirmed' && (e.from === target || e.to === target))
  const [revealed, reveal] = useState(false)
  useLayoutEffect(() => reveal(false), [target])
  return <section className="r7-work-actions" aria-label="作品联动">
    {onHistory && <div>
      <button type="button" onClick={() => onGraph(target)}><NetworkIcon size={16}/>作品关系网</button>
      <button type="button" onClick={() => onPlan(target)}><CalendarPlus size={16}/>加计划</button>
      <button type="button" onClick={onHistory}><History size={16}/>记录</button>
    </div>}
    {!!related.length && <div>
      <button type="button" aria-expanded={revealed} onClick={() => reveal(!revealed)}>{revealed ? '收起' : '揭示'} {related.length} 条已确认关系</button>
      {revealed && related.slice(0, 3).map(edge => {
        const reverse = edge.to === target
        const id = reverse ? edge.from : edge.to
        const node = graph.nodes.find(n => n.id === id)
        return node && <button key={edge.id} type="button" onClick={() => node.collected ? onOpen(id as LocalKey) : onGraph(target)}>
          {edgeLabel(edge.kind, reverse)} · {node.title} {node.edition}</button>
      })}
    </div>}
  </section>
}

interface PlanProps {
  target: LocalKey; day?: string; title: string; onClose: () => void; onCalendar: (day: string) => void
}

const weekday = (day: string) => `周${WEEKDAY_NAMES[weekdayOf(day) - 1]}`

export function PlanEditor({ target, day: initial, title, onClose, onCalendar }: PlanProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const [today, setToday] = useState(() => beijingDate(Date.now()))
  const [selected, choose] = useState(initial)
  const day = selected ?? today
  const valid = validPlanDay(day)
  const [cancelDay, confirmCancel] = useState('')
  const [error, fail] = useState('')
  const [note, report] = useState('')
  const [busy, wait] = useState(false)
  const plans = useLive(() => db.personalPlans.where('target').equals(target).toArray(), [target])
  const dates = [...new Set(plans?.filter(p => !p.deletedAt && validPlanDay(p.day)).map(p => p.day))].sort()
  const scheduled = dates.includes(day)
  const confirming = scheduled && cancelDay === day

  // 跨北京午夜只刷新快选和默认日期，不移动手选或日程传入的日期。
  useEffect(() => {
    const refresh = () => setToday(beijingDate(Date.now()))
    const midnight = Date.parse(`${shiftDate(today, 1)}T00:00:00+08:00`)
    const timer = window.setTimeout(refresh, midnight - Date.now())
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [today])
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])

  function change(value: string) {
    choose(value)
    confirmCancel('')
    fail('')
    report('')
  }

  async function save(remove: boolean) {
    if (busy || !valid || !plans || remove !== scheduled || (remove && !confirming)) return
    change(day)
    wait(true)
    try {
      await setPlan(target, day, remove)
      report(`${day} · ${remove ? '已取消计划' : '已加入日程'}`)
    } catch (e) { fail(e instanceof Error ? e.message : '未能保存计划') }
    finally { wait(false) }
  }

  return <dialog ref={ref} aria-labelledby="r7-plan-title" className="r7-plan" onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <header><h2 id="r7-plan-title">我的计划</h2><button type="button" aria-label="关闭计划" onClick={onClose} disabled={busy}><X size={18}/></button></header>
    <strong>{title}</strong>
    <label htmlFor="r7-plan-day">计划日期 · 北京时间</label>
    <div className="r7-plan-quick" role="group" aria-label="日期快选">
      {planDates(today).map(({ label, day: date }) => <button type="button" key={date} disabled={busy}
        aria-pressed={date === day} onClick={() => change(date)}>
        <span>{label} · {weekday(date)}</span>
        <time dateTime={date}>{date}</time>
        {dates.includes(date) && <small>已安排</small>}
      </button>)}
    </div>
    <input id="r7-plan-day" type="date" required value={day} disabled={busy} onChange={e => change(e.target.value)}/>
    <p>只安排这一天，不修改进度，也不代表平台已更新。</p>
    {!!dates.length && <details open={dates.length === 1}>
      <summary>已有 {dates.length} 天计划</summary>
      {dates.map(d => <div key={d} className="r7-plan-existing">
        <button type="button" disabled={busy} aria-pressed={d === day} onClick={() => change(d)}>{d} · {weekday(d)}</button>
        <button type="button" disabled={busy} aria-label={`查看 ${d} 的日程`} onClick={() => onCalendar(d)}>
          去日程<ArrowUpRight size={16} aria-hidden="true"/>
        </button>
      </div>)}
    </details>}
    {error && <p role="alert">{error}</p>}
    <p role="status" className={confirming ? 'r7-plan-warning' : undefined}>
      {confirming ? `确定取消 ${day} 的计划？` : note || (scheduled ? `${day} · 已有计划` : '')}
    </p>
    <footer>
      {scheduled && <button type="button" disabled={busy} onClick={() => {
        change(day)
        if (!confirming) confirmCancel(day)
      }}>{confirming ? '保留计划' : '取消这天的计划'}</button>}
      {confirming
        ? <button type="button" className="r7-plan-warning" disabled={busy} onClick={() => save(true)}>确认取消</button>
        : <button type="button" className={scheduled ? 'r7-save' : undefined} disabled={!valid || busy} onClick={() => onCalendar(day)}>查看日程</button>}
      {!scheduled && <button type="button" className="r7-save" onClick={() => save(false)} disabled={!plans || !valid || busy}>加入日程</button>}
    </footer>
  </dialog>
}
