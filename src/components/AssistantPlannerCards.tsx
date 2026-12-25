import { useState } from 'react'
import { LockKeyhole, LockKeyholeOpen, SlidersHorizontal } from 'lucide-react'
import { type PlannerDay, type PlannerDraft, type PlannerItem, itemKey, usedMinutes } from '@/lib/assistantPlanner'
import { estimateFor, plannerKinds, plannerPool, plannerPriorities, type PlannerKind, type PlannerLibrary, type PlannerRules } from '@/lib/assistantPlannerData'
import { assistantTitle } from '@/lib/assistant'
import { primarySourceKey } from '@/lib/source'
import { weekdayOf } from '@/lib/updateCalendar'
import type { SeasonRow } from '@/types'

export type RowMap = ReadonlyMap<string, SeasonRow>
const kinds = Object.keys(plannerKinds) as PlannerKind[]
export function dayLabel(date: string) {
  return `周${'一二三四五六日'[weekdayOf(date) - 1]} · ${Number(date.slice(5, 7))} 月 ${Number(date.slice(-2))} 日`
}
function referencedRow(item: PlannerItem, rows: RowMap) {
  const row = rows.get(item.seasonId)
  return row && !row.work.deletedAt && row.work.id === item.workId && row.season.workId === item.workId &&
    primarySourceKey(row.season) === item.source ? row : undefined
}
function episode(item: PlannerItem) {
  return item.kind === 'movie' ? '电影正片' : `${item.kind === 'series' ? '' : plannerKinds[item.kind]}第 ${item.no} 集`
}
export function daySummary(day: PlannerDay | undefined, rows: RowMap) {
  if (!day) return '不在范围内'
  const titles = day.items.map(item => {
    const row = referencedRow(item, rows)
    return `${row ? assistantTitle(row) : '原季度不可用'} ${episode(item)} ${item.estimated ? '估' : ''}${item.minutes} 分`
  })
  return [day.locked && '已锁定', day.budget == null ? '未设预算' : `${day.budget} 分钟`, day.limit != null && `限 ${day.limit} 集`,
    day.rest ? '休息' : titles.join('、') || '留空'].filter(Boolean).join(' · ')
}
export function rulesSummary(rules: PlannerRules, rows: RowMap) {
  const name = (id: string) => rows.has(id) ? assistantTitle(rows.get(id)!) : '原季度不可用'
  return [plannerPriorities[rules.priority], rules.origin && `${rules.origin === 'cn' ? '国产' : '日本'}优先`,
    rules.onlyPlan && '仅本月计划', rules.maxTotal != null && `总集数 ≤ ${rules.maxTotal}（未知不排）`,
    ...kinds.map(k => rules.estimates[k] && `${plannerKinds[k]}估 ${rules.estimates[k]} 分`),
    ...Object.entries(rules.bySeason).map(([id, m]) => `${name(id)}估 ${m} 分`),
    ...rules.omitted.map(k => `排除${plannerKinds[k]}`), ...rules.excluded.map(id => `排除${name(id)}`),
    rules.rotation && `换组 ${rules.rotation}`].filter(Boolean).join(' · ')
}

interface DayProps {
  day: PlannerDay
  rows: RowMap
  today: string
  onOpen: (row: SeasonRow) => void
  update: (text: string) => void
}

