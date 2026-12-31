import { useState } from 'react'
import { ArrowUpRight, Check, ChevronDown, Clock3, Undo2 } from 'lucide-react'
import { commitTask, editTask, planCollectedMonth, taskLabel, taskNeedsReview, type AssistantTask, type TaskEdit, type TaskLine } from '@/lib/assistantTaskPlanner'
import { selectionConflict } from '@/lib/assistantTaskPlannerRecords'
import { ContinuationAction } from './SeasonContinuation'
import { undoLabel, undoTaskReceipt } from '@/lib/assistantTaskPlannerUndo'
import type { AssistantReceipt } from '@/lib/assistantReceipt'
import { coverSrc, initialOf } from '@/lib/cover'
import { primarySourceKey } from '@/lib/source'
import { dateKeyOf, parseWatchDate, todayText } from '@/lib/watchdate'
import type { SeasonRow } from '@/types'

export type TaskControls = {
  disabled: boolean
  now: number
  open: (row: SeasonRow) => void
  focus: (id: string) => void
  rows: Map<string, SeasonRow>
  run: (operation: () => Promise<unknown>, label?: string) => void
}

export function stamp(time: number) {
  const date = new Date(time)
  return `${todayText(date)} ${date.toTimeString().slice(0, 5)}`
}

function summary(task: AssistantTask, history: Map<string, AssistantReceipt>) {
  let saved = 0, undone = 0, expired = 0
  for (const line of task.lines) {
    if (!line.receiptId || line.existing) continue
    const receipt = history.get(line.receiptId)
    if (!receipt) expired++
    else if (receipt.undoneAt) undone++
    else saved++
  }
  const existing = task.lines.filter(line => line.existing).length
  const skipped = task.lines.filter(line => line.skipped).length
  return [`${task.lines.length} 行`, saved ? `${task.month ? '新增' : '已记录'} ${saved} 季` : '无生效写入',
    existing && `已有 ${existing} 季`, skipped && `跳过 ${skipped} 行`, undone && `已撤销 ${undone} 季`, expired && `回执过期 ${expired} 季`].filter(Boolean).join(' · ')
}

export function taskSummary(task: AssistantTask, history: Map<string, AssistantReceipt>) {
  const scope = task.lines.slice(0, 2).map(line => line.target?.title ?? line.label).join('、')
  return `${scope}${task.lines.length > 2 ? ' 等' : ''} · ${summary(task, history)}`
}

export function ReceiptBlock({ receipt, controls }: { receipt: AssistantReceipt; controls: TaskControls }) {
  const [confirming, setConfirming] = useState(false)
  const { result, completion, pendingAt, undoneAt, savedAt } = receipt
  const label = undoLabel(receipt, controls.now)
  const targetId = result.progress?.seasonId ?? result.dateEdit?.target.seasonId
  const row = targetId && controls.rows.get(targetId)
  return <section className="at-receipt">
    <small>{result.handoff ? '原生交接' : '操作回执'} · {stamp(savedAt)}{undoneAt ? ` · 已撤销 ${stamp(undoneAt)}` : ''}</small>
    <p>{result.message}</p>
    {result.monthPlan && <ul>
      {result.monthPlan.added.map(target => <li key={target.seasonId}>新增 · {target.title}</li>)}
      {result.monthPlan.existing.map(target => <li key={target.seasonId}>已有 · {target.title}</li>)}
    </ul>}
    {!!result.skipped?.length && <details className="at-evidence"><summary>跳过 {result.skipped.length} 行 · 查看原因</summary>
      {result.skipped.map((reason, i) => <small key={i}>{reason}</small>)}
    </details>}
    {completion && <small>已自动看完{completion.next?.startedVersion != null && ` · 「${completion.next.label}」转为在追`}</small>}
    {completion?.continuationChanged && <small>接续条件已变化，请到详情核对</small>}
    {label && <ContinuationAction key={receipt.id} completion={completion} disabled={controls.disabled} />}
    {label && result.records?.map(record => record.completion?.next?.manual &&
      <ContinuationAction key={record.target.seasonId} completion={record.completion} title={record.target.title} disabled={controls.disabled} />)}
    {pendingAt != null && !undoneAt && <small>已记集，等待自动完结核对。</small>}
    {!!result.monthPlan?.added.length && !undoneAt && !label && <small>不在本月可撤销范围，请核对原月计划。</small>}
    {row && <button type="button" disabled={controls.disabled} onClick={() => controls.open(row)}>打开详情<ArrowUpRight size={15} /></button>}
    {label && result.collection && <button type="button" disabled={controls.disabled} onClick={() => controls.run(async () => {
      controls.focus(await planCollectedMonth(receipt.id))
    }, '正在核对本次新增的季度')}>本次收录 → 月计划预览</button>}
    {label && (confirming ? <div className="at-confirm">
      <p>{label}？{result.monthPlan ? '原有项不变。' : ''}若记录已变化，将停止撤销。</p>
      <div className="at-actions">
        <button type="button" disabled={controls.disabled} onClick={() => setConfirming(false)}>取消</button>
        <button type="button" className="at-danger" disabled={controls.disabled} onClick={() => {
          setConfirming(false)
          controls.run(() => undoTaskReceipt(receipt.id), '正在核对并撤销')
        }}>确认撤销</button>
      </div>
    </div> : <button type="button" className="at-undo" disabled={controls.disabled} onClick={() => setConfirming(true)}><Undo2 size={15} />{label}</button>)}
  </section>
}

