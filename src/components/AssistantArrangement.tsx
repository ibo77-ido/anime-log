import { useRef, useState } from 'react'
import type { ActionReply } from '@/lib/assistantRegistry'
import { prepareMonthPlanConfirmation } from '@/lib/assistantMonthPlan'
import { currentPlanMonth, monthPlanLabel, readMonthPlan } from '@/lib/monthPlan'
import { scheduleLabel } from '@/lib/assistantSchedule'
import { useLive } from '@/lib/useLive'
import { allocateViewingTime } from '@/lib/watchArrangement'
import type { SeasonRow } from '@/types'

interface Props {
  arrangement: Extract<ActionReply, { kind: 'arrangement' }>
  onOpenWork: (row: SeasonRow) => void
  onOpenCalendar: (date: string) => void
  onPreview: (reply: ActionReply) => void
}

export default function AssistantArrangement({ arrangement, onOpenWork, onOpenCalendar, onPreview }: Props) {
  const { args, date, schedule } = arrangement
  const month = currentPlanMonth(schedule.now)
  const live = useLive(() => readMonthPlan(month), [month])
  const planned = live && new Set(live.map(entry => entry.seasonId))
  const candidates = planned ? arrangement.candidates.map(candidate => ({ ...candidate, inPlan: planned.has(candidate.id) }))
    .sort((a, b) => args.priority === 'monthPlan' ? Number(b.inPlan) - Number(a.inPlan) : 0) : arrangement.candidates
  const recommendation = useRef<HTMLDivElement>(null)
  const [estimate, setEstimate] = useState('')
  const [estimatedMinutes, setEstimatedMinutes] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const allocated = args.minutes && estimatedMinutes ? allocateViewingTime(candidates, args.minutes, estimatedMinutes) : []
  const day = schedule.entries[0]
  const incomplete = schedule.sources.some(source => !source.available || source.partial || source.stale)
  const minutesForPlan = estimatedMinutes === null ? 0 : candidates.filter(candidate => candidate.inPlan && !candidate.movie)
    .reduce((total, candidate) => total + candidate.pending * estimatedMinutes, 0)
  const chosen = candidates.filter(candidate => selected.includes(candidate.id) && !candidate.inPlan)

  function preview() {
    if (!chosen.length) return
    const confirmation = prepareMonthPlanConfirmation(month, chosen.map(candidate => candidate.row))
    onPreview({ kind: 'confirm', message: `加入 ${monthPlanLabel(month)} 补番计划`, confirmation: {
      ...confirmation, back: () => arrangement,
    } })
  }

  const totalMinutes = allocated.reduce((sum, item) => sum + item.minutes, 0)
  const first = estimatedMinutes === null ? candidates[0] : allocated[0]?.candidate
  const visible = expanded ? candidates : candidates.slice(0, 4)
  const rationale = first?.inPlan && args.priority === 'monthPlan' ? '优先补本月计划'
    : first?.released ? '当天已更新' : '有已播内容可接着看'

  return <div className="assistant-arrangement">
    <p className="assistant-muted">{date} · 北京时间{args.minutes && ` · 可用 ${args.minutes} 分钟`}</p>
    <div className="assistant-key-result" ref={recommendation} tabIndex={-1}>
      <span>{estimatedMinutes !== null ? '预算内建议' : '优先推荐'}</span>
      {first ? <><strong>{first.title}</strong><p>{allocated.length
        ? `先看 ${allocated[0].episodes} 集 · ${allocated.length > 1 ? `整份安排约 ${totalMinutes} 分钟` : `约 ${totalMinutes} 分钟`}`
        : first.movie ? `有正片可看 · ${rationale}` : `已播待看 ${first.pending} 集 · ${rationale}`}</p></>
        : <strong>{estimatedMinutes !== null ? '按这个估算，没有能放进预算的整集' : '目前没有已确认待看的季度'}</strong>}
    </div>
    {args.minutes && candidates.some(candidate => !candidate.movie) ? <div className="assistant-estimate">
      {estimatedMinutes === null ? <p className="assistant-muted">缺少可核实的分集时长。输入估算后，才会按预算算集数。</p>
        : <p className="assistant-muted">使用你填写的每集 {estimatedMinutes} 分钟估算，不是实际时长。</p>}
      <form className="assistant-actions" onSubmit={event => {
        event.preventDefault()
        setEstimatedMinutes(Number(estimate))
        recommendation.current?.focus({ preventScroll: true })
        recommendation.current?.scrollIntoView({ block: 'start' })
      }}>
        <label htmlFor="assistant-estimate">每集估算分钟</label>
        <input id="assistant-estimate" type="number" min={1} max={180} step={1} required value={estimate}
          onChange={event => { setEstimate(event.target.value); setEstimatedMinutes(null) }} />
        <button type="submit" className="data-btn" disabled={!estimate}>按估算安排</button>
      </form>
      {minutesForPlan > args.minutes && <p className="assistant-muted">按你的估算，本月计划里的已播待看集数超出这次预算。</p>}
    </div> : args.minutes && candidates.length > 0 ? <p className="assistant-muted">目前只有时长未知的正片候选，无法按分钟安排。</p> : null}
    {candidates.length > 0 && <>
      <h4>{allocated.length > 1 ? '具体怎么排' : '可选季度'}</h4>
      <ul className="assistant-rows">{visible.map(candidate => {
        const item = allocated.find(item => item.candidate.id === candidate.id)
        const evidence = [item ? `建议先看 ${item.episodes} 集 · 约 ${item.minutes} 分钟`
          : candidate.movie ? '正片待看 · 时长未知' : `已播待看 ${candidate.pending} 集`, candidate.inPlan && '已在本月计划'].filter(Boolean).join(' · ')
        return <li key={candidate.id} className="assistant-arrangement-row">
          <button className="assistant-row" type="button" onClick={() => onOpenWork(candidate.row)}><span>{candidate.title}</span><small>{evidence}</small></button>
          {!candidate.inPlan && <label><input type="checkbox" aria-label={`加入计划 ${candidate.title}`} checked={selected.includes(candidate.id)}
            onChange={event => setSelected(current => event.target.checked ? [...current, candidate.id] : current.filter(id => id !== candidate.id))} /> 加入计划</label>}
        </li>
      })}</ul>
      {candidates.length > 4 && <button type="button" className="assistant-quiet" onClick={() => setExpanded(!expanded)}>{expanded ? '收起其他季度' : `再看 ${candidates.length - 4} 个候选`}</button>}
      {candidates.some(candidate => !candidate.inPlan) && <button type="button" className="data-btn primary assistant-plan-action" disabled={chosen.length === 0} onClick={preview}>
        预览加入本月计划{chosen.length ? ` · ${chosen.length} 季` : ''}
      </button>}
    </>}
    <details className="assistant-extra">
      <summary>当天追更与排期{day?.entries.length ? ` · ${day.entries.length} 条` : ''}</summary>
      {day?.entries.length ? <ul className="assistant-rows">
        {day.entries.slice(0, 8).map(entry => <li className="assistant-row" key={entry.key}>
          <span>{entry.title}</span><small>{scheduleLabel(entry, date, schedule.now)}</small>
        </li>)}
      </ul> : <p>{incomplete ? '已取得的排期里没有匹配，部分来源覆盖有限。' : '当天没有查到匹配的排期。'}</p>}
      {day && <button type="button" className="data-btn" onClick={() => onOpenCalendar(date)}>到周历看完整排期</button>}
    </details>
    <details className="assistant-extra">
      <summary>为什么这样安排 · 来源与时间</summary>
      <p>{args.priority === 'monthPlan' ? '先补本月计划，再看当天已发布和最近观看的季度。' : '先看当天已发布的作品，再考虑最近观看的季度。'} 未确认发布的排期不计入可看集数。</p>
      <ul>{schedule.sources.map(source => <li key={source.name}>{source.name} · {!source.available ? '暂时读不到' :
        [source.stale && '上次缓存', source.partial && '覆盖有限', 'reference' in source && '周期参考'].filter(Boolean).join(' · ') || '可用'}
        {source.fetchedAt && ` · ${new Date(source.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`}</li>)}</ul>
    </details>
  </div>
}
