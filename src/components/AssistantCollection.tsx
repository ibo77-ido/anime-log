import { assistantImportConflict, mergeImportField } from '@/lib/assistantImport'
import { sourceItemKey, slotOf } from '@/lib/source'
import type { ImportPayload, ImportRow } from '@/lib/importer'
import { STATUS_LABEL, TYPE_LABEL, type BiliItem } from '@/types'

const sourceNames = { bili: 'B 站', bgm: 'Bangumi', tencent: '腾讯视频', iqiyi: '爱奇艺', youku: '优酷' }
function itemDetails(item: BiliItem) {
  return [sourceNames[slotOf(item)], item.yearSeason, TYPE_LABEL[item.type], item.totalEps && `${item.totalEps} 集`].filter(Boolean).join(' · ')
}

export default function AssistantCollection({ rows, collect, writing, selection: savedSelection, onSelection, onSave, onSearch, onAlreadyOwned }: {
  rows: ImportRow[]; collect: boolean; writing: boolean; onSave: (items: ImportPayload[]) => void; onSearch: (title: string) => void
  selection?: string[]; onSelection: (keys: string[]) => void; onAlreadyOwned: (row: ImportRow) => void
}) {
  const selection = savedSelection ?? rows.map(row => row.picked ? sourceItemKey(row.picked) : '')
  const conflicts = new Map<number, string>()
  const first = new Map<string, number>()
  const selected = new Map<string, ImportPayload>()
  rows.forEach((row, i) => {
    const item = row.candidates.find(({ item }) => sourceItemKey(item) === selection[i])?.item
    if (!item || row.status === 'library' || row.reason) return
    const key = selection[i]
    const previous = selected.get(key)
    const eps = mergeImportField(previous?.watchedEps, row.watchedEps)
    const status = mergeImportField(previous?.watchStatus, row.watchStatus)
    const payload = { item, watchedEps: eps.value, watchStatus: status.value ?? undefined }
    const conflict = eps.conflict || status.conflict ? '多个名字匹配到同一版本，但观看状态或集数不一致。请只保留一条。' : assistantImportConflict(payload)
    if (!first.has(key)) first.set(key, i)
    if (conflict) { conflicts.set(i, conflict); conflicts.set(first.get(key)!, conflict) }
    selected.set(key, payload)
  })
  return <div className="assistant-collection">
    <ul className="assistant-rows">{rows.map((row, i) => <li key={row.input}>
      <div className="assistant-row"><strong>{row.input}</strong>
        {row.status === 'library' ? <><small>已在库{row.inLibraryItem && ` · ${row.inLibraryItem.title}`}</small><button type="button" className="data-btn" disabled={writing} onClick={() => onAlreadyOwned(row)}>打开库内条目，记进度或改状态</button></> : <>
          {row.reason && <small>{row.reason}</small>}
          {conflicts.has(i) && <small className="assistant-error">{conflicts.get(i)}</small>}
          {(row.watchStatus || row.watchedEps != null) && <small>{[row.watchStatus && STATUS_LABEL[row.watchStatus], row.watchedEps != null && `已看 ${row.watchedEps} 集`].filter(Boolean).join(' · ')}</small>}
          {collect && row.candidates.length > 0 && !row.reason ? <select aria-label={`选择 ${row.input} 的版本`} disabled={writing} value={selection[i]}
            onChange={event => { const value = event.target.value; onSelection(selection.map((key, j) => i === j ? value : key)) }}>
            <option value="">{row.picked ? '跳过这部' : '请选择版本或跳过'}</option>
            {row.candidates.map(({ item }) => <option key={sourceItemKey(item)} value={sourceItemKey(item)}>{item.title} · {itemDetails(item)}</option>)}
          </select> : row.candidates.length > 0 && <ul className="assistant-collection-candidates">{row.candidates.map(({ item }) => <li key={sourceItemKey(item)}>{item.title}<small>{itemDetails(item)}</small></li>)}</ul>}
          {!row.candidates.length && <small>{row.sourceError ? '部分来源暂不可用' : '未匹配到作品'}</small>}
          <button type="button" className="data-btn" disabled={writing} onClick={() => onSearch(row.input)}>打开检索</button>
        </>}
      </div>
    </li>)}</ul>
    {collect && <button type="button" className="data-btn primary" disabled={writing || selected.size === 0 || conflicts.size > 0}
      onClick={() => onSave([...selected.values()])}>{writing ? '正在收录…' : `收录 ${selected.size} 部`}</button>}
  </div>
}
