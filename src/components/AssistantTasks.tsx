import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Clock3, History, Inbox, LoaderCircle, MessageCircle } from 'lucide-react'
import { readAssistantHistory, receiptRetention, type AssistantReceipt } from '@/lib/assistantReceipt'
import { recordHandoff, taskLabel, taskNeedsReview } from '@/lib/assistantTaskPlanner'
import { useLive, useLiveError } from '@/lib/useLive'
import { relativeDate, todayText } from '@/lib/watchdate'
import type { SeasonRow } from '@/types'
import { ReceiptBlock, stamp, TaskDetails, taskSummary, type TaskControls } from './AssistantTasksDetails'
import './assistantTasks.css'

interface Props {
  rows: SeasonRow[]
  initialDate?:string
  allowWrites?:boolean
  focusId?: string
  onOpen: (row: SeasonRow) => void
  onResume: () => void
  pending?: string
  busy: boolean
}

function taskStatus(entry: AssistantReceipt, now: number) {
  const { task } = entry
  if (!task) return entry.result.handoff ? '原生交接' : entry.undoneAt ? '已撤销' : '助手回执'
  if (task.state === 'completed') return task.lines.some(line => line.receiptId) ? '已核对' : '未写入'
  if (task.state === 'cancelled') return '已取消'
  if (task.state === 'paused') return '已暂停'
  return taskNeedsReview(task, now) ? '需要重核' : '等我确认'
}

function EntryList({ entries, history, controls, focus }: {
  entries: AssistantReceipt[]; history: Map<string, AssistantReceipt>; controls: TaskControls; focus: (id: string) => void
}) {
  const [limit, setLimit] = useState(3)
  return <div className="at-list">
    {entries.slice(0, limit).map(entry => {
      const { task, result } = entry
      const status = taskStatus(entry, controls.now)
      return <button type="button" className="at-entry" key={entry.id} onClick={() => focus(entry.id)}>
        <span>
          <small>{status} · {stamp(entry.savedAt)}</small>
          <strong>{task ? taskLabel(task) : result.handoff ?? result.message.split('\n')[0]}</strong>
          {task && <span>{taskSummary(task, history)}</span>}
          {task?.reason && <span>{task.reason}</span>}
          {result.handoff && <span>已交由原页面，结果由你核对</span>}
          {entry.undoneAt && <span>{stamp(entry.undoneAt)} 撤销</span>}
        </span>
        <ChevronRight aria-hidden="true" size={18} />
      </button>
    })}
    {entries.length > limit && <button type="button" className="at-more" onClick={() => setLimit(limit + 10)}>更多记录 · 另有 {entries.length - limit} 条</button>}
  </div>
}

function HistoryList({ initialDate, entries, history, controls, focus }: {
  initialDate?:string;
  entries: AssistantReceipt[]; history: Map<string, AssistantReceipt>; controls: TaskControls; focus: (id: string) => void
}) {
  const [date, setDate] = useState(initialDate ?? '')
  const [hidden, setHidden] = useState(false)
  // 按日期只列实际回执，不使用草案日期替代写入时间；撤销发生日也可追溯。
  const filtered = entries.filter(entry => date ? !entry.task && (todayText(new Date(entry.savedAt)) === date ||
    (!!entry.undoneAt && todayText(new Date(entry.undoneAt)) === date)) : entry.task ?
    entry.task.state === 'completed' || entry.task.state === 'cancelled' : !entry.result.taskId || !history.has(entry.result.taskId))
  return <section>
    <div className="at-heading">
      <h3><History size={18} />历史</h3>
      <button type="button" aria-expanded={!hidden} onClick={() => setHidden(!hidden)}>{hidden ? '显示历史' : '隐藏历史'}</button>
    </div>
    {!hidden && <>
      <small>本机只保留最近 7 天的回执。隐藏历史不改变番库。</small>
      <div className="at-filter">
        <input type="date" aria-label="按本地操作日期查回执" value={date} max={todayText()} onChange={e => setDate(e.currentTarget.value)} />
        <button type="button" onClick={() => setDate(relativeDate(-1))}>昨天</button>
        {date && <button type="button" onClick={() => setDate('')}>全部</button>}
      </div>
      {date && date <= todayText(new Date(controls.now - receiptRetention)) && <p className="at-hint">所选日期部分或全部超出保留期，无法据此判断是否有操作。</p>}
      {filtered.length ? <EntryList key={date} entries={filtered} history={history} controls={controls} focus={focus} />
        : <p className="at-empty">{date ? '该日期没有可查回执。' : '暂无历史记录。'}</p>}
    </>}
  </section>
}

