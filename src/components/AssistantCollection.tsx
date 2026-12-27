import { useState } from 'react'
import { assistantSeasonTitle } from '@/lib/assistant'
import { collectionRecordText, reviewCollection, type CollectionRecord } from '@/lib/assistantCollection'
import { todayText } from '@/lib/watchdate'
import './assistantCollection.css'
import { sourceItemKey, slotOf } from '@/lib/source'
import type { ImportPayload, ImportRow } from '@/lib/importer'
import { STATUS_LABEL, TYPE_LABEL, type BiliItem, type SeasonRow } from '@/types'

const sourceNames = { bili: 'B 站', bgm: 'Bangumi', tencent: '腾讯视频', iqiyi: '爱奇艺', youku: '优酷' }
function itemDetails(item: BiliItem) {
  return [sourceNames[slotOf(item)], item.yearSeason, TYPE_LABEL[item.type], item.totalEps && `${item.totalEps} 集`].filter(Boolean).join(' · ')
}

interface Props {
  rows: ImportRow[]; collect: boolean; writing: boolean; onSave: (items: ImportPayload[]) => void; onSearch: (title: string) => void
  selection?: string[]; onSelection: (keys: string[]) => void; onAlreadyOwned: (row: ImportRow) => void
  prompt?: string
  material?: boolean
  scopeRows?: SeasonRow[]
  onRecord?: (text: string, rows: SeasonRow[]) => void
  onInbox?: (title: string) => void
}

type Line = ReturnType<typeof reviewCollection>['lines'][number]
function RecordChoice({ line, writing, onRecord }: { line: Line; writing: boolean; onRecord: NonNullable<Props['onRecord']> }) {
  const { row, local, intent } = line
  const hint = intent.kind === 'record' ? intent.record : undefined
  const [id, setId] = useState(line.owned && local.length === 1 ? local[0].season.id : '')
  const [record, setRecord] = useState<CollectionRecord>(hint ?? { mode: 'delta', date: '', value: '' })
  const target = local.find(r => r.season.id === id)
  const text = target && collectionRecordText(target, record)
  return <details className="ac-record" open={!!hint || undefined}>
    <summary>{hint ? '本人补记 · 核对季度和日期' : '手动填写本人补记'}</summary>
    <fieldset disabled={writing || !!line.key}>
      <legend>{row.input} · 仅转交预览</legend>
      <label>库内季度
        <select value={id} onChange={e => setId(e.target.value)}>
          <option value="">请选择原季或跳过</option>
          {local.map(r => <option key={r.season.id} value={r.season.id}>{assistantSeasonTitle(r)} · {r.season.sourceYear || r.work.yearSeason || '年份未知'} · 已看 {r.season.watchedEps} 集</option>)}
        </select>
      </label>
      <div className="ac-fields">
        <label>本地观看日期<input type={record.date && record.date.length < 10 ? 'text' : 'date'} value={record.date} max={todayText()}
          onChange={e => setRecord({ ...record, date: e.target.value })} /></label>
        <label>进度方式<select value={record.mode} onChange={e => setRecord({ ...record, mode: e.target.value as CollectionRecord['mode'] })}>
          <option value="delta">增加集数</option><option value="absolute">记至第几集</option><option value="finish">标记看完</option>
        </select></label>
        {record.mode !== 'finish' && <label>{record.mode === 'delta' ? '增加几集' : '记至第几集'}<input type="number" min="1" max="9999" step="1"
          value={record.value} onChange={e => setRecord({ ...record, value: e.target.value })} /></label>}
      </div>
      {line.key ? <small>先跳过此行收录，再选择库内季度。</small> : !text && <small>请选择原季并填写有效日期和进度；无法核对时请打开库内条目。</small>}
      <button type="button" className="data-btn" disabled={!target || !text} onClick={() => { if (target && text) onRecord(text, [target]) }}>转补记预览</button>
    </fieldset>
  </details>
}

function InboxChoice({ title, writing, onInbox }: { title: string; writing: boolean; onInbox: NonNullable<Props['onInbox']> }) {
  const [pending, setPending] = useState(false)
  if (!pending) return <button type="button" className="data-btn" disabled={writing} onClick={() => setPending(true)}>暂存待定箱</button>
  return <div className="ac-inbox">
    <small>只暂存《{title}》的标题，不收录、不记进度。</small>
    <div className="ac-actions">
      <button type="button" className="data-btn" disabled={writing} onClick={() => { setPending(false); onInbox(title) }}>确认暂存</button>
      <button type="button" className="data-btn" disabled={writing} onClick={() => setPending(false)}>取消</button>
    </div>
  </div>
}

