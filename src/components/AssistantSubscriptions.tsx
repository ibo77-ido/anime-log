import { useState } from 'react'
import { Radio } from 'lucide-react'
import { db, uid } from '@/db'
import { useLive } from '@/lib/useLive'
import { readBackupFile } from '@/lib/backupFile'
import { beijingDate } from '@/lib/updateCalendar'
import { newRule, updateRule, validTime, type BriefRule } from '@/lib/assistantBriefing'
import { isBroadcast } from '@/lib/assistantBriefingEvents'
import { changeBriefing, temporaryBriefing, useBriefing, useBriefingTime } from '@/lib/assistantBriefingStore'
import type { SeasonRow } from '@/types'
import AssistantSubscriptionsRule, { delivery, ruleLabel } from './AssistantSubscriptionsRule'
import AssistantSubscriptionsInbox, { type MessageActions } from './AssistantSubscriptionsInbox'
import { checkNow } from './AssistantSubscriptionsMonitor'
import './assistantSubscriptions.css'

export { AssistantSubscriptionsMonitor } from './AssistantSubscriptionsMonitor'

function BackupCheck({ at }: { at?: number }) {
  const [feedback, setFeedback] = useState('')
  async function check(file: File) {
    setFeedback('正在本机校验…')
    try {
      const { verified, exportedAt } = await readBackupFile(file)
      if (!verified || !exportedAt || exportedAt > Date.now()) {
        setFeedback('未能核实文件校验值或导出日期，维护日期未改变。')
        return
      }
      changeBriefing(s => s.rules.some(r => r.enabled && r.kinds.includes('backup')) && !s.paused
        ? { ...s, backupAt: exportedAt, messages: s.messages.filter(m => m.kind !== 'backup' || m.version === String(exportedAt)) } : s)
      setFeedback('文件校验通过，未导入或上传。')
    } catch { setFeedback('文件读取或校验失败，维护日期未改变。') }
  }
  return <details><summary>校验备份文件{at ? ` · 导出于 ${beijingDate(at)}` : ''}</summary>
    <p>仅在本机检查你选择的 JSON 文件，保留导出时间。文件满 30 天提醒一次，不能判断是否有更新的备份。</p>
    <input type="file" aria-label="选择备份文件" accept=".json,application/json" onChange={e => {
      const file = e.target.files?.[0]
      if (file) void check(file)
      e.target.value = ''
    }} />
    {feedback && <p role="status">{feedback}</p>}
    {at && <button type="button" onClick={() => {
      changeBriefing(s => ({ ...s, backupAt: undefined, messages: s.messages.filter(m => m.kind !== 'backup') }))
      setFeedback('')
    }}>清除校验日期</button>}
  </details>
}

function Quiet({ saved }: { saved: { from: string; to: string } | null }) {
  const [from, setFrom] = useState(saved?.from ?? '22:00')
  const [to, setTo] = useState(saved?.to ?? '08:00')
  const valid = validTime(from) && validTime(to) && from !== to
  return <details><summary>静默时段 · {saved ? `${saved.from} – ${saved.to}` : '关闭'}</summary>
    <div className="brief-line">
      <input type="time" aria-label="静默开始" value={from} onChange={e => setFrom(e.target.value)} />至
      <input type="time" aria-label="静默结束" value={to} onChange={e => setTo(e.target.value)} />
      <button type="button" disabled={!valid} onClick={() => changeBriefing(s => ({ ...s, quiet: { from, to } }))}>保存静默</button>
      {saved && <button type="button" onClick={() => changeBriefing(s => ({ ...s, quiet: null }))}>关闭静默</button>}
    </div>
    <p>{valid ? '静默期不在总览展示，结束后合并投递。可跨午夜。' : '请选择不同的开始和结束时间。'}</p>
  </details>
}

