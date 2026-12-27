import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, History, ImageDown } from 'lucide-react'
import { readReviewHistory, reviewScope } from '@/lib/assistantReviewHistory'
import type { SeasonRow } from '@/types'
import { useLive, useLiveError } from '@/lib/useLive'
import { reviewRange, reviewSource, shiftDay, shiftMonth } from '@/lib/review'
import { watchDayKey } from '@/lib/watchdate'
import {
  analyzeReview, parseReviewRequest, reviewLabels, reviewMetrics, reviewZones, validReviewRange, zoneLabel,
  type ReviewMode, type ReviewSelection,
} from '@/lib/assistantReview'
import { ReviewCharts, ReviewComparison } from './AssistantReviewCharts'
import AssistantReviewPreview from './AssistantReviewPreview'
import './assistantReview.css'

interface Props { rows: SeasonRow[]; request: string; onHistory: () => void; fullLibrary?: boolean }

function PeriodPicker({ value, change, now }: { value: ReviewSelection; change: (value: ReviewSelection) => void; now: Date }) {
  const { key, from, to, timeZone } = value
  const valid = validReviewRange(value)
  function choose(next: ReviewMode, offset = 0) {
    if (next === 'custom') return change({ ...value, key: next })
    const base = offset && valid ? from : watchDayKey(timeZone)(now.getTime())
    const day = next === 'week' ? shiftDay(base, 7 * offset) : shiftMonth(base, (next === 'month' ? 1 : 12) * offset)
    change({ ...value, key: next, ...reviewRange(next, day) })
  }
  const choices = [...new Set([...Object.values(reviewZones), ...(timeZone ? [timeZone] : [])])]
  const unit = key === 'week' ? '周' : key === 'month' ? '月' : '年'
  return <div className="ar-picker">
    <div className="ar-row"><strong>观看记录</strong>
      <select aria-label="观看时区" value={timeZone ?? ''} onChange={e => {
        const zone = e.target.value || undefined
        const oldToday = watchDayKey(timeZone)(now.getTime())
        const follow = key !== 'custom' && reviewRange(key, oldToday).from === from
        change({ ...value, timeZone: zone, ...(follow ? reviewRange(key, watchDayKey(zone)(now.getTime())) : {}) })
      }}>
        <option value="">本地日期</option>{choices.map(zone => <option key={zone} value={zone}>{zone}</option>)}
      </select>
    </div>
    <div className="ar-tabs" role="group" aria-label="回顾周期">
      {(['week', 'month', 'year', 'custom'] as const).map((mode, i) =>
        <button type="button" key={mode} aria-pressed={key === mode} onClick={() => choose(mode)}>{['周', '月', '年', '自选'][i]}</button>)}
    </div>
    {key === 'custom' ? <div className="ar-dates">
      <label>开始日期<input type="date" value={from} min="1900-01-01" max="2200-12-31" onChange={e => change({ ...value, from: e.target.value })} /></label>
      <label>结束日期（含）<input type="date" value={to} min="1900-01-01" max="2200-12-31" onChange={e => change({ ...value, to: e.target.value })} /></label>
    </div> : <div className="ar-navigate">
      <button type="button" aria-label={`上一${unit}`} disabled={!valid || from <= '1900-01-01'} onClick={() => choose(key, -1)}><ChevronLeft size={17} /></button>
      <span>{from} 至 {to}</span>
      <button type="button" aria-label={`下一${unit}`} disabled={!valid || to >= '2200-12-31'} onClick={() => choose(key, 1)}><ChevronRight size={17} /></button>
    </div>}
  </div>
}