export default function AssistantTasks({ initialDate,allowWrites=true,rows, focusId, onOpen, onResume, pending, busy }: Props) {
  const [id, setId] = useState(focusId)
  const [error, setError] = useState('')
  const [working, setWorking] = useState('')
  const [now, setNow] = useState(Date.now)
  const writing = useRef(false)
  const header = useRef<HTMLButtonElement>(null)
  const all = useLive(readAssistantHistory)
  const loadError = useLiveError()
  const rowIndex = useMemo(() => new Map(rows.filter(r => r.work.deletedAt == null).map(r => [r.season.id, r])), [rows])
  const entries = useMemo(() => all?.filter(r => r.savedAt >= now - receiptRetention ||
    r.task?.state === 'ready' || r.task?.state === 'paused') ?? [], [all, now])
  const history = new Map(entries.map(r => [r.id, r]))
  const focused = id && history.get(id)
  const waiting = entries.filter(r => r.task?.state === 'ready' || r.task?.state === 'paused')
  useEffect(() => { setId(focusId); setError('') }, [focusId])
  useEffect(() => {
    // 失效只改变预览状态，绝不在挂载、切换分区或重开时重放操作。
    const tick = () => setNow(Date.now())
    const timer = window.setInterval(tick, 15000)
    window.addEventListener('focus', tick)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [])
  useEffect(() => {
    if (id && focused) header.current?.focus({ preventScroll: true })
  }, [id, !!focused])

  function focus(value?: string) {
    setId(value)
    setError('')
    setNow(Date.now())
  }
  async function run(operation: () => Promise<unknown>, label = '正在保存核对状态') {
    if (writing.current || busy) return
    writing.current = true
    setError('')
    setWorking(label)
    try { await operation() }
    catch (e) { setError(e instanceof Error && e.name !== 'QuotaExceededError' ? e.message : '本机存储不可用，请检查剩余空间后重新核对。') }
    finally { writing.current = false; setWorking(''); setNow(Date.now()) }
  }
  const controls: TaskControls = {
    disabled: !allowWrites || busy || !!working, rows: rowIndex, run, now, focus,
    open: row => { onOpen(row); recordHandoff(`打开详情 · ${row.work.title} · ${row.season.label}`) },
  }

  return <section className="assistant-tasks" aria-label="助手任务" aria-busy={!!working}>
    <div className="at-notices" aria-live="polite">
      {!allowWrites && <p>助手写入已停用，仅供查看。</p>}
      {working && <p><LoaderCircle size={16} />{working}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    {!all ? <p role="status">{loadError ? '暂时不能读取任务，请检查本机存储后重试。' : '正在读取本机任务…'}</p> : id ? <>
      <button className="at-back" type="button" ref={header} onClick={() => focus()} disabled={!!working}><ArrowLeft size={16} />全部任务</button>
      {!focused ? <p>找不到该任务，或回执已超过 7 天保留期。</p>
        : focused.task ? <TaskDetails key={focused.id} task={focused.task} history={history} controls={controls} />
          : <ReceiptBlock key={focused.id} receipt={focused} controls={controls} />}
    </> : <>
      {(busy || working) && <section>
        <h3><LoaderCircle size={18} />进行中</h3>
        <p>{working || '对话正在处理请求。'}</p>
        {busy && <button type="button" onClick={onResume}>返回对话查看</button>}
      </section>}
      <section>
        <h3><Clock3 size={18} />等我确认</h3>
        {pending && <button type="button" className="at-entry" onClick={onResume} disabled={!!working}>
          <span><small>原对话 · 等待处理</small><strong>{pending}</strong><span>返回对话继续</span></span><MessageCircle size={18} />
        </button>}
        {waiting.length ? <EntryList entries={waiting} history={history} controls={controls} focus={focus} />
          : !pending && <p className="at-empty"><Inbox size={18} />没有等待确认的操作。</p>}
      </section>
      <HistoryList initialDate={initialDate} entries={entries} history={history} controls={controls} focus={focus} />
    </>}
  </section>
}