export default function AssistantCollection(props: Props) {
  const { rows, collect, writing, onSave, onSelection, onSearch, onAlreadyOwned, onInbox, onRecord } = props
  const { lines, guarded, items, conflicts } = reviewCollection(rows, props)
  return <div className="assistant-collection">
    {guarded && <p className="ac-note">按识别顺序核对。截图和转述只作线索，不沿用其中的状态或集数。收录、补记和暂存分别确认。</p>}
    <ul className="assistant-rows">{lines.map((line, i) => {
      const { row, positions, owned, manual, intent, key, possible, blocked, watchStatus, watchedEps } = line
      const candidates = collect && !blocked ? possible : row.candidates
      return <li key={`${i}:${row.input}`}>
        <div className="assistant-row">
          <div className="ac-heading"><span>{positions.join('、')}</span><strong>{row.input}</strong></div>
          {positions.length > 1 && <small>同名输入已合并，保留原序号。</small>}
          {guarded && <small>{intent.kind === 'record' ? '本人提到观看记录 · 尚未补记' : intent.kind === 'wish' ? '本人要求 · 想看' :
            intent.kind === 'uncertain' ? '本人指令存在冲突，请手动核对' : '仅作线索 · 默认跳过'}</small>}
          {owned ? <>
            <small>已在库{row.inLibraryItem && ` · ${row.inLibraryItem.title} · ${itemDetails(row.inLibraryItem)}`}</small>
            {line.partial && <small>匹配的是分篇，不能直接用分篇集号补记整季。</small>}
            {!line.partial && props.scopeRows && !line.local.length && <small>当前范围内无法核对原季，不转补记。</small>}
            <button type="button" className="data-btn" disabled={writing} onClick={() => onAlreadyOwned(row)}>打开库内条目，记进度或改状态</button>
          </> : <>
            {row.reason && <small>{row.reason}</small>}
            {conflicts.has(i) && <small className="assistant-error">{conflicts.get(i)}</small>}
            {(!guarded || key) && (watchStatus || watchedEps != null) && <small>{[watchStatus && STATUS_LABEL[watchStatus], watchedEps != null && `已看 ${watchedEps} 集`].filter(Boolean).join(' · ')}</small>}
            {!blocked && candidates.length > 0 ? <>
              {manual && <small>请手选版本{guarded ? '加入想看' : ''}，也可以跳过。</small>}
              <select aria-label={`选择 ${row.input} 的版本`} disabled={writing} value={key} onChange={event => {
                const value = event.target.value
                onSelection(lines.map((entry, j) => i === j ? value : entry.key))
              }}>
                <option value="">{manual ? '请选择版本或跳过' : '跳过这部'}</option>
                {candidates.map(({ item }) => <option key={sourceItemKey(item)} value={sourceItemKey(item)}>{item.title} · {itemDetails(item)}</option>)}
              </select>
            </> : candidates.length > 0 && <ul className="assistant-collection-candidates">{candidates.map(({ item }) => <li key={sourceItemKey(item)}>{item.title}<small>{itemDetails(item)}</small></li>)}</ul>}
            {!row.candidates.length && <small>{row.sourceError ? '部分来源暂不可用' : '未匹配到作品'}</small>}
            <div className="ac-actions">
              <button type="button" className="data-btn" disabled={writing} onClick={() => onSearch(row.input)}>打开检索</button>
              {onInbox && !key && <InboxChoice key={row.input} title={row.input} writing={writing} onInbox={onInbox} />}
            </div>
          </>}
          {onRecord && line.local.length > 0 && <RecordChoice line={line} writing={writing} onRecord={onRecord} />}
        </div>
      </li>
    })}</ul>
    {collect && <>
      {lines.filter(line => line.key).length > items.length && <small>重复选择的同一来源版本只收录一次。</small>}
      <button type="button" className="data-btn primary" disabled={writing || !items.length || !!conflicts.size}
        onClick={() => onSave(items)}>{writing ? '正在收录…' : `收录 ${items.length} 部`}</button>
    </>}
  </div>
}