export function DayCard({ day, rows, today, onOpen, update }: DayProps) {
  const past = day.date < today
  const date = dayLabel(day.date)
  const used = usedMinutes(day)
  return <section className="ap-box" aria-label={day.date}>
    <div className="ap-line">
      <strong>{date}</strong>
      {!past && <button type="button" className="ap-link" aria-label={`${day.locked ? '解锁' : '锁定'}${date}`} onClick={() => update(`${day.date}${day.locked ? '解锁' : '锁定'}`)}>
        {day.locked ? <LockKeyhole size={15} /> : <LockKeyholeOpen size={15} />}{day.locked ? '已锁定' : '锁定'}</button>}
    </div>
    <small>{day.rest ? '休息' : day.budget === null ? '可用时间未填写' : `${used ? `约 ${used} / ` : ''}${day.budget} 分钟`}
      {day.limit != null && ` · 最多 ${day.limit} 集`}{past && ' · 已过日期，不顺延'}</small>
    {day.items.length === 0 && <p>{day.rest || past || !day.budget ? '留空' : '留空 · 没有可放入的整集'}</p>}
    {day.items.map(item => {
      const row = referencedRow(item, rows)
      const shown = row && row.season.watchedEps >= item.no
      const unconfirmed = row && (row.season.airedEps ?? 0) < item.no
      return <button className="ap-item" key={itemKey(item)} type="button" disabled={!row} onClick={() => row && onOpen(row)}>
        <span>{row ? assistantTitle(row) : '原季度不可用'} · {episode(item)}</span>
        <small>{item.estimated ? `按填写估算约 ${item.minutes}` : `分集资料 ${item.minutes}`} 分钟 · {shown ? '已看' : unconfirmed ? '已播信息变化，需核对' : item.reason}</small>
      </button>
    })}
    {!day.locked && !past && <details>
      <summary>调整这一天</summary>
      <form className="ap-actions" onSubmit={e => {
        e.preventDefault()
        const fields = new FormData(e.currentTarget)
        const limit = fields.get('limit')
        update(`${day.date}可用${fields.get('budget')}分钟,${day.date}${limit ? `只留${limit}集` : '不限集'}`)
      }}>
        <label>分钟<input type="number" name="budget" min="0" max="1440" defaultValue={day.budget ?? ''} required /></label>
        <label>最多几集<input type="number" name="limit" min="0" max="1440" defaultValue={day.limit ?? ''} placeholder="不限" /></label>
        <button type="submit">试排</button>
      </form>
      <div className="ap-actions">
        <button type="button" onClick={() => update(day.date + (day.rest ? '恢复安排' : '留空'))}>{day.rest ? '恢复安排' : '留空'}</button>
        <button type="button" onClick={() => update(`只重排${day.date}`)}>只重排这天</button>
      </div>
    </details>}
  </section>
}

