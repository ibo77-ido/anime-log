import { useLayoutEffect, useRef, useState } from 'react'
import { CalendarPlus, History, Network as NetworkIcon, X } from 'lucide-react'
import { db } from '@/db'
import type { LocalKey, Network } from '@/lib/r7'
import { useLive } from '@/lib/useLive'
import { edgeLabel } from '@/lib/network'
import { setPlan } from '@/lib/workConnections'
import { beijingDate } from '@/lib/updateCalendar'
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
export function PlanEditor({ target, day: initial, title, onClose, onCalendar }: PlanProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const [day, choose] = useState(() => initial ?? beijingDate(Date.now()))
  const [error, fail] = useState('')
  const [note, report] = useState('')
  const [busy, wait] = useState(false)
  const plans = useLive(() => db.personalPlans.where('target').equals(target).toArray(), [target])
  const dates = [...new Set(plans?.filter(p => !p.deletedAt).map(p => p.day))].sort()
  const scheduled = dates.includes(day)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  async function save() {
    if (busy || !day || !plans) return
    wait(true); fail('')
    try {
      await setPlan(target, day, scheduled)
      report(`${day} · ${scheduled ? '已取消计划' : '已加入日程'}`)
    } catch (e) { fail(e instanceof Error ? e.message : '未能保存计划') }
    finally { wait(false) }
  }
  function change(value: string) { choose(value); fail(''); report('') }
  return <dialog ref={ref} aria-labelledby="r7-plan-title" className="r7-plan" onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <header><h2 id="r7-plan-title">我的计划</h2><button type="button" aria-label="关闭计划" onClick={onClose} disabled={busy}><X size={18}/></button></header>
    <strong>{title}</strong>
    <label>计划日期 · 北京时间<input type="date" required value={day} disabled={busy} onChange={e => change(e.target.value)}/></label>
    <p>只安排这一天，不修改进度，也不代表平台已更新。</p>
    {!!dates.length && <details><summary>已有 {dates.length} 天计划</summary>{dates.map(d => <button type="button" key={d} onClick={() => change(d)}>{d}</button>)}</details>}
    {error && <p role="alert">{error}</p>}{note && <p role="status">{note}</p>}
    <footer><button type="button" onClick={() => onCalendar(day)} disabled={!day || busy}>查看日程</button>
      <button type="button" className="r7-save" onClick={save} disabled={!plans || !day || busy}>{scheduled ? '取消这天的计划' : '加入日程'}</button></footer>
  </dialog>
}
