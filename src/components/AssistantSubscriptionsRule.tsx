import { useState } from 'react'
import { TYPE_LABEL, type SeasonRow, type Weekday } from '@/types'
import { scheduleRowName } from '@/lib/scheduleView'
import { WEEKDAYS, WEEKDAY_NAMES } from '@/lib/weeklyCalendar'
import { matchesScope, updateRule, validRule, type BriefRule, type Scope } from '@/lib/assistantBriefing'
import { deviceKind, EVENT_KINDS, EVENT_NAMES, isBroadcast } from '@/lib/assistantBriefingEvents'
import { changeBriefing } from '@/lib/assistantBriefingStore'

const SCOPE_NAMES: Record<Scope, string> = {
  watching: '在追', all: '全库', season: '指定作品 / 季', series: '整个系列', type: '作品类型', pinned: '已置顶系列', device: '本机与数据',
}
const choices = (scope: Scope, rows: SeasonRow[]): [string, string][] => {
  if (scope === 'type') return Object.entries(TYPE_LABEL)
  if (scope === 'series') return [...new Map(rows.map(row => [row.work.id, row.work.title]))]
  if (scope === 'season') return rows.map(row => [row.season.id, scheduleRowName(row)])
  return []
}
export const delivery = (rule: BriefRule) => rule.frequency === 'instant' ? '即时' :
  `${rule.frequency === 'weekly' ? `每周${WEEKDAY_NAMES[rule.weekday - 1]}` : '每天'} ${rule.time} 汇总`
export function ruleLabel(rule: BriefRule, rows: SeasonRow[]) {
  const scope = rule.value ? choices(rule.scope, rows).find(([id]) => id === rule.value)?.[1] ?? '原对象已不在库中' : SCOPE_NAMES[rule.scope]
  return `${scope}${rule.scope === 'series' ? '（全系列）' : ''} · ${rule.kinds.map(kind => EVENT_NAMES[kind]).join('、')}`
}

export default function AssistantSubscriptionsRule({ rows, initial, onClose }: {
  rows: SeasonRow[]; initial: BriefRule; onClose: () => void
}) {
  const [rule, setRule] = useState(initial)
  const set = (patch: Partial<BriefRule>) => setRule(previous => ({ ...previous, ...patch }))
  const { scope, value, kinds, weekday, frequency, time, action } = rule
  const device = scope === 'device'
  const options = choices(scope, rows)
  const valid = validRule(rule) && (!value || options.some(([key]) => key === value))
  return <form className="brief-editor" onSubmit={event => {
    event.preventDefault()
    if (!valid) return
    changeBriefing(s => updateRule(s, rule.id, rule))
    onClose()
  }}>
    <div className="brief-line">
      <label>范围<select value={scope} onChange={e => {
        const next = e.target.value as Scope
        set({ scope: next, value: '', kinds: (next === 'device') === device ? kinds : [] })
      }}>{Object.entries(SCOPE_NAMES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      {['type', 'season', 'series'].includes(scope) && <select required aria-label="订阅对象" value={value} onChange={e => set({ value: e.target.value })}>
        <option value="">{options.length ? '请选择' : '暂无可选对象'}</option>
        {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>}
    </div>
    <fieldset><legend>{device ? '设备事件' : '作品与资料'}</legend>
      <div className="brief-line">{EVENT_KINDS.filter(kind => deviceKind(kind) === device).map(kind =>
        <label key={kind}><input type="checkbox" checked={kinds.includes(kind)} onChange={e => set({ kinds: e.target.checked
          ? [...kinds, kind] : kinds.filter(k => k !== kind) })} />{EVENT_NAMES[kind]}</label>)}</div>
    </fieldset>
    {kinds.some(isBroadcast) && <p>检查关联平台排期和分集资料。复播需有停播后实播记录；续作仅含目录可核实的已收录续季首播。</p>}
    {kinds.includes('backup') && <p>需在下方校验一份备份，文件导出满 30 天才会产生维护消息。</p>}
    <div className="brief-line">
      <label>频率<select value={frequency} onChange={e => set({ frequency: e.target.value as BriefRule['frequency'] })}>
        <option value="instant">即时</option><option value="daily">日报</option><option value="weekly">周报</option>
      </select></label>
      {frequency === 'weekly' && <select aria-label="汇总星期" value={weekday} onChange={e => set({ weekday: Number(e.target.value) as Weekday })}>
        {WEEKDAYS.map(day => <option key={day} value={day}>周{WEEKDAY_NAMES[day - 1]}</option>)}
      </select>}
      {frequency !== 'instant' && <input required type="time" aria-label="汇总时间（北京时间）" value={time} onChange={e => set({ time: e.target.value })} />}
      <label>应用内<select value={action} onChange={e => set({ action: e.target.value as BriefRule['action'] })}>
        <option value="show">仅展示</option><option value="locate">附定位入口</option>
      </select></label>
    </div>
    <p className="brief-preview">{valid ? `预览：${ruleLabel(rule, rows)} · ${delivery(rule)}${device ? '' : ` · 当前覆盖 ${rows.filter(row => matchesScope(rule, row)).length} 条记录`}。无新消息不发。` : '请选择范围和至少一种事件。'}</p>
    <div className="brief-line"><button className="data-btn primary" type="submit" disabled={!valid}>保存订阅</button>
      <button className="data-btn" type="button" onClick={onClose}>取消</button></div>
  </form>
}
