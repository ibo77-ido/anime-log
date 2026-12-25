import { useEffect, useState, useSyncExternalStore } from 'react'
import { ChevronDown, Clock3, Inbox, LockKeyhole, Search, Settings2 } from 'lucide-react'
import {
  clearMemory, clearSessionMemory, editMemory, getMemory, memoryRevision, pausePersonalization, removeInbox,
  resetDamagedMemory, retryMemory, setSkipSaved, setTemporary, subscribeMemory, type MemoryPreview,
} from '@/lib/assistantMemory'
import { deadline, inferHabit } from '@/lib/assistantMemoryRules'
import type { InboxItem, MemoryEntry } from '@/lib/assistantMemoryStore'
import type { SeasonRow } from '@/types'
import { Confirm, Editor, localTime, Toggle, type Report } from './AssistantMemoryEditor'
import './assistantMemory.css'

interface Props {
  rows: SeasonRow[]
  onSettings: () => void
  onSearch: (title: string) => void
  inbox?: boolean
}

function Previews({ items, report }: { items: MemoryPreview[]; report: Report }) {
  return items.map(p => <article className="am-card am-preview" key={p.id}>
    <div className="am-bar"><strong>待核对 · 未保存</strong><small>{localTime(p.expiresAt)} 前确认</small></div>
    <Editor mode={p.kind} preview={p} report={report} />
  </article>)
}

function Entry({ entry, report, ignored }: { entry: MemoryEntry; report: Report; ignored: boolean }) {
  const temporary = entry.source === '本次要求'
  const expired = entry.until !== null && entry.until <= Date.now()
  const status = expired ? '已过期' : entry.paused ? '已暂停' : ignored ? '暂不使用' : ''
  return <article className="am-card">
    <div className="am-bar">
      <strong>{entry.feedback && <span className="am-tag">{entry.feedback.kind}</span>}{entry.text}</strong>
      {!expired && <Toggle label={`启用${entry.text}`} checked={!entry.paused} onChange={() => {
        report(editMemory(entry, { paused: !entry.paused }), entry.paused ? '已恢复。' : '已暂停。')
      }} />}
    </div>
    <small>{status && <b>{status} · </b>}{entry.source} · {entry.feedback ? '仅推荐时排除本季' : '本机推荐与安排'}</small>
    <small>{temporary ? '本次对话' : !entry.until ? '长期有效' : ''}
      {entry.until !== null && `${temporary ? '，最晚' : ''}至 ${localTime(entry.until)}`} · {entry.usedAt ? `最近使用 ${localTime(entry.usedAt)}` : '尚未使用'}
    </small>
    <div className="am-actions">
      <Editor key={JSON.stringify([entry.text, entry.until, entry.feedback?.kind])}
        mode={temporary ? 'temporary' : 'preference'} entry={entry} report={report} />
      <Confirm label={entry.feedback ? '撤回' : '删除'} action={() => editMemory(entry, 'delete')} report={report} done={entry.feedback ? '反馈已撤回。' : '已删除这条记忆。'}>
        {entry.feedback ? '撤回这条推荐反馈？不会改动观看记录。' : '删除这条要求？以后不会再参考它。'}
      </Confirm>
    </div>
  </article>
}

function Habits({ rows, allowed, report, ignored }: {
  rows: SeasonRow[]; allowed?: MemoryEntry; report: Report; ignored: boolean
}) {
  const [open, setOpen] = useState(false)
  const habit = open ? inferHabit(rows) : null
  return <details className="am-card am-habits" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>从记录推测的习惯<ChevronDown size={17} aria-hidden /></summary>
    {habit && <div className="am-stack">
      <small>{habit.basis}只在本机计算，不代表你明确表达过偏好。</small>
      {allowed && <div>
        <div className="am-bar"><strong>本次允许参考：{allowed.text}</strong>
          <Toggle checked={!allowed.paused} label="启用本次推测" onChange={() => report(editMemory(allowed, { paused: !allowed.paused }), allowed.paused ? '已恢复。' : '已暂停。')} />
        </div>
        <small>{ignored ? '暂不使用 · ' : ''}仅本次推荐 · 最晚今天结束 · {allowed.usedAt ? `最近使用 ${localTime(allowed.usedAt)}` : '尚未使用'}</small>
        <div className="am-actions"><button type="button" onClick={() => report(editMemory(allowed, 'delete'), '已撤销本次推测。')}>撤销授权</button></div>
      </div>}
      {!habit.text ? <p>目前没有足够依据，不推测你的喜好。</p> : <>
        {!allowed && <div className="am-bar"><strong>你可能倾向于{habit.text}</strong>
          <Toggle checked={false} label="仅本次允许参考推测" onChange={() => {
            report(setTemporary(habit.text!, deadline('今天'), true), '只在本次对话参考此推测。')
          }} />
        </div>}
        {!allowed && <small>默认不使用。打开后仅在本次对话参考。</small>}
        {(!allowed || allowed.text === habit.text) && <div className="am-actions">
          <Editor key={habit.text} mode="preference" habit={habit.text} report={report} />
        </div>}
      </>}
    </div>}
  </details>
}

