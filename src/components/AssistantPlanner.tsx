import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, RefreshCw, Save, Undo2 } from 'lucide-react'
import { db } from '@/db'
import { changePlannerRules, plannerDiff, revisePlanner, wantsCapacity, type PlannerDraft } from '@/lib/assistantPlanner'
import { plannerLibrary, type PlannerLibrary, type PlannerRules } from '@/lib/assistantPlannerData'
import { plannerCapacity } from '@/lib/assistantPlannerCapacity'
import { readPlannerDraft, savePlannerDraft } from '@/lib/assistantPlannerStorage'
import { currentPlanMonth, readMonthPlan } from '@/lib/monthPlan'
import { readBiliTimeline, weekdayOf } from '@/lib/updateCalendar'
import { useLive } from '@/lib/useLive'
import type { SeasonRow } from '@/types'
import { daySummary, rulesSummary, DayCard, PlannerControls, type RowMap } from './AssistantPlannerCards'
import './assistantPlanner.css'

interface Props {
  rows: SeasonRow[]
  request: string
  preferences: string[]
  onOpen: (row: SeasonRow) => void
}

type SavePreview = ReturnType<typeof readPlannerDraft> & { remove: boolean }
function Changes({ before, after, rows }: { before: PlannerDraft | null; after: PlannerDraft; rows: RowMap }) {
  const { changes, rulesChanged } = plannerDiff(before, after)
  return <div className="ap-diff">
    {rulesChanged && <p>条件：{before && `${rulesSummary(before.rules, rows)} → `}{rulesSummary(after.rules, rows)}</p>}
    {!rulesChanged && !changes.length && <p>与原稿相同。</p>}
    {changes.map(({ date, from, to }) => <div key={date}>
      <strong>{date}</strong>
      {from && <small>原：{daySummary(from, rows)}</small>}
      <p>现：{daySummary(to, rows)}</p>
    </div>)}
  </div>
}

function Capacity({ draft, library }: { draft: PlannerDraft; library: PlannerLibrary }) {
  const [result, setResult] = useState<ReturnType<typeof plannerCapacity> | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    db.logs.toArray().then(logs => {
      if (active) setResult(plannerCapacity(draft, library, logs))
    }).catch(() => {
      if (active) { setFailed(true); setResult(plannerCapacity(draft, library, [])) }
    })
    return () => { active = false }
  }, [draft, library])
  if (!result) return <p role="status">正在核对观看记录…</p>
  const { minutes, confirmed, estimated, unknown, range, shortest, longest, pace, usual, days } = result
  return <section className="ap-note" aria-label="按我的时间估算">
    <strong>已播候选 · {confirmed + estimated ? `约 ${minutes} 分钟` : '暂无可用时长'}</strong>
    <p>分集依据 {confirmed} 项，填写估算 {estimated} 项。未知 {unknown} 项未计入，不含未播内容。</p>
    {range ? <p>按每项 {shortest}–{longest} 分钟、逐日预算及集数上限，长短两种情景约 {range[0]}–{range[1]} 项。未填预算的日期不计。</p> : <p>填写可用时间和时长后，可按整集估算容量。</p>}
    <small>{failed ? '观看记录暂时不可用。' : `近 28 个完整日，按日精度记录去重：活跃 ${pace.active} 天，净推进 ${pace.net} 集。`}
      {usual ? `按四周各周净推进的高低值折算 ${days} 天，约 ${usual[0]}–${usual[1]} 集，不代表已确认的播放时间。` : '有效样本不足，只做情景估算。'}</small>
  </section>
}

