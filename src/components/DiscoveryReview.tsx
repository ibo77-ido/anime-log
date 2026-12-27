import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { TYPE_LABEL, type MediaType } from '@/types'
import { kindLabel, reviewDraft, saveReview, type Kind, type Review, type Version } from '@/lib/discovery'
import { sourceNames } from '@/lib/discoverySearch'
import type { LocalKey } from '@/lib/r7'

interface Props {
  initial: Review; kinds: Kind[]; term: string; versions: Version[]
  onClose: () => void; onSave: (version: Version) => void; onOpen: (id: LocalKey) => void
}
export default function DiscoveryReview({ initial, kinds, term, versions, onClose, onSave, onOpen }: Props) {
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  const { kind, hit } = draft
  const reading = kind === 'novel' || kind === 'manga'
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  async function submit() {
    if (lock.current) return
    lock.current = true
    setError('')
    setBusy(true)
    try {
      const version = await saveReview(draft)
      if (dialog.current?.open) onSave(version)
    } catch (e) {
      setError(e instanceof Error ? e.message : '未能保存，请重试。')
      setBusy(false)
      lock.current = false
    }
  }
  function field(key: 'title' | 'year' | 'author' | 'edition' | 'region', label: string, hint?: string) {
    return <label>{label}<input required={key === 'title'} maxLength={key === 'year' ? 12 : 180}
      value={draft[key]} placeholder={hint} onChange={e => setDraft({ ...draft, [key]: e.target.value })}/></label>
  }
  return <dialog className="dc-review" ref={dialog} aria-labelledby={id} onCancel={e => { e.preventDefault(); if (!lock.current) onClose() }}>
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <header><h2 id={id}>{hit ? '核对并收藏 · ' + kindLabel[kind] : '手动收录'}</h2>
        <button type="button" disabled={busy} onClick={onClose} aria-label="取消收录"><X size={19}/></button>
      </header>
      {hit && <p>{sourceNames[hit.source]} · {hit.sourceId} · {hit.title}</p>}
      <fieldset disabled={busy}>
        {!hit && kinds.length > 1 && <label>作品分类<select value={kind} onChange={e => {
          const next = e.target.value as Kind
          setDraft({ ...reviewDraft(next, term), title: draft.title, year: draft.year })
          setError('')
        }}>{kinds.map(k => <option key={k} value={k}>{kindLabel[k]}</option>)}</select></label>}
        {field('title', '作品标题')}
        <div className="dc-pair">
          {field('year', reading ? '出版年份' : '年份')}
          {kind === 'anime' ? <label>动画类型<select value={draft.type} onChange={e => setDraft({ ...draft, type: e.target.value as MediaType })}>
            {Object.entries(TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label> : field('region', '地区')}
        </div>
        {reading && field('author', '作者')}
        {kind !== 'anime' && field('edition', reading ? '版本' : '版本 / 季度', reading ? '例如：修订版、译本' : '例如：第二季、导演剪辑版')}
        {!!versions.length && <div className="dc-compare"><strong>已有记录 · 请对照版本</strong>
          {versions.map(v => <button type="button" key={v.id} onClick={() => onOpen(v.id)}>{v.title} · {v.detail}</button>)}
        </div>}
        {hit?.reviewKind && <label className="dc-check"><input type="checkbox" required/>书目未确认体裁，我已核对为{kindLabel[kind]}。</label>}
        <p>{kind === 'anime' ? '加入想看，不联网补全资料。' : '新版本的进度从零开始，不影响其他收藏。'}</p>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="dc-primary" type="submit" disabled={busy || !draft.title.trim()}><Check size={16}/>{busy ? '保存中…' : '确认收藏'}</button>
      </footer>
    </form>
  </dialog>
}