function InboxCard({ item, onSearch, report }: { item: InboxItem; onSearch: Props['onSearch']; report: Report }) {
  const [handoff, setHandoff] = useState(false)
  return <article className="am-card" onKeyDown={e => {
    if (handoff && e.key === 'Escape' && !e.nativeEvent.isComposing) {
      e.stopPropagation(); e.preventDefault(); setHandoff(false)
    }
  }}>
    <strong>{item.title}</strong>
    {item.clue && <p>{item.clue}</p>}
    <small>{item.source} · {localTime(item.createdAt)} · 保留至移除</small>
    <div className="am-actions">
      <button className="am-link" type="button" onClick={() => setHandoff(!handoff)} aria-expanded={handoff}>转想看</button>
      <Editor key={JSON.stringify([item.title, item.clue])} mode="inbox" item={item} report={report} />
      <Confirm label="移除" report={report} action={() => removeInbox(item)} done="已从待定箱移除。">仅移除这条暂存，不影响番库和观看记录。</Confirm>
    </div>
    {handoff && <div className="am-confirm">
      <p>去搜索「{item.title}」，核对季度后选择「想看」。只带片名，不带来源线索。确认收录后可回来移除此项。</p>
      <div className="am-actions">
        <button type="button" onClick={() => setHandoff(false)}>取消</button>
        <button type="button" className="am-primary" onClick={() => { setHandoff(false); onSearch(item.title) }}><Search size={16} aria-hidden />去搜索</button>
      </div>
    </div>}
  </article>
}