export default function AssistantPlanner({ rows, request, preferences, onOpen }: Props) {
  const month = currentPlanMonth()
  const plan = useLive(() => readMonthPlan(month).catch(() => null), [month])
  const byId = useMemo(() => new Map(rows.map(row => [row.season.id, row])), [rows])
  const library = useMemo(() => plannerLibrary(rows, new Set(plan?.map(e => e.seasonId)), Date.now(), readBiliTimeline()), [rows, plan, request])
  const handled = useRef<string | null>(null)
  const [draft, setDraft] = useState<PlannerDraft | null>(null)
  const [before, setBefore] = useState<PlannerDraft | null>(null)
  const [preview, setPreview] = useState<SavePreview | null>(null)
  const [notice, setNotice] = useState('')
  const [capacity, setCapacity] = useState(false)
  const [showAll, setShowAll] = useState(true)
  const [page, setPage] = useState(0)

  function show(next: PlannerDraft, message = '') {
    const { changes, rulesChanged } = plannerDiff(draft, next)
    if (draft && !changes.length && !rulesChanged) {
      setNotice(message || '草稿未变。锁定日保持原样；也可以展开日期手动调整。')
      return
    }
    setBefore(draft)
    setDraft(next)
    setPage(0)
    setShowAll(!draft || !changes.length || changes.length === next.days.length)
    setPreview(null)
    setNotice(message)
    setCapacity(false)
  }
  function undo() {
    if (before) setDraft(before)
    setPreview(null)
    setBefore(null)
    setShowAll(true)
    setCapacity(false)
    setPage(0)
    setNotice('已保留原安排。')
  }
  function savePreview(remove = false) {
    try {
      const current = readPlannerDraft()
      if (remove && current.raw == null) return setNotice('还没有保存过草稿。')
      setNotice('')
      setPreview({ ...current, remove })
    } catch { setNotice('无法访问本机存储，当前草稿仍保留在对话里。') }
  }
  function confirmSave() {
    if (!preview || !draft) return
    try {
      savePlannerDraft(preview.remove ? null : draft, preview.raw)
      setNotice(preview.remove ? '本机草稿已清除，当前试排不变。' : '已保存到本机，仅保存这份安排。')
      if (!preview.remove) { setBefore(null); setShowAll(true); setPage(0) }
    } catch (e) {
      setNotice(e instanceof Error && !(e instanceof DOMException) ? e.message : '本机存储不可用，未保存。')
    }
    setPreview(null)
  }
  function update(text: string) {
    setPreview(null)
    if (draft && /取消重排|撤销上一步|保留原(?:稿|安排)|放弃修改|取消修改/.test(text)) return undo()
    if (draft && /^(?:清除|删除)(?:本机|已保存的)?(?:安排)?草稿/.test(text)) return savePreview(true)
    if (draft && /^(?:保存|更新|覆盖)(?:这份|当前|本机|安排|观看|原有|原)?(?:安排|草稿|方案|计划)*[。！!]*$/.test(text.trim())) return savePreview()
    try {
      if (/(?:恢复|读取|打开).{0,6}(?:草稿|已保存的安排)/.test(text)) {
        const saved = readPlannerDraft()
        if (saved.draft) return show(saved.draft, '已恢复保存的原稿，未按新进度自动重排。')
        setNotice(saved.raw ? '本机草稿格式无法读取。' : '还没有保存过草稿。')
        if (!draft) setDraft(revisePlanner(null, '', library))
        return
      }
      const next = revisePlanner(draft, text, library, preferences)
      if (wantsCapacity(text)) {
        const diff = plannerDiff(draft, next)
        if (diff.changes.length || diff.rulesChanged) show(next)
        setCapacity(true)
      } else show(next)
    } catch (e) {
      setNotice(e instanceof DOMException ? '无法读取本机草稿。' : e instanceof Error ? e.message : '请核对日期和可用时间。')
      if (!draft) setDraft(revisePlanner(null, '', library))
    }
  }
  // 对话宿主持有同一个实例；番库、偏好或布局重绘都不重放上一轮请求。
  useEffect(() => {
    if (plan === undefined || request === handled.current) return
    handled.current = request
    update(request)
  }, [request, plan])

  if (!draft) return <p role="status">{notice || '正在核对本月计划…'}</p>
  const change = (rules: PlannerRules) => show(changePlannerRules(draft, rules, library))
  const { days } = draft
  const changes = before ? plannerDiff(before, draft).changes : []
  const dates = new Set(changes.map(change => change.date))
  const visible = showAll ? days : days.filter(day => dates.has(day.date))
  const view = visible.slice(page, page + 7)
  const weekend = days.length === 2 && weekdayOf(days[0].date) === 6 && weekdayOf(days[1].date) === 7
  return <section className="assistant-planner" aria-label="观看安排草稿">
    <header>
      <strong><CalendarDays size={18} /> {days[0].date}{days.length > 1 && ` 至 ${days.at(-1)!.date}`}</strong>
      <p>按日试排 · 只是草稿，不会自动顺延、加月计划或记集。</p>
      <small>{rulesSummary(draft.rules, byId)}</small>
      {plan === null && <small>本月计划暂时读不到，未据此排序。</small>}
    </header>
    <p role="status">{notice}</p>
    {before && <div className="ap-note">
      <details open={changes.length <= 2 || undefined}>
        <summary>本次差异 · {changes.length} 天</summary>
        <Changes before={before} after={draft} rows={byId} />
      </details>
      <div className="ap-actions">
        <button type="button" onClick={undo}><Undo2 size={15} />取消重排</button>
        {!!changes.length && changes.length < days.length && <button type="button" onClick={() => { setShowAll(!showAll); setPage(0) }}>{showAll ? '只看变动' : '查看全部日期'}</button>}
      </div>
    </div>}
    <PlannerControls key={JSON.stringify([days[0].date, days.at(-1)!.date, draft.rules.estimates, draft.rules.bySeason])}
      draft={draft} library={library} update={update} change={change} onOpen={onOpen} />
    <div className="ap-actions">
      <button type="button" onClick={() => setCapacity(!capacity)}>{capacity ? '收起估算' : '按我的时间估算'}</button>
      <button type="button" onClick={() => update('换一组')}>换一组</button>
      <button type="button" onClick={() => update('重排剩余日期')}><RefreshCw size={15} />重排剩余日期</button>
    </div>
    {capacity && <Capacity draft={draft} library={library} />}
    {view.map(day => <DayCard key={[day.date, day.budget, day.limit, day.rest].join(':')} day={day} rows={byId} today={library.today} onOpen={onOpen} update={update} />)}
    {visible.length > 7 && <div className="ap-line">
      <button type="button" disabled={!page} onClick={() => setPage(page - 7)}>前 7 天</button>
      <small>{page + 1}–{page + view.length} / {visible.length}</small>
      <button type="button" disabled={page + 7 >= visible.length} onClick={() => setPage(page + 7)}>后 7 天</button>
    </div>}
    {weekend && !days[0].locked && !days[0].rest && <button className="ap-soft" type="button" onClick={() => update('周六空着，保留周日')}>周六空着，保留周日</button>}
    <div className="ap-actions">
      <button type="button" className="ap-soft" onClick={() => savePreview()}><Save size={15} />保存草稿</button>
      <button type="button" onClick={() => update('恢复草稿')}>恢复草稿</button>
      <button type="button" className="ap-link" onClick={() => savePreview(true)}>清除本机草稿</button>
    </div>
    {preview && <section className="ap-box" aria-label="本机草稿确认">
      <strong>{preview.remove ? '仅清除本机保存的安排？' : preview.raw ? '更新本机草稿 · 差异' : '新建本机草稿 · 预览'}</strong>
      {preview.raw && !preview.draft && <p>原草稿无法读取，确认后无法找回。</p>}
      {preview.remove ? <p>不会影响当前试排、月计划或观看记录。</p> : <Changes before={preview.draft} after={draft} rows={byId} />}
      <div className="ap-actions">
        <button type="button" className="ap-soft" onClick={confirmSave}>{preview.remove ? '确认清除' : '确认保存'}</button>
        <button type="button" onClick={() => setPreview(null)}>取消</button>
      </div>
    </section>}
  </section>
}
