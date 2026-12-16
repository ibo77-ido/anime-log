import { useEffect, useState } from 'react'
import { readPref, writePref } from '@/lib/prefs'
import { followUpBrief, queryWatchSchedule, type ScheduleResult } from '@/lib/watchArrangement'
import { beijingDate } from '@/lib/updateCalendar'
import type { SeasonRow } from '@/types'

const preference = 'anime-log-assistant-follow-up'

export default function AssistantFollowUp({ rows, onOpenCalendar }: { rows: SeasonRow[]; onOpenCalendar: (date: string) => void }) {
  const [enabled, setEnabled] = useState(() => readPref<'on' | 'off'>(preference, 'off', ['on', 'off']) === 'on')
  const [schedule, setSchedule] = useState<ScheduleResult>()
  const [failure, setFailure] = useState(false)

  useEffect(() => {
    if (!enabled) return
    const request = new AbortController()
    const load = () => {
      setFailure(false)
      void queryWatchSchedule(rows, request.signal).then(value => { if (!request.signal.aborted) setSchedule(value) })
        .catch(() => { if (!request.signal.aborted) setFailure(true) })
    }
    load()
    return () => request.abort()
  }, [enabled, rows])

  const changes = enabled && schedule ? followUpBrief(rows, schedule) : []
  const coverageLimited = schedule?.sources.some(source => !source.available || source.partial || source.stale)
  const date = schedule?.entries[0]?.date ?? beijingDate(Date.now())

  return <section className="assistant-sources" aria-label="追更提醒">
    <label><input type="checkbox" checked={enabled} onChange={event => {
      const checked = event.target.checked
      setEnabled(checked)
      writePref(preference, checked ? 'on' : 'off')
      if (!checked) { setSchedule(undefined); setFailure(false) }
    }} /> 显示改期和积压提醒</label>
    {enabled && <>
      {changes.length > 0 && <ul>{changes.map(change => <li key={change.key}><b>{change.title}</b> · {change.evidence}</li>)}</ul>}
      {failure ? <p>暂时读不到追更排期。</p> : !schedule ? <p role="status">正在检查追更排期…</p>
        : <>
          {changes.length === 0 && <p>已取得的资料里没有发现改期或至少 3 集的积压。</p>}
          {coverageLimited && <p className="assistant-muted">部分来源使用缓存或覆盖有限。</p>}
        </>}
      {changes.length > 0 && <button type="button" className="data-btn" onClick={() => onOpenCalendar(date)}>查看周历</button>}
    </>}
  </section>
}