export default function AssistantMemory({ rows, onSettings, onSearch, inbox = false }: Props) {
  useSyncExternalStore(subscribeMemory, memoryRevision, memoryRevision)
  const memory = getMemory()
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null)
  const [, refresh] = useState(0)
  const report: Report = (error, message) => setNotice({ error: !!error, text: error ?? message })
  const temporary = memory.temporary.filter(e => e.source === '本次要求')
  const inferred = memory.temporary.find(e => e.source === '记录推测')
  const ignored = memory.paused || memory.skipSaved
  const previews = memory.previews.filter(p => p.kind === (inbox ? 'inbox' : 'preference'))
  const feedback = memory.entries.filter(e => e.feedback)
  const preferences = memory.entries.filter(e => !e.feedback)
  const times = [...memory.temporary, ...memory.entries].flatMap(e => e.until === null ? [] : [e.until])
  const nextExpiry = Math.min(...times.concat(previews.map(p => p.expiresAt)).filter(at => at > Date.now()))
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    const timer = window.setTimeout(() => refresh(i => i + 1), Math.min(nextExpiry - Date.now() + 1, 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [nextExpiry])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  return <section className="assistant-memory am-stack" aria-label={inbox ? '待定箱' : '记忆'}>
    {(memory.error || memory.upgrade) && <div className="am-card" role="alert">
      <p>{memory.error ?? '发现旧版记忆。可在本机更新格式，不改动番库。'}</p>
      <div className="am-actions">
        <button type="button" className="am-link" onClick={() => report(retryMemory(), '已重新读取本机数据。')}>{memory.error ? '重试' : '更新格式'}</button>
        {memory.damaged && <Confirm label="重置" action={resetDamagedMemory} report={report} done="已重置本机记忆和待定箱。">
          将永久删除损坏的记忆、反馈与待定箱。不会删除番库和观看记录。
        </Confirm>}
      </div>
    </div>}
    <div className="am-notice" role="status" aria-live="polite">
      {notice && <span className={notice.error ? 'am-danger' : ''}>{notice.text}</span>}
    </div>
    {inbox ? <>
      <div className="am-bar">
        <h3><Inbox size={19} aria-hidden />待定箱</h3>
        <Editor mode="inbox" report={report} />
      </div>
      <p className="am-hint">只在本机暂存，不加入番库或月计划。想关注完结，可另去设置查看订阅。</p>
      <Previews items={previews} report={report} />
      {memory.inbox.map(item => <InboxCard item={item} onSearch={onSearch} report={report} key={item.id} />)}
      {!memory.inbox.length && !previews.length && !memory.error && <div className="am-card am-empty">
        <strong>还没有暂存的作品</strong><p>拿不定主意时，可以先留下片名和来源。</p>
      </div>}
      <div className="am-bar">
        <button type="button" className="am-link" onClick={onSettings}><Settings2 size={16} aria-hidden />订阅设置</button>
        {!!(memory.inbox.length || previews.length) && <Confirm label="清空待定箱" report={report} action={() => removeInbox()} done="已清空待定箱。">
          删除所有待定项与未确认的暂存预览？番库与记忆不变。
        </Confirm>}
      </div>
    </> : <>
      <div className="am-bar">
        <h3><Clock3 size={18} aria-hidden />仅这次</h3>
        <Editor mode="temporary" report={report} />
      </div>
      {temporary.map(entry => <Entry entry={entry} report={report} ignored={false} key={entry.id} />)}
      <div className="am-card">
        {!temporary.length && <p>还没有临时要求</p>}
        <div className="am-bar"><span>这次别用偏好</span>
          <Toggle checked={memory.skipSaved} label="这次别用偏好" onChange={() => setSkipSaved(!memory.skipSaved)} />
        </div>
        {memory.skipSaved && <small>忽略已保存的偏好、反馈和推测。本次要求仍有效。</small>}
        {!!(memory.temporary.length || previews.length || memory.skipSaved) && <div className="am-actions">
          <Confirm label="清除本次" action={() => { clearSessionMemory(); return null }} report={report} done="已清除本次要求和未保存的预览。">
            清除临时条件、推测授权与所有未确认的预览？已保存的偏好和待定项不变。
          </Confirm>
        </div>}
      </div>
      <div className="am-bar"><h3>我让助手记住的</h3><Editor mode="preference" report={report} /></div>
      <Previews items={previews} report={report} />
      {preferences.map(entry => <Entry key={entry.id} entry={entry} report={report} ignored={ignored} />)}
      {!preferences.length && !previews.length && !memory.error && <p className="am-hint">尚未保存偏好。只有你核对并保存的内容，才会长期沿用。</p>}
      {!!feedback.length && <>
        <h3>推荐反馈</h3>
        <p className="am-hint">“看过了”只让推荐跳过这一季，不代表已看完。</p>
        {feedback.map(entry => <Entry key={entry.id} entry={entry} report={report} ignored={ignored} />)}
      </>}
      <Habits rows={rows} report={report} ignored={ignored} allowed={inferred} />
      <div className="am-card">
        <div className="am-bar"><strong>暂停个性化</strong>
          <Toggle label="暂停个性化" checked={memory.paused} onChange={() => report(pausePersonalization(!memory.paused),
            memory.paused ? '已恢复个性化。' : '已暂停，普通查询不受影响。')} />
        </div>
        <small>暂停后不使用保存的偏好、反馈和推测，普通查询不受影响。</small>
      </div>
      <p className="am-hint"><LockKeyhole size={14} aria-hidden /> 仅保存在此设备，不随番库备份或同步。偏好和反馈不会改变已看进度。</p>
      <div className="am-bar">
        <button type="button" className="am-link" onClick={onSettings}><Settings2 size={16} aria-hidden />模型与订阅设置</button>
        {!!(memory.entries.length || memory.temporary.length || previews.length || memory.skipSaved) && <Confirm label="清空记忆" action={clearMemory} report={report} done="记忆和反馈已清空。">
          清空本次要求、偏好预览、全部偏好和反馈？待定箱、对话及观看记录不变。此操作无法撤销。
        </Confirm>}
      </div>
    </>}
  </section>
}
