import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Pencil, Plus } from 'lucide-react'
import { dismissPreview, editMemory, saveInbox, savePreference, setTemporary, type MemoryPreview } from '@/lib/assistantMemory'
import { deadline } from '@/lib/assistantMemoryRules'
import { maxMemoryLength, type FeedbackKind, type InboxItem, type MemoryEntry } from '@/lib/assistantMemoryStore'

export function localTime(at: number) {
  return new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}

export function Toggle({ checked, label, onChange }: { checked: boolean; label: string; onChange: () => void }) {
  return <button type="button" className="am-switch" role="switch" aria-label={label} aria-checked={checked} onClick={onChange}>
    <span>{checked && <Check size={12} strokeWidth={3} aria-hidden />}</span>
  </button>
}

export type Report = (error: string | null, message: string) => void

/** 保留在当前卡片里确认，避免在窄屏助手上再叠一个模态。 */
export function Confirm({ label, children, action, report, done }: {
  label: string; children: ReactNode; action: () => string | null; report: Report; done: string
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (open) cancel.current?.focus() }, [open])
  function close() {
    setOpen(false)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  if (!open) return <button type="button" className="am-danger" ref={trigger} onClick={() => setOpen(true)}>{label}</button>
  return <div className="am-confirm" role="group" aria-label={label} onKeyDown={e => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close() }
  }}>
    <p>{children}</p>
    <div className="am-actions">
      <button type="button" ref={cancel} onClick={close}>取消</button>
      <button type="button" className="am-danger am-outline" onClick={() => {
        const error = action()
        report(error, done)
        if (!error) close()
      }}>确认{label}</button>
    </div>
  </div>
}

interface EditorProps {
  report: Report
  mode: 'inbox' | 'preference' | 'temporary'
  entry?: MemoryEntry
  item?: InboxItem
  preview?: MemoryPreview
  habit?: string
}

export function Editor({ mode, report, entry, item, preview, habit }: EditorProps) {
  const inbox = mode === 'inbox', temporary = mode === 'temporary'
  const editing = !!(entry || item)
  const initial = entry?.text ?? item?.title ?? preview?.text ?? habit ?? ''
  const initialClue = item?.clue ?? preview?.clue ?? ''
  const [open, setOpen] = useState(!!preview)
  const [text, setText] = useState(initial)
  const [clue, setClue] = useState(initialClue)
  const [kind, setKind] = useState<FeedbackKind>(entry?.feedback?.kind ?? '不感兴趣')
  const [term, setTerm] = useState('keep')
  const [error, setError] = useState<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const editor = useRef<HTMLDivElement>(null)
  const subject = inbox ? '作品名' : temporary ? '本次要求' : '偏好内容'
  const label = editing ? '编辑' : habit ? '确认为偏好' : preview ? '继续核对' : inbox ? '暂存作品' : '新增'
  const submit = editing ? '保存修改' : inbox ? '确认暂存' : temporary ? '仅这次使用' : '保存偏好'
  const existing = entry ? entry.until : deadline(text.trim())
  const until = term === 'keep' ? existing : deadline(term)

  function collapse() {
    setOpen(false)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  function reset() {
    setText(initial); setClue(initialClue); setTerm('keep'); setError(null)
    if (entry?.feedback) setKind(entry.feedback.kind)
    if (preview) dismissPreview(preview.id)
    collapse()
  }
  function save() {
    const error = inbox ? saveInbox(text, clue, item ?? preview)
      : entry ? editMemory(entry, { text, until, kind })
      : temporary ? setTemporary(text, until) : savePreference(text, until, preview ?? (habit ? 'habit' : undefined))
    if (error) { setError(error); return }
    report(null, editing ? '已保存修改。' : inbox ? '已暂存，未加入番库。' : temporary ? '已设为本次要求。' : '偏好已保存在本机。')
    if (!preview) reset()
  }
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
      e.preventDefault(); e.stopPropagation(); collapse()
    }
  }
  if (!open) return <button type="button" className="am-link" ref={trigger} aria-label={label === '新增' ? `新增${subject}` : label}
    onClick={() => { setOpen(true); requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>('input, select')?.focus()) }}>
    {editing ? <Pencil size={14} aria-hidden /> : <Plus size={16} aria-hidden />}{label}
  </button>
  return <div ref={editor} role="group" aria-label={label + subject} className="am-editor" onKeyDown={onKeyDown}>
    {entry?.feedback ? <label>推荐反馈
      <select value={kind} onChange={e => setKind(e.target.value as FeedbackKind)}>
        <option>不感兴趣</option><option>看过了</option>
      </select>
    </label> : <label>{subject}
      <input type="text" maxLength={maxMemoryLength} value={text} autoComplete="off" onChange={e => setText(e.target.value)}
        placeholder={inbox ? '填写片名或季度' : temporary ? '如：今晚想看轻松一点' : '如：优先国漫、日常题材'} />
    </label>}
    {inbox ? <label>来源线索（选填）
      <input type="text" maxLength={maxMemoryLength} value={clue} autoComplete="off" onChange={e => setClue(e.target.value)} placeholder="如：朋友推荐，等完结再考虑" />
    </label> : <label>有效期
      <select value={term} onChange={e => setTerm(e.target.value)}>
        <option value="keep">{existing !== null ? `至 ${localTime(existing)}` : temporary ? '本次对话' : '长期，直到删除'}</option>
        {existing !== null && <option value="none">{temporary ? '本次对话' : '长期，直到删除'}</option>}
        <option>今天结束</option><option>本周结束</option><option>本月结束</option>
      </select>
    </label>}
    {temporary && <small>对话结束时提前失效。</small>}
    {error && <p role="alert" className="am-danger">{error}</p>}
    <div className="am-actions">
      <button type="button" onClick={reset}>{preview ? '放弃预览' : '取消'}</button>
      <button type="button" className="am-primary" disabled={!text.trim()} onClick={save}>{submit}</button>
    </div>
  </div>
}
