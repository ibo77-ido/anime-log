import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, CirclePlay, Check, CheckSquare, ChevronDown, ChevronUp, LayoutGrid, List, Plus, Search, SlidersHorizontal, Undo2, X } from 'lucide-react'
import { categories, categoryOf, type LibraryProps, type LocalKey } from '@/lib/r7'
import { intents, libraryGroups, matchesLibrary, progressLabels, projectLibrary, quickPosition,
  releases, resumeEntry, scopedEntries, sorts, targetOf, type Entry, type Intent, type LibraryView } from '@/lib/crossLibrary'
import { libraryAnchor, libraryOffset, loadLibrarySession, pageSize, saveLibrarySession, updateLibraryView } from '@/lib/crossLibraryView'
import { db } from '@/db'
import { setRecordStates, type StateChange } from '@/lib/crossLibraryStore'
import { mediaLabels, positionLabel, type ShelfRecord } from '@/lib/mediaShelf'
import { changeRecord } from '@/lib/mediaStore'
import { finishTarget } from '@/lib/runstate'
import { useLive } from '@/lib/useLive'
import { RecentShelf, shelfSummary } from './ShelfStart'
import { ResumeOptions } from './MediaResume'
import { WallCover } from './WallCover'
import { LibrarySearchHost, LibrarySearchSlot } from './LibrarySearchSlot'
import './crossLibrary.css'

export { RecordTools } from './CrossLibraryTools'

const resetFilters = { intent: '', kind: '', region: '', progress: '', release: '', localFilters: undefined } as const
const addKinds = Object.keys(mediaLabels) as ShelfRecord['kind'][]
const errorText = (e: unknown) => e instanceof Error ? e.message : '保存失败，请重试。'
const detail = (e: Entry) => [e.media, e.edition, e.year].filter(Boolean).join(' · ')

function options(labels: Record<string, string>) {
  return Object.entries(labels).map(([k, label]) => <option key={k} value={k}>{label}</option>)
}

function quickLabel(e: Entry) {
  if (e.trash) return '恢复'
  if (e.record) {
    if (e.record.position.done) return '查看'
    if (quickPosition(e.record)) return e.kind === 'movie' ? '看完' : '+1 集'
    return e.kind === 'variety' ? '记期数' : '记位置'
  }
  if (e.anime && e.intent === 'doing') {
    const { season, work } = e.anime
    const limit = finishTarget(season, season.mediaType ?? work.type)
    if (limit == null || season.watchedEps < limit) return '+1 集'
  }
  return '查看'
}

interface Notice { message: string; undo?: () => Promise<unknown>; error?: boolean }
export default function CrossLibrary(props: LibraryProps) {
  return <LibraryPage key={props.category} {...props} />
}