interface ControlsProps {
  draft: PlannerDraft
  library: PlannerLibrary
  update: (text: string) => void
  change: (rules: PlannerRules) => void
  onOpen: (row: SeasonRow) => void
}
export function PlannerControls({ draft, library, update, change, onOpen }: ControlsProps) {
  const { days, rules } = draft
  const [expanded, setExpanded] = useState(false)
  const pool = plannerPool(library, rules)
  const unknown = pool.filter(c => c.durations.size < c.last - c.first + 1 && !estimateFor(c, rules))
  const noTime = days.some(d => !d.rest && !d.locked && d.date >= library.today && d.budget == null)
  const visible = expanded ? library.candidates : library.candidates.slice(0, 6)
  const poolIds = new Set(pool.map(c => c.id))
  const editableKinds = kinds.filter(k => library.candidates.some(c => c.kind === k) || rules.estimates[k])
  return <>
    <details className="ap-tools" open={noTime || undefined}>
      <summary><SlidersHorizontal size={15} /> {noTime ? '每天有多少时间？' : '日期、预算与偏好'}</summary>
      <form onSubmit={e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        const from = String(f.get('start')), to = String(f.get('end'))
        const range = from !== days[0].date || to !== days.at(-1)!.date ? `${from}到${to},` : ''
        update(range + ['每天', '工作日', '周末'].map(name => f.get(name) ? `${name}${f.get(name)}分钟` : '').filter(Boolean).join(','))
      }}>
        <div className="ap-fields">
          <label>从<input type="date" name="start" defaultValue={days[0].date} required /></label>
          <label>到<input type="date" name="end" defaultValue={days.at(-1)!.date} required /></label>
        </div>
        <div className="ap-actions">
          {['每天', '工作日', '周末'].map(name => <label key={name}>{name}分钟<input name={name} type="number" min="0" max="1440" placeholder="不改" /></label>)}
          <button type="submit">按时间试排</button>
        </div>
      </form>
      <label>优先条件<select value={rules.priority} onChange={e => change({ ...rules, priority: e.target.value as PlannerRules['priority'], rotation: 0 })}>
        {Object.entries(plannerPriorities).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <small>按北京时间，只排已播整集。工作日指周一至周五，填 0 表示休息；空白不改。</small>
    </details>
    {unknown.length > 0 && <div className="ap-note">
      <strong>有 {unknown.length} 季缺少时长</strong>
      <p>单集或正片大约几分钟？空着就不排未知项，已有分集时长优先。</p>
      <details><summary>查看时长未知项</summary>
        {unknown.map(c => <button className="ap-item" key={c.id} type="button" onClick={() => onOpen(c.row)}>
          {c.title} · {plannerKinds[c.kind]} · {c.last - c.first + 1 - c.durations.size} 项</button>)}
      </details>
    </div>}
    {!!editableKinds.length && <details className="ap-tools" open={unknown.length > 0 || undefined}>
      <summary>时长估算 · 分钟</summary>
      <form className="ap-actions" onSubmit={e => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        const estimates: PlannerRules['estimates'] = {}
        for (const k of editableKinds) if (form.get(k)) estimates[k] = Number(form.get(k))
        change({ ...rules, estimates })
      }}>
        {editableKinds.map(k => <label key={k}>{plannerKinds[k]} / {k === 'movie' ? '部' : '集'}
          <input type="number" min="1" max="1440" placeholder="未知" name={k} defaultValue={rules.estimates[k] ?? ''} /></label>)}
        <button type="submit">按估算试排</button>
      </form>
    </details>}
    {!pool.length && <p>{library.candidates.length ? '当前条件下没有匹配项，可以调整筛选或留空。' : '没有已确认可排的在追或想看季度，未播和已播集数未知的不计入。'}</p>}
    {!!library.candidates.length && <details className="ap-tools">
      <summary>候选与依据 · {pool.length} 季</summary>
      <small>番库已播上限、分集发布日期与当前进度，按季度去重。不把预告、停更期间的排期当成已播。分集时长按整分钟向上取整；单季估算优先于同类估算。</small>
      {visible.map(c => {
        const excluded = rules.excluded.includes(c.id)
        return <div key={c.id} className="ap-choice">
          <button type="button" className="ap-item" onClick={() => onOpen(c.row)}>{c.title} · {plannerKinds[c.kind]}
            <small>{poolIds.has(c.id) ? '候选' : '未纳入'} · 已播至 {c.last} · 分集时长 {c.durations.size} 条{c.inPlan && ' · 本月计划'}{c.today && ' · 今日已更新'}</small>
          </button>
          <form className="ap-actions" onSubmit={e => {
            e.preventDefault()
            const value = new FormData(e.currentTarget).get('minutes')
            const bySeason = { ...rules.bySeason }
            if (value) bySeason[c.id] = Number(value)
            else delete bySeason[c.id]
            change({ ...rules, bySeason })
          }}>
            <label>{c.kind === 'movie' ? '本片' : '本季每集'}估算<input type="number" min="1" max="1440" placeholder="分钟" name="minutes" defaultValue={rules.bySeason[c.id] ?? ''} /></label>
            <button type="submit">试排</button>
            <button type="button" onClick={() => change({ ...rules, excluded: excluded ? rules.excluded.filter(id => id !== c.id) : [...rules.excluded, c.id] })}>{excluded ? '恢复' : '排除这季'}</button>
          </form>
        </div>
      })}
      {visible.length < library.candidates.length && <button type="button" onClick={() => setExpanded(true)}>显示所有季度</button>}
    </details>}
  </>
}
