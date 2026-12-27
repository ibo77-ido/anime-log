import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, CalendarDays, ChartNoAxesColumn, Check, ChevronRight, Ellipsis, Footprints, History, List, Pencil, Plus, Sparkles, Undo2, X } from 'lucide-react'
import DateInput from '@/components/DateInput'
import { positionLabel, removed, type Position, type ShelfRecord } from '@/lib/mediaShelf'
import { categories, categoryOf, type Category, type LocalKey } from '@/lib/r7'
import { clockOf } from '@/lib/timeline'
import { buildTrail, covers, editionLabel, filterTrail, ranges, reviewTrail, seasonLabel, trailRange, trailSpan,
  type TrailEntry, type TrailFilter, type TrailRange, type TrailRef, type TrailTarget } from '@/lib/trail'
import { captureTrail, loadTrail, restoreTrail, saveTrail, trailPage, type TrailAnchor } from '@/lib/trailSession'
import { backfillTrail, correctTrailDate, readTrailData, undoTrailChange, undoTrailProgress, type TrailChange } from '@/lib/trailStore'
import { useLive, useLiveError } from '@/lib/useLive'
import { dateHeading, dateKeyOf, formatWatchDate, todayText, toInputValue, watchDateOf } from '@/lib/watchdate'
import type { SeasonRow } from '@/types'
import './trail.css'

interface Props {
  rows: SeasonRow[]; shelf: ShelfRecord[]; mediaLab: boolean
  onEditor?: (editor?: { back: () => void }) => void
  onOpen: (id: LocalKey) => void; onHistory: (seasonId?: string) => void; onAsk: (id: LocalKey) => void
}
type Editor = { kind: 'add'; target?: TrailTarget } | { kind: 'date' | 'undo'; target: TrailRef }
type Notice = { text: string; undo?: TrailChange; error?: boolean }
function errorText(error: unknown) {
  return error instanceof Error ? error.message : '未能保存，请重新核对。'
}
const keyOf = (target: TrailTarget): LocalKey => target.kind === 'anime' ? `season:${target.row.season.id}` : `record:${target.row.id}`
const nameOf = (target: TrailTarget) => target.kind === 'anime'
  ? `${target.row.work.title} · ${seasonLabel(target.row)}` : `${target.row.title} · ${editionLabel(target.row)}`

// 切换试用范围时不能沿用 useLive 的上一帧数据、编辑器草稿或撤销回执。
export default function Trail(props: Props) {
  return <TrailPage key={String(props.mediaLab)} {...props} />
}