function Management({ rows, ...actions }: MessageActions & { rows: SeasonRow[] }) {
  const state = useBriefing()
  const now = useBriefingTime(state)
  const [edit, setEdit] = useState<BriefRule>()
  const [reset, setReset] = useState(false)
  const quick = state.rules.find(r => r.id === 'legacy')
  const enabled = state.rules.filter(r => r.enabled)
  const save = (id: string, rule?: BriefRule) => changeBriefing(s => updateRule(s, id, rule))
  return <details className="brief-settings">
    <summary><Radio size={16} aria-hidden="true" /> 订阅管理与消息中心 <small>{state.paused ? '已暂停' : enabled.length ? '应用内' : '未开启'}</small></summary>
    <div className="brief-content">
      <p>仅本机应用内展示，不调用模型或写入番库。打开或恢复应用时检查；关闭后不会后台送达。时间均为北京时间。</p>
      {temporaryBriefing() && <p role="status">本机存储不可用，更改仅对本次会话有效。</p>}
      <div className="brief-line">
        <label><input type="checkbox" checked={!!quick?.enabled} onChange={e => save('legacy', e.target.checked ? newRule('legacy') : undefined)} />显示播出变动</label>
        <span>在追 · 改期与停更 · 即时</span>
      </div>
      {state.rules.filter(r => r.id !== 'legacy').map(rule => <div className="brief-rule" key={rule.id}>
        <strong>{ruleLabel(rule, rows)}</strong>
        <p>{rule.enabled ? delivery(rule) : '已暂停'} · {rule.action === 'show' ? '仅展示' : '附定位入口'}</p>
        <div className="brief-line">
          <button type="button" onClick={() => setEdit(rule)}>编辑</button>
          <button type="button" onClick={() => { save(rule.id, { ...rule, enabled: !rule.enabled }); setEdit(undefined) }}>{rule.enabled ? '暂停' : '启用'}</button>
          <button type="button" onClick={() => { save(rule.id); setEdit(undefined) }}>取消订阅</button>
        </div>
      </div>)}
      {edit ? <AssistantSubscriptionsRule key={edit.id} rows={rows} initial={edit} onClose={() => setEdit(undefined)} /> :
        <div className="brief-line">
          <button type="button" className="data-btn" onClick={() => setEdit(newRule(uid('rule-')))}>新增订阅</button>
          {(!!state.rules.length || state.paused) && <button type="button" onClick={() => changeBriefing(s => ({ ...s, paused: !s.paused }))}>{state.paused ? '恢复全部' : '暂停全部'}</button>}
          {!!enabled.length && !state.paused && <button type="button" onClick={checkNow}>立即检查</button>}
        </div>}
      {enabled.some(rule => rule.kinds.some(isBroadcast)) && state.checkedAt && <p>最近检查：{new Date(state.checkedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}{state.limited && ' · 部分来源暂不可用或覆盖有限'}</p>}
      <Quiet key={`${state.quiet?.from}:${state.quiet?.to}`} saved={state.quiet} />
      {!state.paused && enabled.some(rule => rule.kinds.includes('backup')) && <BackupCheck at={state.backupAt} />}
      <AssistantSubscriptionsInbox state={state} now={now} rows={rows} {...actions} />
      {(!!state.rules.length || !!state.muted.length) && (reset ? <div className="brief-line">清除本机规则、静默、屏蔽和消息？保留去重记录。
        <button type="button" onClick={() => {
          changeBriefing(s => ({ ...s, rules: [], messages: [], muted: [], sent: {}, stops: {}, slots: {}, paused: false, quiet: null,
            checkedAt: undefined, limited: undefined, conflicts: undefined, syncFailure: undefined, backupAt: undefined }))
          setReset(false); setEdit(undefined)
        }}>确认取消全部</button>
        <button type="button" onClick={() => setReset(false)}>返回</button>
      </div> : <button type="button" onClick={() => setReset(true)}>取消全部订阅并清除消息</button>)}
    </div>
  </details>
}

// 旧版宿主未传 rows 时只补齐范围选择；平台检查统一由 App 实例负责。
function LibrarySettings(actions: MessageActions) {
  const rows = useLive(async () => {
    const [works, seasons] = await Promise.all([db.works.toArray(), db.seasons.toArray()])
    const active = new Map(works.filter(w => !w.deletedAt).map(w => [w.id, w]))
    const counts = new Map<string, number>()
    for (const s of seasons) counts.set(s.workId, (counts.get(s.workId) ?? 0) + 1)
    return seasons.flatMap(season => {
      const work = active.get(season.workId)
      return work ? [{ work, season, multi: counts.get(work.id)! > 1 }] : []
    })
  })
  return rows ? <Management rows={rows} {...actions} /> : <p>正在读取订阅范围…</p>
}

export default function AssistantSubscriptions({ rows, ...actions }: MessageActions & { rows?: SeasonRow[] }) {
  return rows ? <Management rows={rows} {...actions} /> : <LibrarySettings {...actions} />
}
