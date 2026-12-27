import { useState } from 'react'
import { CalendarPlus, ChevronRight, Network, Sparkles } from 'lucide-react'
import { db } from '@/db'
import { intentText, intents, progressLabels, releases, type Intent, type Release } from '@/lib/crossLibrary'
import { createEdition, otherEditions, setRecordStates } from '@/lib/crossLibraryStore'
import { hasProgress } from '@/lib/mediaResume'
import { positionLabel, removed } from '@/lib/mediaShelf'
import { type LocalKey, type RecordToolsProps } from '@/lib/r7'
import { useLive } from '@/lib/useLive'
import './crossLibrary.css'

export function RecordTools(props: RecordToolsProps) {
  return props.row.updatedAt && !removed(props.row) ? <VersionTools key={props.row.id} {...props} /> : null
}

function VersionTools({ row, onOpen, onGraph, onPlan, onAsk }: RecordToolsProps) {
  const key: LocalKey = `record:${row.id}`
  const data = useLive(async () => ({ state: await db.recordStates.get(row.id),
    peers: row.sourceRef ? otherEditions(row, await db.mediaShelf.where('sourceRef').equals(row.sourceRef).toArray()) : [],
  }), [row.id, row.kind, row.sourceRef])
  const [edition, setEdition] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const progress = row.position.done ? 'complete' : hasProgress(row.position) ? 'started' : 'empty'
  const reading = 'volume' in row.position
  async function apply(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() }
    catch (e) { setError(e instanceof Error ? e.message : '未能保存，请重试。') }
    finally { setBusy(false) }
  }
  const change = (patch: { intent?: Intent; release?: Release }) =>
    void apply(() => setRecordStates([{ row, previous: data?.state }], patch))
  return <div className="cl-tools">
    <div className="cl-current"><strong>{row.edition || '未标注版本'}</strong>
      <span>{positionLabel(row.position)}</span>
    </div>
    <div className="cl-actions">
      <button type="button" onClick={() => onGraph(key)}><Network size={16}/>关系网</button>
      <button type="button" onClick={() => onPlan(key)}><CalendarPlus size={16}/>加计划</button>
      <button type="button" onClick={() => onAsk(key)}><Sparkles size={16}/>问助手</button>
    </div>
    <details>
      <summary>版本与状态 · {data ? intentText(data.state?.intent ?? 'none', reading) + ' / ' + releases[data.state?.release ?? 'unknown'] : '读取中…'}</summary>
      <div className="cl-fields">
        <label>收藏意愿<select disabled={!data || busy} value={data?.state?.intent ?? 'none'}
          onChange={e => change({ intent: e.target.value as Intent })}>
          {(Object.keys(intents) as Intent[]).map(v => <option value={v} key={v}>{intentText(v, reading)}</option>)}
        </select></label>
        <label>本版发行<select disabled={!data || busy} value={data?.state?.release ?? 'unknown'}
          onChange={e => change({ release: e.target.value as Release })}>
          {Object.entries(releases).map(([v, text]) => <option value={v} key={v}>{text}</option>)}
        </select></label>
      </div>
      <small>根据位置显示「{progressLabels[progress]}」，不更改收藏意愿。{reading && '卷章与番外请按本版实际位置填写。'}</small>
      {row.sourceRef ? <>
        <h4>同一来源的版本 · {1 + (data?.peers.length ?? 0)}</h4>
        {data?.peers.map(p => <button type="button" key={p.id} className="cl-edition" onClick={() => onOpen(`record:${p.id}`)}>
          <span><strong>{p.title} · {p.edition || '未标注版本'}</strong>
            <small>{[p.author, p.year, positionLabel(p.position)].filter(Boolean).join(' · ')}</small></span><ChevronRight size={16}/>
        </button>)}
        <label>另存版本 / 季度<input value={edition} placeholder="填写不同的名称，如修订版" maxLength={180}
          onChange={e => setEdition(e.target.value)} /></label>
        <small>只沿用标题和来源编号，不转移进度、状态或平台。确认后打开新版本。</small>
        <button type="button" disabled={busy || !edition.trim()} onClick={() => void apply(async () => {
          const next = await createEdition(row, edition)
          setEdition('')
          onOpen(`record:${next.id}`)
        })}>创建空白版本</button>
      </> : <small>没有来源编号，不按同名归组。可在关系网中手动关联版本。</small>}
      {error && <div role="alert">{error}</div>}
    </details>
  </div>
}
