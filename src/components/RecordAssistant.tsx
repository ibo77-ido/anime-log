import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, CalendarPlus, ChevronRight, Send, X } from 'lucide-react'
import { liveQuery } from 'dexie'
import type { ShelfRecord } from '@/lib/mediaShelf'
import type { LocalKey } from '@/lib/r7'
import { beijingDate } from '@/lib/updateCalendar'
import {
  confirmPlan, previewPlan, readFacts, scopeRecords, versionName,
  type AssistantFacts, type PlanPreview, type RecordFact,
} from '@/lib/recordAssistant'
import { answerRecords } from '@/lib/recordAssistantAnswers'
import './recordAssistant.css'

interface Props {
  ids: string[]
  shelf: ShelfRecord[]
  onClose: () => void
  onOpen: (id: LocalKey) => void
  onCalendar: (day: string) => void
  onAnime: () => void
}

export default function RecordAssistant(props: Props) {
  const { ids, shelf } = props
  const scope = useMemo(() => scopeRecords(ids, shelf), [ids, shelf])
  return <Session {...props} scope={scope}/>
}

function Session({ ids, scope, onClose, onOpen, onCalendar, onAnime }: Props & { scope: ShelfRecord[] }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const position = useRef<{ top: number; focus: HTMLElement | null }>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [busy, wait] = useState(false)
  const [selection, select] = useState(() => scope.map(row => row.id))
  const chosen = useMemo(() => new Set(selection), [selection])
  const rows = useMemo(() => scope.filter(row => chosen.has(row.id)), [scope, chosen])
  const missing = new Set(ids).size - scope.length
  useEffect(() => {
    // 移除后即使同 ID 再恢复，也要由本人重新勾选。
    if (rows.length !== selection.length) select(rows.map(row => row.id))
  }, [rows, selection])
  useLayoutEffect(() => {
    const el = dialog.current!
    const body = el.querySelector<HTMLElement>('.ra-body')!
    const last = position.current
    if (!last && document.activeElement instanceof HTMLElement) opener.current = document.activeElement
    el.showModal()
    if (last) {
      body.scrollTop = last.top
      if (last.focus?.isConnected) last.focus.focus({ preventScroll: true })
    }
    return () => {
      const focus = document.activeElement
      position.current = { top: body.scrollTop, focus: focus instanceof HTMLElement && el.contains(focus) ? focus : null }
      el.close()
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true })
    }
  }, [])
  return <dialog className="ra" ref={dialog} aria-labelledby="ra-title" aria-describedby="ra-privacy"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <header><div><h2 id="ra-title"><BookOpen size={19}/>书架助手</h2>
      <small id="ra-privacy">本机规则问答 · 不联网、不上传，不调用模型</small></div>
      <button type="button" aria-label="关闭书架助手" disabled={busy} onClick={onClose}><X size={18}/></button>
    </header>
    <div className="ra-bar">
      <strong aria-live="polite">已选 {rows.length} / {scope.length} 个版本</strong>
      <button type="button" disabled={busy} onClick={onAnime}>切换到番剧助手<ChevronRight size={15}/></button>
    </div>
    <div className="ra-body">
      {!!missing && <p role="status">{missing} 项已失效或身份不唯一，未纳入。</p>}
      {!!scope.length && <details className="ra-scope"><summary>调整当前范围</summary>
        <fieldset disabled={busy} aria-label="选择询问版本">
          <div className="ra-row"><button type="button" onClick={() => select(scope.map(r => r.id))}>全选本范围</button>
            <button type="button" onClick={() => select([])}>清空选择</button></div>
          <div className="ra-list">{scope.map(row => <label key={row.id}>
            <input type="checkbox" checked={chosen.has(row.id)} onChange={e => select(e.target.checked
              ? [...selection, row.id] : selection.filter(id => id !== row.id))}/>{versionName(row)}</label>)}</div>
        </fieldset>
      </details>}
      {!rows.length ? <p role="status">当前范围为空，不会扩大到全库。{scope.length ? '请先勾选要询问的版本。' : '请返回作品库选择有效版本。'}</p>
        : <Questions key={JSON.stringify(rows.map(r => r.id))} rows={rows} busy={busy} wait={wait} onOpen={onOpen} onCalendar={onCalendar}/>}
    </div>
  </dialog>
}

interface QueryProps extends Pick<Props, 'onOpen' | 'onCalendar'> {
  rows: ShelfRecord[]
  busy: boolean
  wait: (busy: boolean) => void
}

