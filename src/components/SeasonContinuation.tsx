import { useEffect, useState } from 'react'
import { startNextSeason, type ProgressCompletion } from '@/lib/progress'
import { manualContinuation, setManualContinuation } from '@/lib/seasonContinuation'
import './seasonContinuation.css'

export function ContinuationSetting() {
  const [manual, setManual] = useState(manualContinuation)
  const [error, setError] = useState(false)
  useEffect(() => {
    const refresh = () => setManual(manualContinuation())
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])

  return <section className="settings-shelf" aria-label="动画接续">
    <label>
      <input type="checkbox" checked={manual} onChange={e => {
        const enabled = e.currentTarget.checked
        const saved = setManualContinuation(enabled)
        if (saved) setManual(enabled)
        setError(!saved)
      }} />
      试用手动接续
    </label>
    <p className="data-sub">本季完成后，由我决定是否开始下一季。关闭时，同一作品中唯一相邻且标为想看的正季会自动转为在追。两种方式都不会记入下一季集数。</p>
    {error && <p role="alert">本机没有保存这项设置，请检查浏览器存储后重试。</p>}
  </section>
}

export function ContinuationAction({ completion, title, disabled }: {
  completion?: ProgressCompletion; title?: string; disabled?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const next = completion?.next
  if (!completion || !next?.manual) return null
  const start = async () => {
    if (busy || disabled) return
    setBusy(true)
    try {
      setNotice(await startNextSeason(completion)
        ? '「' + next.label + '」已转为在追，未记集数'
        : '接续条件已变化，请到作品详情重新核对')
    } catch {
      setNotice('接续未保存，请到作品详情核对')
    } finally { setBusy(false) }
  }
  return <div className="season-continuation">
    {title && <small>{title}</small>}
    {notice ? <span role="status">{notice}</span> : <>
      <button type="button" disabled={busy || disabled} onClick={start}>开始{next.label}</button>
      <button type="button" disabled={busy} onClick={() => setNotice('暂不接续')}>暂不</button>
    </>}
  </div>
}