function TrailPage({ rows, shelf, mediaLab, onOpen, onAsk, onHistory, onEditor }: Props) {
  const [initial] = useState(() => loadTrail(mediaLab))
  const [filter, setFilter] = useState(initial.filter)
  const [limit, setLimit] = useState(initial.limit)
  const [today, setToday] = useState(() => todayText())
  const [editor, setEditor] = useState<Editor>()
  const [expanded, setExpanded] = useState(() => initial.filter.mode === 'log' && initial.anchor &&
    ['ask', 'season', 'fill', 'undo'].includes(initial.anchor.action) ? initial.anchor.id : '')
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const pending = useRef<TrailAnchor | undefined>(initial.anchor)
  const view = useRef({ filter, limit })
  const data = useLive(() => readTrailData(mediaLab), [mediaLab])
  const error = useLiveError()
  const trail = useMemo(() => data && buildTrail(rows, shelf, data, mediaLab), [rows, shelf, data, mediaLab])
  const range = useMemo(() => trailRange(filter, today), [filter, today])
  const group = useMemo(() => trail && range ? filterTrail(trail, range, filter.category) : null, [trail, range, filter.category])
  const review = useMemo(() => filter.mode === 'review' && group ? reviewTrail(group.entries) : null, [filter.mode, group])
  const count = review ? review.targets.length : group?.entries.length ?? 0
  const activeFilters = Number(filter.range !== 'all') + Number(filter.category !== 'all')
  const title = `${ranges[filter.range]} · ${mediaLab ? categories[filter.category] : '动画'}`

  useEffect(() => {
    const refresh = () => setToday(todayText())
    const d = new Date()
    const timer = window.setTimeout(refresh, new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - d.getTime() + 100)
    window.addEventListener('focus', refresh)
    return () => { clearTimeout(timer); window.removeEventListener('focus', refresh) }
  }, [today])

  useLayoutEffect(() => {
    const el = root.current
    if (!el || !data || editor || !pending.current) return
    const anchor = pending.current
    const index = review ? review.targets.findIndex(t => t.latest.target === anchor.id) : group?.entries.findIndex(e => e.id === anchor.id) ?? -1
    if (index >= limit) { setLimit(index + trailPage); return }
    pending.current = undefined
    if (restoreTrail(el, anchor)) setNotice(prev => prev ?? { text: '原记录已不在当前范围，返回相邻位置。' })
  }, [data, group, review, limit, editor])

  function remember() {
    if (!root.current || !data || editor) return
    const anchor = captureTrail(root.current)
    saveTrail(mediaLab, { ...view.current, anchor })
    return anchor
  }
  // 换筛选时旧视图的清理不能覆盖新值；仅在切走页面时留下回位锚点。
  useLayoutEffect(() => {
    view.current = { filter, limit }
    if (!pending.current) remember()
  }, [filter, limit, !!data, editor])
  useLayoutEffect(() => {
    if (!data || editor) return
    const el = root.current!
    let frame = 0
    const scroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; remember() })
    }
    el.addEventListener('scroll', scroll)
    window.addEventListener('pagehide', remember)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', scroll)
      window.removeEventListener('pagehide', remember)
      pending.current ??= remember()
    }
  }, [!!data, !!editor])

  function update(patch: Partial<TrailFilter>) {
    const next = { ...filter, ...patch }
    setFilter(next)
    setLimit(trailPage)
    setExpanded('')
    pending.current = undefined
    if (root.current) root.current.scrollTop = 0
    saveTrail(mediaLab, { filter: next, limit: trailPage })
  }
  function start(edit: Editor) {
    pending.current = remember()
    setNotice(undefined)
    setEditor(edit)
    if (root.current) root.current.scrollTop = 0
  }
  function saved(change?: TrailChange) {
    setEditor(undefined)
    if (!change) {
      setNotice({ text: '这次进度已撤销。' })
      return
    }
    const moved = range && !covers(range, trailSpan(change.date))
    setNotice({ text: `${change.previous ? '日期已改至' : '已补记到'} ${formatWatchDate(change.date)}${moved ? '，不在当前时间范围内。' : '。'}`, undo: change })
  }
  async function undo(change: TrailChange) {
    if (busy) return
    setBusy(true)
    try {
      await undoTrailChange(change)
      setNotice({ text: change.previous ? `已恢复到 ${formatWatchDate(change.previous)}。` : '补记已撤销。' })
    } catch (e) { setNotice({ text: errorText(e), error: true }) } finally { setBusy(false) }
  }
  const open = (id: LocalKey) => { remember(); onOpen(id) }
  const ask = (id: LocalKey) => { remember(); onAsk(id) }
  const history = (id?: string) => { remember(); onHistory(id) }
  const reset = () => update({ range: 'all', category: 'all' })

  return <div className="trail-page" ref={root} role="region" aria-label="足迹">
    {editor ? <TrailEditor onEditor={onEditor} edit={editor} rows={rows} shelf={mediaLab ? shelf : []} category={filter.category}
      onCancel={() => setEditor(undefined)} onSaved={saved} onHistory={onHistory} /> :
      <div className="trail-wrap">
        <header className="trail-bar">
          <div className="trail-line">
            <h1><Footprints size={23} aria-hidden="true" />足迹</h1>
            <div className="trail-tabs" role="group" aria-label="足迹视图">
              <button aria-pressed={!review && filter.mode === 'log'} onClick={() => update({ mode: 'log' })}><List size={16} />记录</button>
              <button aria-pressed={filter.mode === 'review'} onClick={() => update({ mode: 'review' })}><ChartNoAxesColumn size={16} />回顾</button>
            </div>
            <button className="trail-history" data-trail-action="history" title="动画历史与批量补记" aria-label="动画历史与批量补记" onClick={() => history()}>
              <History size={18} /><span>动画历史</span>
            </button>
            <button className="trail-primary" disabled={!data || busy} data-trail-action="add" onClick={() => start({ kind: 'add' })}><Plus size={17} />补记</button>
          </div>
          <div className="trail-scope">
            <label><CalendarDays size={16} /><select aria-label="时间范围" value={filter.range} onChange={e => update({ range: e.target.value as TrailRange })}>
              {Object.entries(ranges).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
            {mediaLab ? <label><select aria-label="作品分类" value={filter.category} onChange={e => update({ category: e.target.value as Category })}>
              {Object.entries(categories).map(([k, v]) => <option key={k} value={k}>{k === 'all' ? '全部分类' : v}</option>)}
            </select></label> : <span>动画</span>}
            {activeFilters > 0 && <button className="trail-clear" aria-label={`清除 ${activeFilters} 项筛选`} onClick={reset}><X size={15} />{activeFilters}</button>}
          </div>
        </header>
        {filter.range === 'custom' && <div className="trail-custom">
          <label>从<input type="date" min="1900-01-01" max="2200-12-31" value={filter.from} onChange={e => update({ from: e.target.value })} /></label>
          <label>到<input type="date" min="1900-01-01" max="2200-12-31" value={filter.to} onChange={e => update({ to: e.target.value })} /></label>
        </div>}
        <div className="trail-info">
          <span>{group && `${review?.count ?? group.entries.length} 条 · `}{range && filter.range !== 'all' ? `${range.from} 至 ${range.to}` : '按发生时间倒序'}</span>
          <span>本地日期 · {Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
        </div>
        {error && <p className="trail-error" role="alert">读取失败，记录可能不是最新。请检查本机存储后重试。</p>}
        {!error && !data && <p role="status">正在读取足迹…</p>}
        {!range && <p className="trail-error" role="alert">请选好起止日期，结束日不能早于开始日。</p>}
        {group && <>
          {group.partial > 0 && <p className="trail-hint">另有 {group.partial} 条只记到月或年，当前范围未完整覆盖，未计入。</p>}
          {group.gaps.length > 0 && <details className="trail-gaps">
            <summary>历史从启用记录后开始 · {group.gaps.length} 个版本</summary>
            <p>启用前只有位置，没有发生日期。不推算之前看了几集、读了几章。</p>
            {group.gaps.slice(0, limit).map(r => <button key={r.id} data-trail-key={`gap:${r.id}`} data-trail-action="gap" onClick={() => open(`record:${r.id}`)}>{r.title} · {editionLabel(r)}<ChevronRight size={16}/></button>)}
            {group.gaps.length > limit && <button onClick={() => setLimit(n => n + trailPage)}>查看更多版本</button>}
          </details>}
          {review ? <Review result={review} limit={limit} onOpen={open} onAsk={ask} /> :
            <div className="trail-list">{group.entries.slice(0, limit).map((entry, i) => <TrailItem key={entry.id} entry={entry}
              heading={i === 0 || dateKeyOf(group.entries[i - 1].date) !== dateKeyOf(entry.date)}
              expanded={expanded === entry.id} onToggle={() => setExpanded(expanded === entry.id ? '' : entry.id)}
              onEdit={start} onOpen={open} onAsk={ask} onHistory={history} />)}</div>}
          {!count && !error && <div className="trail-empty" role="status">
            <Footprints size={28} /><b>{title} · 暂无{review ? '可回顾的' : ''}记录</b>
            <p>记下实际看过、读过的位置后，这里才会出现足迹。</p>
            {activeFilters > 0 && <button onClick={reset}>查看全部时间与分类</button>}
          </div>}
          {count > limit && <button className="trail-more" onClick={() => setLimit(n => n + trailPage)}>再显示 {Math.min(trailPage, count - limit)} 条</button>}
        </>}
        {notice && <div className={`trail-notice${notice.error ? ' trail-error' : ''}`} role={notice.error ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          {notice.undo && <button disabled={busy} onClick={() => void undo(notice.undo!)}><Undo2 size={17}/>撤销</button>}
          <button aria-label="关闭提示" disabled={busy} onClick={() => setNotice(undefined)}><X size={16}/></button>
        </div>}
      </div>}
  </div>
}

function TrailItem({ entry: e, heading, expanded, onToggle, onOpen, onAsk, onHistory, onEdit }: Pick<Props, 'onOpen' | 'onAsk' | 'onHistory'> & {
  entry: TrailEntry; heading: boolean; expanded: boolean; onToggle: () => void; onEdit: (edit: Editor) => void
}) {
  const ref = e.ref
  const name = `${e.title} · ${e.edition}`
  const body = <>
    <span className="trail-identity"><span className="trail-badge">{categories[e.category]}</span><b>{e.title}</b></span>
    <span className="trail-edition">{e.edition}</span>
    <span className="trail-change">{e.change}</span>
  </>
  return <>
    {heading && <h2 className="trail-date">{dateHeading(e.date)}{e.date.precision !== 'day' && <small>仅记到{e.date.precision === 'month' ? '月' : '年'}</small>}</h2>}
    <article className="trail-item" data-trail-key={e.id}>
      {ref ? <button className="trail-target" data-trail-action="open" onClick={() => onOpen(e.target)} aria-label={`打开${name}，${e.change}`}>{body}<ChevronRight size={15}/></button>
        : <div className="trail-target">{body}</div>}
      <div className="trail-stamp">
        <span>{e.source}</span><span>录入 {todayText(new Date(e.recordedAt))} {clockOf(e.recordedAt)}</span>
      </div>
      {ref ? <div className="trail-tools">
        <button data-trail-action="date" title="修改发生日期" aria-label={`修改发生日期：${name}，${e.change}`} onClick={() => onEdit({ kind: 'date', target: ref })}>
          <Pencil size={16}/><span>改日期</span>
        </button>
        <button data-trail-action="more" aria-label={`更多操作：${name}`} aria-expanded={expanded} onClick={onToggle}><Ellipsis size={20}/></button>
      </div> : <small className="trail-readonly">已移除 · 只读，请先恢复再编辑</small>}
      {ref && expanded && <div className="trail-actions">
        <button data-trail-action="fill" onClick={() => onEdit({ kind: 'add', target: ref })}><Plus size={16}/>补记{ref.kind === 'anime' ? '本季' : '此版本'}</button>
        {ref.kind === 'anime' && <button data-trail-action="season" onClick={() => onHistory(ref.log.seasonId)}><History size={16}/>本季历史</button>}
        <button data-trail-action="ask" onClick={() => onAsk(e.target)}><Sparkles size={16}/>问助手</button>
        {e.canUndo && <button data-trail-action="undo" onClick={() => onEdit({ kind: 'undo', target: ref })}><Undo2 size={16}/>撤销进度</button>}
      </div>}
    </article>
  </>
}

function Review({ result, limit, onOpen, onAsk }: Pick<Props, 'onOpen' | 'onAsk'> & { result: ReturnType<typeof reviewTrail>; limit: number }) {
  const { anime, units, targets, archived, coarse, count } = result
  return <section className="trail-review" aria-label="本范围回顾">
    {count > 0 && <>
      <div className="trail-metrics">
        <div><span>有记录的季或版本</span><b>{targets.length}</b> 个</div>
        {anime.coverage.included > 0 && <>
          <div><span>动画净推进</span><b>{anime.episodes}</b> 集</div>
          <div><span>动画活跃日</span><b>{anime.activeDays}</b> 天</div>
        </>}
        {Array.from(units, ([unit, n]) => <div key={unit}><span>{unit === '章' ? '小说' : unit === '话' ? '漫画' : '影视'} · 按{unit}记位置</span><b>{n}</b> 次</div>)}
      </div>
      {units.size > 0 && <p className="trail-hint">书架按位置变动次数分列，不推算看完的集数、读过的章节或时长。</p>}
      {coarse > 0 && <p className="trail-hint">{coarse} 条只记到月或年，不计入活跃日。</p>}
    </>}
    {archived > 0 && <p className="trail-hint">回收站中的 {archived} 条单季快照只在记录中展示，不计入回顾。</p>}
    {targets.length > 0 && <h2 className="trail-date">按季与版本回看</h2>}
    {targets.slice(0, limit).map(({ latest: e, count: n }) => {
      const summary = <><span><b>{e.title}</b> · {e.edition}<small>{formatWatchDate(e.date)} · {e.change}</small></span>
        <strong>{n} 条{e.log && <small>净增 {anime.perSeason.get(e.log.seasonId) ?? 0} 集</small>}</strong></>
      return <div className="trail-summary" key={e.target} data-trail-key={e.target}>
        {e.ref ? <>
          <button data-trail-action="open" className="trail-recap" onClick={() => onOpen(e.target)}>{summary}<ChevronRight size={16}/></button>
          <button data-trail-action="ask" aria-label={`问助手：${e.title} · ${e.edition}`} onClick={() => onAsk(e.target)}><Sparkles size={17}/></button>
        </> : <div className="trail-recap">{summary}<small>已移除 · 只读</small></div>}
      </div>
    })}
  </section>
}

function TrailEditor({ edit, rows, shelf, category, onCancel, onSaved, onHistory, onEditor }: Pick<Props, 'rows' | 'shelf' | 'onHistory' | 'onEditor'> & {
  edit: Editor; category: Category; onCancel: () => void; onSaved: (change?: TrailChange) => void
}) {
  const [target, setTarget] = useState<TrailTarget | undefined>(edit.target)
  const [position, setPosition] = useState(edit.target?.kind === 'shelf' ? edit.target.row.position : undefined)
  const [ep, setEp] = useState('')
  const [query, setQuery] = useState('')
  const [date, setDate] = useState(() => edit.kind === 'add' ? todayText() : toInputValue(edit.target.kind === 'anime'
    ? watchDateOf(edit.target.log) : { ts: edit.target.event.occurredAt, precision: 'day' }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const [initialDate] = useState(date)
  const [leaving, setLeaving] = useState(false)
  function back() {
    if (busy) return
    if (leaving) { setLeaving(false); return }
    if (ep || date !== initialDate || (position && target?.kind === 'shelf' && position !== target.row.position)) setLeaving(true)
    else onCancel()
  }
  const backRef = useRef(back)
  useLayoutEffect(() => { backRef.current = back })
  useLayoutEffect(() => {
    onEditor?.({ back: () => backRef.current() })
    return () => onEditor?.()
  }, [onEditor])
  const choices = useMemo(() => {
    if (edit.target) return []
    const options: TrailTarget[] = []
    if (category === 'all' || category === 'anime') {
      for (const row of rows) if (!row.work.deletedAt) options.push({ kind: 'anime', row })
    }
    for (const row of shelf) if (!removed(row) && (category === 'all' || categoryOf(row.kind) === category)) options.push({ kind: 'shelf', row })
    return options.map(option => ({ option, key: keyOf(option), name: nameOf(option) })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  }, [edit, category, rows, shelf])
  const filtered = choices.filter(c => c.name.toLowerCase().includes(query.trim().toLowerCase()))
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  function pick(key: string) {
    const next = choices.find(c => c.key === key)?.option
    setTarget(next)
    setEp('')
    setPosition(next?.kind === 'shelf' ? next.row.position : undefined)
    setError('')
    if (next?.kind === 'shelf' && date.length !== 10) setDate(todayText())
  }
  async function save() {
    if (busy || !target) return
    setBusy(true)
    setError('')
    try {
      if (edit.kind === 'undo') {
        await undoTrailProgress(edit.target)
        onSaved()
      } else if (edit.kind === 'date') onSaved(await correctTrailDate(edit.target, date))
      else onSaved(await backfillTrail(target, date, target.kind === 'anime' ? Number(ep) : position!))
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  const title = edit.kind === 'add' ? '补记足迹' : edit.kind === 'date' ? '修改发生日期' : '撤销这次进度'
  return <section className="trail-editor" onKeyDown={e => {
    if (e.key === 'Escape' && !busy && !e.nativeEvent.isComposing) { e.stopPropagation(); back() }
  }}>
    <button disabled={busy} onClick={back}><ArrowLeft size={17}/>返回足迹</button>
    <h2 tabIndex={-1} ref={heading}>{title}</h2>
    {leaving && <div className="trail-save" role="group" aria-label="未保存的足迹">
      <span>放弃未保存的修改？</span>
      <button autoFocus onClick={() => setLeaving(false)}>继续编辑</button>
      <button onClick={onCancel}>放弃更改</button>
    </div>}
    <fieldset disabled={busy || leaving} aria-label={title}>
      {!edit.target && <>
        {choices.length > 8 && <label>查找收藏<input type="search" value={query} placeholder="输入作品名、季名或版本" onChange={e => { setQuery(e.target.value); pick('') }}/></label>}
        <label>原季或版本 · {categories[category]}<select value={target ? keyOf(target) : ''} onChange={e => pick(e.target.value)}>
          <option value="">{filtered.length ? '选择一项' : '没有匹配的收藏'}</option>
          {filtered.map(c => <option key={c.key} value={c.key}>{c.name} · {c.key.slice(-6)}</option>)}
        </select></label>
      </>}
      {target && <>
        <div className="trail-preview">
          <b>{nameOf(target)}</b>
          {edit.kind === 'add' ? <span>当前位置：{target.kind === 'anime' ? `已看 ${target.row.season.watchedEps} 集` : positionLabel(target.row.position)}</span>
            : <span>{edit.target.kind === 'anime' ? `${edit.target.log.fromEp} → ${edit.target.log.toEp} 集`
              : `${positionLabel(edit.target.event.before)} → ${positionLabel(edit.target.event.after)}`}</span>}
        </div>
        {edit.kind !== 'undo' && <div className="trail-date-control">
          {target.kind === 'anime' ? <><span>实际观看日期</span><DateInput value={date} onChange={setDate} quick /></> :
            <label>实际{categoryOf(target.row.kind) === 'screen' ? '观看' : '阅读'}日期<input type="date" min="1970-01-01" max={todayText()} value={date} onChange={e => setDate(e.target.value)} /></label>}
        </div>}
        {edit.kind === 'date' ? <p>只改发生日期，不改变集数或位置。</p> : edit.kind === 'undo' ?
          <p>将回到这条记录之前的位置。若已有后续进度，将停止撤销。</p> : <>
            {target.kind === 'anime' ? <>
              <label>看到第几集<input type="number" inputMode="numeric" min={target.row.season.watchedEps + 1} value={ep} onChange={e => setEp(e.target.value)} /></label>
              <button onClick={() => onHistory(target.row.season.id)}><History size={16}/>打开本季历史与批量补记</button>
            </> : position && <PositionFields position={position} onChange={setPosition} />}
            <p>补记会把{target.kind === 'anime' ? '本季进度' : '此版本的当前位置'}更新为上面填写的值。只改日期请返回原记录。</p>
          </>}
      </>}
      {error && <p className="trail-error" role="alert">{error}</p>}
      <div className="trail-save">
        <button className="trail-primary" disabled={!target || busy} onClick={() => void save()}><Check size={16}/>{busy ? '保存中…' : edit.kind === 'undo' ? '确认撤销' : edit.kind === 'date' ? '保存日期' : '确认补记'}</button>
        <button onClick={back}>取消</button>
      </div>
    </fieldset>
  </section>
}

function PositionFields({ position: p, onChange }: { position: Position; onChange: (position: Position) => void }) {
  return <div className="trail-fields">
    {p.unit !== '部' && <label>第几{p.unit}<input type="number" min={0} inputMode="numeric" value={p.number || ''} onChange={e => onChange({ ...p, number: Number(e.target.value) })}/></label>}
    {'volume' in p ? <>
      <label>卷 / 册<input value={p.volume} maxLength={50} onChange={e => onChange({ ...p, volume: e.target.value })}/></label>
      <label>章节名<input maxLength={180} value={p.chapter} onChange={e => onChange({ ...p, chapter: e.target.value })}/></label>
      <label>页码<input type="number" min={0} inputMode="numeric" value={p.page || ''} onChange={e => onChange({ ...p, page: Number(e.target.value) })}/></label>
    </> : <>
      {p.unit === '期' && <label>期数播出日<input type="date" value={p.date} onChange={e => onChange({ ...p, date: e.target.value })}/></label>}
      <label>播放位置（秒）<input type="number" min={0} inputMode="numeric" value={p.seconds || ''} onChange={e => onChange({ ...p, seconds: Number(e.target.value) })}/></label>
    </>}
    <label>分段 / 番外<input maxLength={32} value={p.part} onChange={e => onChange({ ...p, part: e.target.value })}/></label>
    <label className="trail-finished"><input type="checkbox" checked={p.done} onChange={e => onChange({ ...p, done: e.target.checked })}/>已完成此版本</label>
  </div>
}