function DateEditor({ date, disabled, save, cancel }: {
  date: string; disabled: boolean; save: (date: string) => void; cancel: () => void
}) {
  const [value, setValue] = useState(date)
  const wd = parseWatchDate(value)
  const key = wd && dateKeyOf(wd)
  return <div className="at-edit">
    <label>观看日期 · 本地<input aria-label="观看日期" type="text" autoComplete="off" placeholder="YYYY-MM-DD 或 YYYY-MM" value={value}
      disabled={disabled} onChange={e => setValue(e.currentTarget.value)} /></label>
    <div className="at-actions">
      <button type="button" disabled={disabled} onClick={cancel}>取消编辑</button>
      <button type="button" disabled={disabled || !key || key > todayText()} onClick={() => key && save(key)}>更新预览</button>
    </div>
    {value && (!key || key > todayText()) && <small>请填写有效的非未来日期。</small>}
  </div>
}

function TaskRow({ task, line, index, history, controls, editable, partial, edit, editing, setEditing }: {
  task: AssistantTask; line: TaskLine; index: number; history: Map<string, AssistantReceipt>; controls: TaskControls
  editable: boolean; partial: boolean; edit: (change: TaskEdit) => void; editing: number | null; setEditing: (index: number | null) => void
}) {
  const candidate = line.ref && controls.rows.get(line.ref.seasonId)
  const row = candidate && candidate.work.id === line.ref?.workId && primarySourceKey(candidate.season) === line.ref.source ? candidate : undefined
  const title = line.target?.title ?? line.ref?.title ?? line.label
  const cover = row && coverSrc(row.season.coverUrl ?? row.work.coverUrl, row.season.source, 120, 160)
  const receipt = line.receiptId && history.get(line.receiptId)
  const status = line.existing ? '已有，未重复加入' : line.receiptId ? (!receipt ? '回执已过期' : receipt.undoneAt ? '已撤销' : '已提交')
    : line.skipped ? '已跳过' : task.state === 'cancelled' ? '已取消' : line.blocked ? '待核对' : line.selected ? '已选' : '未选'
  const canEdit = editable && !line.receiptId && !line.existing
  const locked = controls.disabled || editing !== null
  const logs = line.preview?.existing
  return <li className={`at-line${canEdit && line.selected ? ' is-selected' : ''}`}>
    <div className="at-row-head">
      <span className="at-cover" aria-hidden="true">{initialOf(title)}{cover && <img src={cover} alt="" loading="lazy" onError={e => { e.currentTarget.hidden = true }} />}</span>
      <div><small>{index + 1} · {status}{receipt && receipt.result.monthPlan && ' · ' + receipt.result.monthPlan.month}{line.intent && ` · ${line.intent.date || '待填写日期'}`}</small><strong>{title}</strong></div>
      {canEdit && !line.blocked && <label className="at-check"><input type="checkbox" aria-label={`选择${title}`} checked={line.selected} disabled={locked}
        onChange={e => edit({ action: 'select', index, selected: e.currentTarget.checked })} /></label>}
    </div>
    {canEdit && !!line.choices?.length && <label className="at-choice">「{line.label}」匹配到 {line.choices.length} 季
      <select aria-label={`选择${line.label}的季度`} value={line.ref?.seasonId ?? ''} disabled={locked}
        onChange={e => edit({ action: 'choose', index, seasonId: e.currentTarget.value })}>
        <option disabled value="">请选择版本</option>
        {line.choices.map(choice => {
          const item = controls.rows.get(choice.seasonId)
          return <option key={choice.seasonId} value={choice.seasonId}>{choice.title} · {choice.source ?? `本机 ${choice.seasonId.slice(-6)}`}{item && ` · 已看 ${item.season.watchedEps} 集`}</option>
        })}
      </select>
    </label>}
    {line.detail && <p>{line.detail}</p>}
    {line.blocked && <p className="at-hint">{line.blocked}</p>}
    {!!logs?.length && <details className="at-evidence"><summary>已有记录 · {logs[0]}{logs.length > 1 && ` 等 ${logs.length} 条`}</summary>
      {logs.slice(1).map((log, i) => <small key={i}>{log}</small>)}<small>补记会新增记录。若只是日期有误，请在观看记录中更正，不要重复补记。</small>
    </details>}
    {editing === index && line.intent && canEdit && <DateEditor date={line.intent.date} disabled={controls.disabled} cancel={() => setEditing(null)}
      save={date => { setEditing(null); edit({ action: 'date', index, date }) }} />}
    <div className="at-actions">
      {row && <button type="button" disabled={locked} onClick={() => controls.open(row)}>详情<ArrowUpRight size={14} /></button>}
      {canEdit && line.intent && line.ref && editing !== index && <button type="button" disabled={locked} onClick={() => setEditing(index)}>调整日期</button>}
      {canEdit && line.selected && !line.blocked && partial &&
        <button type="button" disabled={locked} onClick={() => controls.run(() => commitTask(task, index), `正在提交第 ${index + 1} 行`)}>只确认此行</button>}
    </div>
  </li>
}