function LibraryPage({ rows, shelf, category, onOpen, onAdd, onBump, onDiscover, onScope }: LibraryProps) {
  const [session] = useState(() => loadLibrarySession(category))
  const [view, setView] = useState(session.view)
  const [count, setCount] = useState(session.count)
  const [seasons, setSeasons] = useState(session.seasons)
  const [searching, setSearching] = useState(!!view.query)
  const [panel, setPanel] = useState<'filter' | 'add' | null>(null)
  const [batch, setBatch] = useState<StateChange[] | null>(null)
  const [newIntent, setNewIntent] = useState<Intent>('doing')
  const [notice, notify] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  const scroll = useRef<HTMLElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  const docked = !!useContext(LibrarySearchHost)
  const filterButton = useRef<HTMLButtonElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const restoring = useRef<'return' | 'layout' | false>(session.anchor ? 'return' : false)
  const nextPageFocus = useRef(false)
  const states = useLive(() => db.recordStates.toArray())
  const entries = useMemo(() => projectLibrary(rows, shelf, states), [rows, shelf, states])
  const scope = useMemo(() => scopedEntries(entries, category, view), [entries, category, view])
  const matches = useMemo(() => matchesLibrary(scope, view), [scope, view])
  const groups = useMemo(() => libraryGroups(matches), [matches])
  useLayoutEffect(() => {
    if (!onScope) return
    const allowed = new Set(matches.filter(e => !e.trash).map(e => e.key))
    onScope(batch ? batch.map(({ row }) => `record:${row.id}` as const).filter(k => allowed.has(k)) : [...allowed])
    return () => onScope([])
  }, [matches, batch, onScope])
  const recent = !rows.length && !batch && !searching && category === 'all' && !view.trash && !view.kind && !view.region &&
    !view.intent && !view.release && !view.progress && shelfSummary(shelf)
  const resume = !batch && !searching && resumeEntry(matches, view)
  const records = matches.filter(e => e.record)
  const filterCount = [view.intent, view.progress, view.release, view.region, view.kind, view.trash].filter(Boolean).length
  const kinds = Object.fromEntries(scope.map(e => [e.kind, e.media]))
  const regions = Object.fromEntries(scope.filter(e => e.region).map(e => [e.region, e.region]))
  const query = view.query.trim()
  const categoryLabel = categories[view.everywhere && query ? 'all' : category]
  const items = () => [...scroll.current!.querySelectorAll<HTMLElement>('[data-group]')]
  function remember(focus?: string) {
    const el = scroll.current
    if (!el || restoring.current) return
    const viewport = el.getBoundingClientRect()
    const edge = toolbar.current?.getBoundingClientRect().bottom ?? viewport.top
    session.anchor = libraryAnchor(items(), viewport, edge, el.scrollTop, session.anchor, focus)
  }
  function go(focus: string, action: () => void) {
    remember(focus)
    saveLibrarySession(category, session)
    action()
  }
  useLayoutEffect(() => {
    const anchor = session.anchor, el = scroll.current
    if (!restoring.current || !anchor || !el || !states) return
    const index = groups.findIndex(g => g[0].group === anchor.group)
    if (index >= count) { setCount(index + pageSize); return }
    const cards = items()
    const missing = index < 0 && !!anchor.group
    const card = cards[missing ? Math.min(cards.length - 1, anchor.index) : index]
    const switching = restoring.current === 'layout'
    const visibleEdge = toolbar.current?.offsetHeight ?? 0
    if (card && (anchor.top > 0 || (switching && anchor.focus))) {
      const box = card.getBoundingClientRect()
      const offset = libraryOffset(anchor.offset, box.height, visibleEdge, el.clientHeight, switching)
      el.scrollTop += box.top - el.getBoundingClientRect().top - offset
    } else el.scrollTop = anchor.top
    // 切换布局或从分类导航过来时，不要把键盘焦点从当前控件抢走。
    if (!switching && anchor.focus && document.activeElement === document.body) {
      const found = [...el.querySelectorAll<HTMLElement>('[data-return]')].find(n => n.dataset.return === anchor.focus)
      const focus = found ?? card?.querySelector('button') ?? filterButton.current
      focus?.focus({ preventScroll: true })
      if (focus && (focus.getBoundingClientRect().bottom <= el.getBoundingClientRect().top + visibleEdge ||
        focus.getBoundingClientRect().top >= el.getBoundingClientRect().bottom)) focus.scrollIntoView({ block: 'nearest' })
    }
    if (missing) notify({ message: '原作品已不在当前筛选中，已回到附近位置。' })
    restoring.current = false
    remember()
  }, [session, states, groups, count, view.wall])
  useLayoutEffect(() => {
    if (!nextPageFocus.current || !scroll.current) return
    nextPageFocus.current = false
    const first = items()[count - pageSize]
    first?.querySelector<HTMLElement>('button:not(:disabled), select')?.focus()
  }, [count])
  useLayoutEffect(() => {
    Object.assign(session, { view, count, seasons })
    saveLibrarySession(category, session)
  }, [category, session, view, count, seasons])
  useEffect(() => {
    const save = () => saveLibrarySession(category, session)
    window.addEventListener('pagehide', save)
    return () => { save(); window.removeEventListener('pagehide', save) }
  }, [category, session])
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = window.setTimeout(() => notify(null), notice.undo ? 8500 : 4000)
    return () => window.clearTimeout(timer)
  }, [notice])
  function update(patch: Partial<LibraryView>) {
    if (patch.wall !== undefined) {
      remember()
      restoring.current = 'layout'
    }
    else if (patch.folded === undefined) {
      restoring.current = false
      session.anchor = undefined
      setCount(pageSize)
      if (scroll.current) scroll.current.scrollTop = 0
    }
    setView(updateLibraryView(view, category, patch))
  }
  function clearFilters() {
    update({ ...resetFilters, trash: false })
    filterButton.current?.focus({ preventScroll: true })
  }
  function togglePanel(name: 'filter' | 'add') {
    if (scroll.current) scroll.current.scrollTop = 0
    setPanel(panel === name ? null : name)
  }
  function closePanel() {
    const trigger = panel === 'filter' ? filterButton : addButton
    setPanel(null)
    trigger.current?.focus({ preventScroll: true })
  }
  function closeSearch() {
    update({ query: '' })
    setSearching(false)
    requestAnimationFrame(() => searchButton.current?.focus({ preventScroll: true }))
  }
  async function apply(action: () => Promise<Notice>) {
    if (busy) return
    setBusy(true)
    try { notify(await action()) }
    catch (e) { notify({ message: errorText(e), error: true }) }
    finally { setBusy(false) }
  }
  function act(e: Entry, focus: string) {
    const row = e.record
    if (e.anime && quickLabel(e) === '+1 集') { onBump(e.anime.season.id); return }
    if (row && e.trash) {
      void apply(async () => {
        const saved = await changeRecord(row, { action: 'restore' })
        return { message: '已恢复《' + row.title + '》', undo: () => changeRecord(saved, { action: 'remove' }) }
      })
      return
    }
    const position = row && quickPosition(row)
    if (!position || !row) { go(focus, () => onOpen(e.key)); return }
    void apply(async () => {
      const saved = await changeRecord(row, { action: 'progress', position })
      return { message: row.title + ' · ' + positionLabel(saved.position),
        undo: () => changeRecord(saved, { action: 'progress', position: row.position, undo: true }) }
    })
  }
  function saveBatch() {
    if (!batch?.length || !states) return
    void apply(async () => {
      await setRecordStates(batch, { intent: newIntent })
      setBatch(null)
      return { message: '已更新 ' + batch.length + ' 个版本的意愿，位置未改变。' }
    })
  }
  function addRecord() {
    if (category === 'manga' || category === 'novel') go('add', () => onAdd(category))
    else togglePanel('add')
  }
  const discover = () => go('discover', () => onDiscover(query, view.everywhere && query ? 'all' : category))
  const searchActions = searching && <>
    {category !== 'all' && query && <button onClick={() => update({ everywhere: !view.everywhere })}>
      {view.everywhere ? '仅搜' + categories[category] : '搜全部收藏'}</button>}
    {!view.trash && <button data-return="discover" onClick={discover}>到发现查找</button>}
    <button onClick={closeSearch} aria-label="关闭搜索">取消</button>
  </>
  const isEmpty = !scope.length && !view.trash && !filterCount && !query
  if (!states) return <section className="cl-library" aria-busy="true"><div className="cl-empty" role="status">正在读取收藏状态…</div></section>
  return <section ref={scroll} aria-label={categoryLabel + '作品库'} className="cl-library" onScroll={() => remember()}
    onKeyDown={e => {
      if (e.key !== 'Escape' || e.nativeEvent.isComposing || !(batch || panel || searching)) return
      e.preventDefault()
      e.stopPropagation()
      if (batch) setBatch(null)
      else if (panel) closePanel()
      else closeSearch()
    }}>
    <div className="cl-content">
      {batch ? <div ref={toolbar} className="cl-toolbar" role="group" aria-label="批量修改书架意愿">
        <strong>已选 {batch.length} 版</strong>
        <select aria-label="改为收藏意愿" value={newIntent} onChange={e => setNewIntent(e.target.value as Intent)}>{options(intents)}</select>
        <button disabled={busy || !batch.length} className="cl-primary" onClick={saveBatch}>确认更改</button>
        <button disabled={busy} onClick={() => setBatch(null)}>取消</button>
      </div> : <>
        <div ref={toolbar} className="cl-toolbar">
          <div className="cl-view-controls">
            <select aria-label="收藏意愿" value={view.intent} onChange={e => update({ intent: e.target.value as LibraryView['intent'] })}>
              <option value="">全部状态</option>{options(intents)}
            </select>
            <button ref={filterButton} aria-label={'筛选和排序' + (filterCount ? '，已选 ' + filterCount : '')}
              title="筛选和排序" aria-expanded={panel === 'filter'} onClick={() => togglePanel('filter')}>
              <SlidersHorizontal size={17}/><span className="cl-wide">筛选</span>{filterCount || null}
            </button>
            {filterCount > 0 && <button aria-label="清除全部筛选" title="清除全部筛选" onClick={clearFilters}><X size={16}/></button>}
            <select aria-label="排序" className="cl-wide" value={view.sort} onChange={e => update({ sort: e.target.value as LibraryView['sort'] })}>{options(sorts)}</select>
          </div>
          {docked && searching && <div className="cl-search cl-docked">{searchActions}</div>}
          <div className="cl-view-controls">
            {(!docked || !searching) && <LibrarySearchSlot input={input}>
              <button ref={searchButton} title="搜索作品库" aria-label="搜索作品库" aria-expanded={searching}
              onClick={() => { if (searching) closeSearch(); else { if (scroll.current) scroll.current.scrollTop = 0; setSearching(true); setPanel(null); requestAnimationFrame(() => input.current?.focus()) } }}>
                <Search size={18}/>{docked && '搜索' + categoryLabel + ' · 标题、版本、作者'}
              </button>
            </LibrarySearchSlot>}
            <button aria-label={view.wall ? '切为列表' : '切为封面墙'} title={view.wall ? '切为列表' : '切为封面墙'}
              onClick={() => update({ wall: !view.wall })}>{view.wall ? <List size={18}/> : <LayoutGrid size={17}/>}</button>
            {!view.trash && <button className="cl-primary" ref={addButton} data-return="add" aria-label="手动添加" title="手动添加" onClick={addRecord}>
              <Plus size={18}/><span className="cl-wide">手动添加</span></button>}
          </div>
        </div>
        {searching && <div className="cl-search">
          <LibrarySearchSlot input={input}>
            <label className="cl-search-field"><Search size={16}/><input ref={input} type="search" maxLength={180} autoComplete="off" value={view.query}
              aria-label={'搜索' + categoryLabel + '收藏'} placeholder={'搜索' + categoryLabel + ' · 标题、版本、作者'}
              onChange={e => update({ query: e.target.value })}/></label>
          </LibrarySearchSlot>
          {!docked && searchActions}
        </div>}
        {panel === 'add' && <div className="cl-panel cl-actions" aria-label="选择手动添加的类型">
          {addKinds.filter(k => category === 'all' || categoryOf(k) === category).map(k => <button key={k} onClick={() => {
            closePanel(); go('add', () => onAdd(k))
          }}>{mediaLabels[k]}</button>)}
          {category === 'all' && <button onClick={() => { closePanel(); go('add', () => onDiscover('', 'anime')) }}>去发现找动画</button>}
          <button onClick={closePanel}>取消</button>
        </div>}
        {panel === 'filter' && <div className="cl-panel">
          <div className="cl-fields">
            <label>类型<select value={view.kind} onChange={e => update({ kind: e.target.value })}>
              <option value="">所有类型</option>{options(kinds)}
              {view.kind && !kinds[view.kind] && <option value={view.kind}>原类型已无匹配</option>}
            </select></label>
            <label>我的位置<select value={view.progress} onChange={e => update({ progress: e.target.value as LibraryView['progress'] })}>
              <option value="">全部进度</option>{options(progressLabels)}</select></label>
            <label>发行状态<select value={view.release} onChange={e => update({ release: e.target.value as LibraryView['release'] })}>
              <option value="">不限发行</option>{options(releases)}</select></label>
            <label>地区<select value={view.region} onChange={e => update({ region: e.target.value })}>
              <option value="">所有地区</option>{options(regions)}
              {view.region && !regions[view.region] && <option>{view.region}</option>}</select></label>
            <label className="cl-narrow">排序<select value={view.sort} onChange={e => update({ sort: e.target.value as LibraryView['sort'] })}>{options(sorts)}</select></label>
          </div>
          <div className="cl-actions">
            <button aria-pressed={view.trash} onClick={() => update({ ...resetFilters, trash: !view.trash })}>{view.trash ? '返回收藏' : '书架回收站'}</button>
            {!view.trash && !!records.length && <button onClick={() => { closePanel(); setBatch([]) }}><CheckSquare size={15}/>批量改意愿</button>}
            <button className="cl-primary" onClick={closePanel}>完成</button>
          </div>
        </div>}
      </>}
      {resume && <div className={'cl-resume' + (view.folded ? ' is-folded' : '')}>
        <button aria-expanded={!view.folded} aria-label={view.folded ? '展开继续上次' : '收起继续上次'} onClick={() => update({ folded: !view.folded })}>
          {view.folded ? <ChevronDown size={16}/> : <ChevronUp size={16}/>}<span>继续上次</span>
        </button>
        {!view.folded && <button data-return="resume" onClick={() => go('resume', () => onOpen(resume.key))}>
          <span><strong><span className="cl-continue">继续上次 · </span>{resume.title}</strong><small>{detail(resume)}</small><small className="cl-resume-position">{resume.label}</small></span>
          {resume.kind === 'novel' || resume.kind === 'manga'
            ? <BookOpen size={18} aria-hidden="true"/> : <CirclePlay size={18} aria-hidden="true"/>}
        </button>}
        {!view.folded && resume.record && <ResumeOptions kind={resume.record.kind} workKey={resume.record.id}
          title={resume.record.title} edition={resume.record.edition} links={resume.record.links} />}
      </div>}
      {recent && <details className="cl-recent">
        <summary>{recent.total} 条收藏 · {recent.underway} 条进行中 · {recent.done} 条已完成</summary>
        <RecentShelf home={{ ...recent, open: r => go('recent', () => onOpen(`record:${r.id}`)) }} />
      </details>}
      {!isEmpty && <div className="cl-count" aria-live="polite">
        <span>{view.trash ? '书架回收站' : categoryLabel}</span>
        {matches.length > records.length &&
          <span>动画 {groups.length - records.length} 部 / {matches.length - records.length} 季</span>}
        {(!!records.length || !matches.length) && <span>{matches.length > records.length && '影视与阅读 '}{records.length} 个版本</span>}
        {view.intent && <span>意愿：{intents[view.intent]}</span>}
        {batch && <span>仅修改所选书架版本</span>}
      </div>}
      {!groups.length && <div className="cl-empty">
        <BookOpen size={28}/><strong>{isEmpty ? '还没有收藏' : view.trash ? '没有匹配的已移除版本' : '没有匹配的收藏'}</strong>
        {filterCount > 0 && <button onClick={clearFilters}>{view.trash ? '返回收藏' : '清除筛选'}</button>}
        {!view.trash && !searching && <button data-return="discover" className="cl-primary" onClick={discover}>{isEmpty ? '找第一部' : '到发现查找'}</button>}
      </div>}
      <div className={view.wall ? 'cl-list cl-wall' : 'cl-list'} onFocus={e => {
        if (e.target.dataset.return) remember(e.target.dataset.return)
      }}>
        {groups.slice(0, count).map(group => {
          const first = group[0], id = first.group, target = targetOf(group, seasons[id])
          const entry = target ?? first, row = entry.record, anime = entry.anime
          const selected = batch?.some(r => r.row.id === row?.id)
          const toggle = () => {
            if (!row || !batch) return
            setBatch(selected ? batch.filter(r => r.row.id !== row.id) : [...batch, { row, previous: states?.find(s => s.id === row.id) }])
          }
          const open = () => go(id, () => onOpen(target?.key ?? id))
          return <article className="cl-card" key={id} data-group={id} data-selected={!!selected}>
            <button data-return={id} className="cl-summary" onClick={batch ? toggle : open} disabled={!!batch && (!row || busy)}
              aria-pressed={batch && row ? !!selected : undefined}>
              <WallCover title={entry.title} seed={anime?.work.coverSeed ?? id}
                url={anime?.season.coverUrl || anime?.work.coverUrl || null} source={anime?.season.source}/>
              <span className="cl-copy">
                <strong>{entry.title}</strong>
                <small>{target ? detail(entry) : '动画 · ' + group.length + ' 季待选择'}</small>
                {target && <span className="cl-position">{entry.label}{entry.intent !== 'none' && <span>{entry.status}</span>}
                  {entry.release !== 'unknown' && <span>{releases[entry.release]}</span>}</span>}
              </span>
            </button>
            {batch ? row && <button disabled={busy} className="cl-quick" aria-pressed={selected} onClick={toggle}>
              {selected ? <><Check size={15}/>已选</> : '选择'}
            </button> : <div className="cl-card-actions">
              {group.length > 1 && <select data-return={'choose:' + id} aria-label={entry.title + ' · 选季'} value={target?.key ?? ''}
                title={target ? [target.edition, target.status, target.label].join(' · ') : '请选择季度'}
                onChange={e => setSeasons({ ...seasons, [id]: e.target.value as LocalKey })}>
                {!target && <option value="" disabled>选季</option>}
                {group.map(s => <option key={s.key} value={s.key}>{s.edition}{s.key !== target?.key && ` · ${s.status} · ${s.label}`}</option>)}
              </select>}
              {target && <button className="cl-quick" data-return={'act:' + id} disabled={busy}
                aria-label={quickLabel(entry) + ' · ' + entry.title + ' · ' + detail(entry)} onClick={() => act(entry, 'act:' + id)}>
                {quickLabel(entry)}
              </button>}
            </div>}
          </article>
        })}
      </div>
      {groups.length > count && <button className="cl-more" onClick={e => {
        nextPageFocus.current = e.detail === 0
        setCount(count + pageSize)
      }}>加载更多 · 还剩 {groups.length - count} 项</button>}
    </div>
    {notice && <div className="cl-notice" role={notice.error ? 'alert' : 'status'}>
      <span>{notice.message}</span>
      {notice.undo && <button disabled={busy} onClick={() => void apply(async () => {
        await notice.undo!()
        return { message: '已撤销' }
      })}><Undo2 size={16}/>撤销</button>}
      <button aria-label="关闭提示" onClick={() => notify(null)}><X size={15}/></button>
    </div>}
  </section>
}
