import { ChevronRight, Radio } from 'lucide-react'
import CandidateCover from './CandidateCover'
import { scheduleRowName } from '@/lib/scheduleView'
import { isQuiet, visibleMessages } from '@/lib/assistantBriefing'
import { eventDetail, eventEvidence, eventKey, isBroadcast } from '@/lib/assistantBriefingEvents'
import { useBriefing, useBriefingTime } from '@/lib/assistantBriefingStore'
import type { SeasonRow } from '@/types'
import './assistantSubscriptions.css'

interface Props {
  rows: SeasonRow[]
  onOpenCalendar: (date: string) => void
  onOpenSettings?: () => void
}

export default function AssistantFollowUp({ rows, onOpenCalendar, onOpenSettings }: Props) {
  const state = useBriefing()
  const now = useBriefingTime(state)
  if (state.paused || !state.rules.length || isQuiet(state.quiet, now)) return null
  const changes = visibleMessages(state, rows, now).filter(m => isBroadcast(m.kind)).slice(0, 2)
  if (!changes.length) return null
  const first = changes.find(change => state.rules.find(rule => rule.id === change.ruleId)?.action === 'locate')
  return <section className="brief-news" aria-label="作品动态">
    <div className="ai-title brief-heading">
      <h3><Radio size={17} aria-hidden="true" />作品动态</h3>
      {first && <button type="button" onClick={() => onOpenCalendar(first.date)}>查看周历<ChevronRight size={14} aria-hidden="true" /></button>}
    </div>
    <div className="brief-news-list">
      {changes.map(message => {
        const row = rows.find(r => r.season.id === message.target)!
        const title = scheduleRowName(row)
        const locate = state.rules.find(rule => rule.id === message.ruleId)?.action === 'locate'
        const detail = message.before ? `${eventDetail(message.before)} → ${eventDetail(message)}` : eventDetail(message)
        const content = <>
          <CandidateCover item={{ title, source: row.season.source, cover: row.season.coverUrl || row.work.coverUrl }} className="brief-cover" />
          <span className="brief-copy"><b>{title}</b><small>{detail.replace(`${message.date} · `, '')}</small></span>
          <time dateTime={message.date}>{message.date.slice(5).replace('-', '/')}</time>
        </>
        return locate ? <button className="brief-news-row" key={eventKey(message)} title={eventEvidence(message)} type="button"
          aria-label={`${title}，${eventEvidence(message)}，查看周历`} onClick={() => onOpenCalendar(message.date)}>{content}</button>
          : <div className="brief-news-row" key={eventKey(message)} title={eventEvidence(message)}>{content}</div>
      })}
    </div>
    <div className="brief-news-foot">
      {state.limited && <small>部分来源暂不可用或覆盖有限</small>}
      {onOpenSettings && <button type="button" onClick={onOpenSettings}>消息与订阅</button>}
    </div>
  </section>
}