export function TaskDetails({ task, history, controls }: {
  task: AssistantTask; history: Map<string, AssistantReceipt>; controls: TaskControls
}) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const closed = task.state === 'completed'
  const readonly = taskNeedsReview(task, controls.now)
  const selected = task.lines.filter(line => line.selected && !line.receiptId)
  const partial = task.lines.filter(item => !item.receiptId && !item.existing).length > 1
  const conflict = task.kind === 'record' && selectionConflict(selected)
  const more = !expanded && task.lines.length > 3
  const receipts = [...new Set(task.lines.map(line => line.receiptId))].flatMap(id => id && history.has(id) ? [history.get(id)!] : [])
  const edit = (change: TaskEdit) => controls.run(() => editTask(task, change))
  const locked = controls.disabled || (!readonly && editing !== null)
  return <article className="at-detail">
    <header>
      <small>{task.month ? '月计划 · 北京时间' : '观看记录 · 本地日期'} · {stamp(task.createdAt)} 创建</small>
      <h3>{taskLabel(task)}</h3>
      {task.fromCollection && <small>来源：本次收录的新增季度，不包含之前已有的条目。</small>}
      <p>{summary(task, history)}</p>
      {task.reason && <p className="at-hint">{task.reason}</p>}
      {!closed && (readonly ? <div className="at-refresh">
        <small>原预览只读。重新读取当前番库后再确认，不会自动写入。</small>
        <button type="button" className="at-primary" disabled={controls.disabled} onClick={() => { setEditing(null); edit({ action: 'refresh' }) }}>重新核对{task.state === 'ready' ? '预览' : '并继续'}</button>
      </div> : <small><Clock3 size={14} /> 核对后再写入 · 预览有效至 {stamp(task.command.expiresAt).slice(-5)}</small>)}
    </header>
    <ol className="at-lines">
      {(more ? task.lines.slice(0, 3) : task.lines).map((line, i) => <TaskRow key={i} task={task} index={i} line={line} controls={controls}
        history={history} editable={!readonly} partial={partial} edit={edit} editing={editing} setEditing={setEditing} />)}
    </ol>
    {more && <button type="button" className="at-more" onClick={() => setExpanded(true)}>展开全部 {task.lines.length} 行核对<ChevronDown size={16} /></button>}
    {!closed && task.state !== 'cancelled' && <div className="at-submit">
      {!readonly && <small>{more ? '先展开完整清单，或只确认单行。' : conflict || `已选 ${selected.length} 季，批量确认将跳过未选行。`}</small>}
      <div className="at-actions">
        <button type="button" disabled={locked} onClick={() => edit({ action: 'cancel' })}>{receipts.length ? '取消剩余' : '取消任务'}</button>
        {!readonly && <button type="button" disabled={locked} onClick={() => edit({ action: 'pause' })}>暂停</button>}
        {!readonly && !more && <button type="button" className="at-primary" disabled={locked || !selected.length || !!conflict}
          onClick={() => controls.run(() => commitTask(task), '正在复核并提交所选行')}><Check size={16} />确认 {selected.length} 季</button>}
      </div>
    </div>}
    {receipts.map(receipt => <ReceiptBlock key={receipt.id} receipt={receipt} controls={controls} />)}
  </article>
}