function Questions({ rows, busy, wait, onOpen, onCalendar }: QueryProps) {
  const [data, load] = useState<{ rows: ShelfRecord[]; facts: AssistantFacts } | null>()
  const [retry, refresh] = useState(0)
  const [draft, type] = useState('')
  const [question, ask] = useState('')
  const [day, choose] = useState(() => beijingDate(Date.now()))
  const [preview, show] = useState<PlanPreview>()
  const [saved, report] = useState<{ day: string; count: number }>()
  const [error, fail] = useState('')
  const [limit, more] = useState(6)
  const lock = useRef(false)
  const review = useRef<HTMLDivElement>(null)
  const trigger = useRef<'suggested' | 'manual' | null>(null)
  const suggested = useRef<HTMLButtonElement>(null)
  const manual = useRef<HTMLButtonElement>(null)
  const composing = useRef(false)
  const facts = data?.rows === rows ? data.facts : undefined
  const answer = useMemo(() => facts && answerRecords(facts, question), [facts, question])
  useEffect(() => {
    const sub = liveQuery(() => readFacts(rows)).subscribe({
      next: facts => load({ rows, facts }), error: () => load(null),
    })
    return () => sub.unsubscribe()
  }, [rows, retry])
  useLayoutEffect(() => {
    if (preview) review.current?.focus()
    else if (trigger.current) {
      const previous = trigger.current === 'suggested' ? suggested.current ?? manual.current : manual.current
      trigger.current = null
      previous?.focus({ preventScroll: true })
    }
  }, [preview])
  function reset() { show(undefined); report(undefined); fail('') }
  function submit(text: string) {
    if (!facts || busy) return
    ask(text.trim()); type(''); more(6); reset()
  }
  function prepare(items: RecordFact[], date: string, source: 'suggested' | 'manual') {
    if (busy) return
    reset()
    try {
      const next = previewPlan(items, date)
      choose(date); trigger.current = source; show(next)
    }
    catch { fail('请核对计划日期与选择。') }
  }
  async function save() {
    if (!preview || !facts || lock.current) return
    lock.current = true
    wait(true); fail('')
    try {
      const count = await confirmPlan(preview, rows.map(row => row.id))
      ask('已有计划')
      report({ count, day: preview.day })
    } catch { fail('未保存。记录可能已变化或存储不可用，请核对版本和计划后重新预览。') }
    finally { lock.current = false; wait(false); show(undefined) }
  }
  if (data === null) return <p role="alert">未能读取本机记录。<button type="button" onClick={() => { load(undefined); refresh(r => r + 1) }}>重试</button></p>
  if (!answer || !facts) return <p role="status">正在核对已选版本…</p>
  const pending = preview?.targets.filter(t => !t.scheduled).length ?? 0
  const lines = answer.lines ?? []
  return <>
    <fieldset className="ra-ask" disabled={busy} aria-label="本机问答">
      <form onSubmit={e => { e.preventDefault(); if (!composing.current && draft.trim()) submit(draft) }}>
        <input type="text" aria-label="询问已选作品" autoComplete="off" maxLength={240} value={draft}
          placeholder="例如：把这版安排到周六" onChange={e => { type(e.target.value); show(undefined) }}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
          onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || composing.current)) e.preventDefault() }}/>
        <button className="ra-primary" disabled={!draft.trim()} aria-label="提问" type="submit"><Send size={17}/></button>
      </form>
      <div className="ra-row">{['我的进度', '接着看什么', '我的意愿', '已有计划', '作品关系'].map(q =>
        <button key={q} type="button" aria-pressed={q === question} onClick={() => submit(q)}>{q}</button>)}</div>
    </fieldset>
    <section aria-label="本机回答" className="ra-answer">
      {question && <div className="ra-question">{question}</div>}
      <p role="status">{answer.summary}</p>
      {lines.slice(0, limit).map((line, i) => <p key={i} className="ra-fact">{line}</p>)}
      {answer.items.slice(0, limit).map(item => <article key={item.id} className="ra-fact">
        <button type="button" disabled={busy} onClick={() => onOpen(item.key)}>{item.name}<ChevronRight size={16}/></button>
        <div>{item.position} <span>意愿 · {item.label}</span></div>
        {!!item.days.length && <details><summary>计划 · {item.days[0]}{item.days.length > 1 ? ` 等 ${item.days.length} 天` : ''}</summary>
          <div className="ra-row">{item.days.map(date => <button type="button" key={date} disabled={busy} onClick={() => onCalendar(date)}>{date}</button>)}</div>
        </details>}
      </article>)}
      {Math.max(lines.length, answer.items.length) > limit && <button type="button" onClick={() => more(limit + 12)}>显示更多</button>}
      {answer.planDay && !preview && !saved && <button type="button" ref={suggested} className="ra-primary" disabled={busy}
        onClick={() => prepare(answer.items, answer.planDay!, 'suggested')}>预览建议 · {answer.items.length} 个版本</button>}
    </section>
    <section className="ra-plan" aria-label="我的计划">
      {!preview ? <div className="ra-row"><label>计划日期 · 北京时间<input type="date" required value={day} disabled={busy}
        onChange={e => { choose(e.target.value); reset() }}/></label>
        <button type="button" ref={manual} disabled={busy || !day} onClick={() => prepare(answer.planDay ? answer.items : facts.items, day, 'manual')}>
          <CalendarPlus size={16}/>{answer.planDay ? `自选日期 · 预览建议 ${answer.items.length} 项` : `预览已选 ${rows.length} 项`}</button>
      </div> : <div ref={review} tabIndex={-1} role="group" aria-label="计划预览">
        <strong>计划预览 · {preview.day}（北京时间）</strong>
        <p>新增 {pending} 项，跳过已有 {preview.targets.length - pending} 项。只加计划，不改位置和意愿。</p>
        <ul className="ra-list">{preview.targets.map(t => <li key={t.id}>{t.name} · {t.scheduled ? '已有计划' : '待加入'}</li>)}</ul>
        <div className="ra-row"><button type="button" disabled={busy} onClick={reset}>取消预览</button>
          {pending ? <button type="button" className="ra-primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '确认加入计划'}</button>
            : <button type="button" onClick={() => onCalendar(preview.day)}>查看日程</button>}</div>
      </div>}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{saved.day} · {saved.count ? `已加入 ${saved.count} 项` : '均已安排，无需重复添加'}。
        <button type="button" onClick={() => onCalendar(saved.day)}>查看日程</button></p>}
    </section>
  </>
}
