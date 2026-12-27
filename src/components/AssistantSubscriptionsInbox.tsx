import { useState } from 'react'
import { scheduleRowName } from '@/lib/scheduleView'
import { beijingDate } from '@/lib/updateCalendar'
import { EVENT_KINDS, EVENT_NAMES, eventEvidence, eventKey, type EventKind } from '@/lib/assistantBriefingEvents'
import { isQuiet, manageMessage, visibleMessages, type BriefMessage, type BriefingState } from '@/lib/assistantBriefing'
import { changeBriefing } from '@/lib/assistantBriefingStore'
import type { SeasonRow } from '@/types'

export interface MessageActions {
  onOpenCalendar?: (date: string) => void
  onOpenDoctor: () => void
  onOpenData: () => void
}

function titleOf(target: string, rows: SeasonRow[]) {
  if (target === '@sync') return '设备同步'
  if (target === '@backup') return '备份文件'
  const row = rows.find(r => r.season.id === target)
  return row ? scheduleRowName(row) : '原对象已不在库中'
}

function Muted({ state, rows }: { state: BriefingState; rows: SeasonRow[] }) {
  if (!state.muted.length) return null
  return <details><summary>不再提醒的项目</summary>{state.muted.map(item => {
    let target: string, kind: EventKind
    try { [target, kind] = JSON.parse(item) } catch { return null }
    if (!EVENT_KINDS.includes(kind) || typeof target !== 'string') return null
    return <div key={item} className="brief-line"><span>{titleOf(target, rows)} · {EVENT_NAMES[kind]}</span>
      <button type="button" onClick={() => changeBriefing(s => ({ ...s, muted: s.muted.filter(id => id !== item) }))}>恢复提醒</button></div>
  })}</details>
}

export default function AssistantSubscriptionsInbox({ state, rows, now, onOpenCalendar, onOpenDoctor, onOpenData }:
  MessageActions & { rows: SeasonRow[]; state: BriefingState; now: number }) {
  const [limit, setLimit] = useState(10)
  const [clear, setClear] = useState(false)
  const messages = visibleMessages(state, rows, now)
  const later = visibleMessages(state, rows, now, true)
  const groups = new Map<string, BriefMessage[]>()
  for (const m of messages) {
    const rule = state.rules.find(r => r.id === m.ruleId)!
    const id = rule.frequency === 'instant' ? eventKey(m) : `${m.ruleId}:${m.postedAt}`
    const list = groups.get(id) ?? []
    list.push(m)
    groups.set(id, list)
  }
  const render = (message: BriefMessage, deferred = false) => {
    const locate = state.rules.find(rule => rule.id === message.ruleId)?.action === 'locate'
    const change = (action: Parameters<typeof manageMessage>[2]) => changeBriefing(s => manageMessage(s, message, action, Date.now()))
    return <li key={eventKey(message)}>
      <strong>{titleOf(message.target, rows)}</strong>
      {message.before && <p>更正前：{eventEvidence(message.before)}</p>}
      <p>{message.before && '更正后：'}{eventEvidence(message)}</p>
      <div className="brief-line">
        {locate && (message.kind === 'conflict' ? <button type="button" onClick={onOpenDoctor}>打开体检</button> :
          message.kind === 'sync' || message.kind === 'backup' ? <button type="button" onClick={onOpenData}>数据与同步</button> :
          onOpenCalendar && <button type="button" onClick={() => onOpenCalendar(message.date)}>查看周历</button>)}
        {deferred ? <button type="button" onClick={() => change('restore')}>现在查看</button> :
          <button type="button" onClick={() => change('later')}>稍后查看（1 小时）</button>}
        <button type="button" onClick={() => change('ignore')}>忽略这条</button>
        <button type="button" onClick={() => change('mute')}>不再提醒该项</button>
      </div>
    </li>
  }
  return <div className="brief-inbox">
    <div className="brief-heading"><h4>消息中心</h4>{!!state.messages.length && <button type="button" onClick={() => setClear(true)}>清除消息</button>}</div>
    {clear && <div className="brief-line">含稍后查看与待汇总的消息，不取消订阅。
      <button type="button" onClick={() => { changeBriefing(s => ({ ...s, messages: [] })); setClear(false) }}>确认清除</button>
      <button type="button" onClick={() => setClear(false)}>返回</button></div>}
    {state.paused ? <p>全部订阅已暂停。</p> : <>
      {isQuiet(state.quiet, now) && <p>当前静默中，新消息稍后展示。</p>}
      {!groups.size && <p>{state.limited ? '部分来源暂不可用或覆盖有限，暂无可展示消息。' :
        state.checkedAt ? '暂未发现播出变动。' : '暂无应用内消息。'}</p>}
      {[...groups].slice(0, limit).map(([id, list]) => {
        const rule = state.rules.find(r => r.id === list[0].ruleId)!
        return <div key={id} className="brief-batch">
          <small>{beijingDate(list[0].postedAt!)} · {rule.frequency === 'instant' ? '即时' : rule.frequency === 'daily' ? '日报' : '周报'}</small>
          <ul>{list.map(m => render(m))}</ul>
        </div>
      })}
      {groups.size > limit && <button type="button" onClick={() => setLimit(limit + 10)}>查看更多消息</button>}
      {!!later.length && <details><summary>稍后查看</summary><ul>{later.map(m => render(m, true))}</ul></details>}
    </>}
    <Muted state={state} rows={rows} />
  </div>
}