function ReviewContent({ scope, request, onHistory }: Pick<Props, 'request' | 'onHistory'> & { scope: string | null }) {
  const [now, setNow] = useState(() => new Date())
  const [chosen, setChosen] = useState<ReviewSelection | null>(null)
  const selection = useMemo(() => chosen ?? parseReviewRequest(request, now), [chosen, request, now])
  const [preview, setPreview] = useState(false)
  const exportButton = useRef<HTMLButtonElement>(null)
  const data = useLive(() => readReviewHistory(scope), [scope])
  const error = useLiveError()
  const limited = scope !== null
  const timeZone = selection.timeZone
  const today = useMemo(() => {
    try { return watchDayKey(timeZone)(now.getTime()) } catch { return null }
  }, [timeZone, now])
  useEffect(() => {
    if (!today) return
    const refresh = () => {
      const date = new Date()
      if (watchDayKey(timeZone)(date.getTime()) !== today) setNow(date)
    }
    const id = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(id); window.removeEventListener('focus', refresh) }
  }, [today, timeZone])
  const source = useMemo(() => data && today ? reviewSource(data.logs, data.seasons, data.works, timeZone) : null, [data, timeZone, today])
  const report = useMemo(() => source && validReviewRange(selection) ? analyzeReview(source, selection, now) : null, [source, selection, now])
  if (!today) return <div className="assistant-review"><p role="alert">无法识别时区「{timeZone}」，未生成回顾。</p>
    <button type="button" onClick={() => setChosen({ ...selection, timeZone: undefined })}>改用本地日期</button></div>
  if (!data || !source) return <p role="status">{error ? '读取观看记录失败，请重新打开。' : '正在读取本机观看记录…'}</p>
  const { snapshot, current } = report ?? {}
  return <div className="assistant-review">
    <PeriodPicker value={selection} now={now} change={value => { setPreview(false); setChosen(value) }} />
    {!report || !current || !snapshot ? <p role="alert">请选择有效起止日期，结束日期不能早于开始日期。</p> : <>
      <div className="ar-summary">
        <small>{limited ? `指定范围 · ${snapshot.seasonCount} 季` : '全库'} · {zoneLabel(timeZone)} · 截至 {snapshot.asOf}</small>
        <h3>{selection.key === 'year' && `${selection.from.slice(0, 4)} 年 · `}{reviewLabels[selection.key]}</h3>
        {current.coverage.included ? <p>净推进 <b>{current.episodes} 集</b>，涉及 {current.perSeason.size} 个季度，可归入 {current.perWork.size} 部作品。</p>
          : <p>这段时间没有可归入的观看记录。</p>}
        <dl>{reviewMetrics(report).map(({ key, label, value, unit }) => <div key={key}><dt>{label}</dt><dd>{value}<small>{unit}</small></dd></div>)}</dl>
        {selection.key === 'year' && report.peaks.length > 0 && <p>{report.peaks.slice(0, 3).join('、')}{report.peaks.length > 3 && `等 ${report.peaks.length} 个月`}观看日最多，{report.peaks.length > 1 ? '各' : '共'} {Math.max(...report.trend.map(b => b.value))} 天。</p>}
      </div>
      <div className="ar-actions">
        <button type="button" onClick={onHistory}><History size={16} />原始日志</button>
        {!preview && <button type="button" ref={exportButton} className="ar-primary" onClick={() => setPreview(true)}><ImageDown size={16} />长图预览</button>}
      </div>
      {preview && <>
        <p>勾选“隐藏作品名”时，备注仅自动隐藏本次回顾范围内的完整作品名。备注是自由文本，别名、日期等隐私请在分享前自行核对。</p>
        <AssistantReviewPreview report={report} onCancel={() => {
          setPreview(false)
          requestAnimationFrame(() => exportButton.current?.focus())
        }} />
      </>}
      <details className="ar-evidence">
        <summary>统计依据 · 纳入 {current.coverage.included} 条日志</summary>
        <p>观看记录 · {zoneLabel(timeZone)}。按观看日期归期，旧记录回落到操作时间。周一为周首，起止日期均包含。</p>
        <p>范围内共 {source.logCount} 条历史日志，排除修复、重置、撤销及无效日期 {source.logCount - source.records.length} 条。期内含回收站 {current.coverage.recycled} 条、归属缺失 {current.coverage.unmatched} 条。{!limited && `回收站 ${snapshot.recycled} 部作品仍保留历史，单季删除快照 ${data.trash} 份不计入。`}</p>
        <p>月或年精度只计入完整覆盖的周期：纳入 {current.coverage.uncertain} 条，边界不确定排除 {current.coverage.partial} 条，不当作某天。观看天数只统计仍有净推进的可靠日。</p>
        <p>每季按操作顺序算净推进，作品按 ID 合并。完成按当前「看完」且完成时间在期内的季计，不用追平代替。新收录只计仍在库的作品。</p>
      </details>
      <ReviewComparison report={report} onChange={comparison => { setPreview(false); setChosen({ ...selection, comparison }) }} />
      <ReviewCharts key={`${selection.from}-${selection.to}`} report={report} />
    </>}
  </div>
}

export default function AssistantReview(props: Props) {
  const scope = reviewScope(props.rows, props.fullLibrary)
  // 换范围先卸掉旧数据和长图，不能让 liveQuery 新结果到达前短暂显示上一范围。
  return <ReviewContent key={JSON.stringify([props.request, scope])} scope={scope} request={props.request} onHistory={props.onHistory} />
}
