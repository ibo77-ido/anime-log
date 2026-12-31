import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { TYPE_LABEL, type MediaType, type SeasonRow } from '@/types'
import { kindLabel, relatedVersions, saveReview, type Kind, type Review, type Version } from '@/lib/discovery'
import { blankPosition, type ShelfRecord } from '@/lib/mediaShelf'
import { sourceNames } from '@/lib/discoverySearch'
import type { LocalKey } from '@/lib/r7'

interface Props {
  initial: Review; kinds: Kind[]; versions: Version[]; rows: SeasonRow[]; shelf: ShelfRecord[]
  onClose: () => void; onSave: (version: Version, kind: Kind, manual: boolean) => void; onOpen: (id: LocalKey) => void
}
export default function DiscoveryReview({ initial, kinds, versions, rows, shelf, onClose, onSave, onOpen }: Props) {
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [discard, setDiscard] = useState<'close' | LocalKey>()
  const restore = useRef<HTMLElement | null>(null)
  const lock = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const id = useId()
  const { kind, hit } = draft
  const reading = kind === 'novel' || kind === 'manga'
  const movie = kind === 'movie' || (kind === 'anime' && draft.type === 'movie')
  const unit = kind === 'anime' ? '集' : blankPosition(kind).unit
  const matches = useMemo(() => relatedVersions(kind, draft.title, rows, shelf, versions), [kind, draft.title, rows, shelf, versions])
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    if (!initial.title) titleInput.current?.focus()
    return () => element.close()
  }, [initial.title])
  function leave(target: 'close' | LocalKey, confirmed = false) {
    if (lock.current) return
    if (!confirmed && (Object.keys(draft) as (keyof Review)[]).some(key => draft[key] !== initial[key])) {
      restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setDiscard(target)
      return
    }
    if (target === 'close') onClose()
    else onOpen(target)
  }
  function keepEditing() {
    setDiscard(undefined)
    requestAnimationFrame(() => {
      if (dialog.current?.open) (restore.current?.isConnected ? restore.current : titleInput.current)?.focus()
    })
  }
  async function submit() {
    if (lock.current || discard) return
    lock.current = true
    setError('')
    setBusy(true)
    try {
      const version = await saveReview(draft)
      if (dialog.current?.open) onSave(version, kind, !hit)
    } catch (e) {
      setError(e instanceof Error ? e.message : '未能保存，请重试。')
      setBusy(false)
      lock.current = false
    }
  }
  function field(key: 'title' | 'year' | 'author' | 'edition' | 'region', label: string, hint?: string) {
    return <label>{label}<input ref={key === 'title' ? titleInput : undefined} required={key === 'title'} maxLength={key === 'year' ? 12 : 180}
      value={draft[key]} placeholder={hint} onChange={e => setDraft({ ...draft, [key]: e.target.value })}/></label>
  }
  const progress = movie ? <label className="dc-check"><input type="checkbox" checked={draft.progress === 1}
    onChange={e => setDraft({ ...draft, progress: e.target.checked ? 1 : undefined })}/>已看完</label>
    : <label>{reading ? '当前' : '已看'}{unit}数<input type="number" min="0" max="9999999" step="1" inputMode="numeric"
        placeholder="可选" value={draft.progress ?? ''} onChange={e => setDraft({ ...draft,
          progress: e.target.value ? e.target.valueAsNumber : undefined })}/></label>
  return <dialog className="dc-review" ref={dialog} aria-labelledby={id} onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); discard ? keepEditing() : leave('close') }}>
    <form onChange={() => setError('')} onSubmit={e => { e.preventDefault(); void submit() }}>
      <header><h2 id={id}>{hit ? '核对并收藏 · ' + kindLabel[kind] : '手动收录'}</h2>
        <button type="button" disabled={busy || !!discard} onClick={() => leave('close')} aria-label="取消收录"><X size={19}/></button>
      </header>
      {hit && <p>{sourceNames[hit.source]} · {hit.sourceId} · {hit.title}</p>}
      {hit && error && <button type="button" disabled={busy || !!discard} onClick={() => {
        setDraft({ ...draft, hit: undefined })
        setError('')
      }}>保留填写的内容，改为手动收录</button>}
      <fieldset disabled={busy || !!discard}>
        {!hit && kinds.length > 1 && <label>作品分类<select value={kind} onChange={e => {
          // 同一作品改分类时保留输入的资料，集、章、话等不同单位的进度不可互换。
          setDraft({ ...draft, kind: e.target.value as Kind, progress: undefined })
        }}>{kinds.map(k => <option key={k} value={k}>{kindLabel[k]}</option>)}</select></label>}
        {field('title', '作品标题')}
        <div className="dc-pair">
          {field('year', reading ? '出版年份' : '年份')}
          {kind === 'anime' ? <label>动画类型<select value={draft.type} onChange={e => {
            const type = e.target.value as MediaType
            setDraft({ ...draft, type, progress: movie !== (type === 'movie') ? undefined : draft.progress })
          }}>
            {Object.entries(TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label> : field('region', '地区')}
        </div>
        {reading && field('author', '作者')}
        {kind === 'anime' ? progress : <div className="dc-pair dc-edition">
          {field('edition', reading ? '版本' : '版本 / 季度', reading ? '修订版、译本' : '第二季、导演剪辑版')}{progress}
        </div>}
        {!!matches.length && <div className="dc-compare"><strong>已有记录 · 请对照版本</strong>
          {matches.map(v => <button type="button" key={v.id} onClick={() => leave(v.id)}>{[v.title, v.range, v.detail].filter(Boolean).join(' · ')}</button>)}
        </div>}
        {hit?.reviewKind && <label className="dc-check"><input type="checkbox" required/>书目未确认体裁，我已核对为{kindLabel[kind]}。</label>}
        <p>{draft.progress ? '同时记入今天的足迹，不改变已有记录。' : kind === 'anime' ? '仅加入想看，不联网补全资料。' : '进度留空只收藏，不影响其他版本。'}</p>
      </fieldset>
      {discard ? <footer key="discard">
        <p role="alert">{discard === 'close' ? '有未保存的更改，确定放弃吗？' : '放弃草稿并打开已有记录？草稿进度不会写入。'}</p>
        <button type="button" autoFocus onClick={keepEditing}>继续编辑</button>
        <button type="button" onClick={() => leave(discard, true)}>放弃更改</button>
      </footer> : <footer key="edit">{error && <p role="alert">{error}</p>}
        <button type="button" disabled={busy} onClick={() => leave('close')}>取消</button>
        <button className="dc-primary" type="submit" disabled={busy || !draft.title.trim()}><Check size={16}/>{busy ? '保存中…' : draft.progress ? '收藏并记进度' : '确认收藏'}</button>
      </footer>}
    </form>
  </dialog>
}
