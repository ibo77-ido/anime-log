import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, BookmarkPlus, ChevronLeft, ChevronRight, History, Search, X } from 'lucide-react'
import { bangumiIndex, kindLabel, localVersions, queryIssue, reviewDraft, type Kind, type Review, type Version } from '@/lib/discovery'
import { bangumiCandidate } from '@/lib/watchPlanner'
import { previewBangumi } from '@/lib/discoverySearch'
import { useSearchComposition } from '@/lib/useSearchComposition'
import { useDiscoverySearch, sessionKey } from '@/lib/discoverySession'
import { combinedResults } from '@/lib/mediaSearch'
import { mediaQuery, publicQueryIssue } from '@/lib/mediaQuery'
import { categories, type DiscoveryProps } from '@/lib/r7'
import { mediaRef, type MediaKind } from '../../shared/media-discovery.mjs'
import { AnimeCandidate, MediaCandidate, Versions } from './DiscoveryCards'
import { DiscoverySources, DiscoveryProgress } from './DiscoverySources'
import DiscoveryReview from './DiscoveryReview'
import CandidateExclusions from './CandidateExclusions'
import { useCatalogTrial } from './CatalogConfirm'
import { Coastline } from './LibraryOverview'
import './discovery.css'

const pageSize = 12
export default function Discovery(props: DiscoveryProps) {
  return <DiscoveryView key={sessionKey(props)} {...props}/>
}

function DiscoveryView(props: DiscoveryProps) {
  const { category, mediaLab, rows, shelf, onOpen, onBangumi, onAnime, onSearch, onCategory } = props
  const state = useDiscoverySearch(props)
  const trial = useCatalogTrial()
  const { term, active, kinds, submitted, busy, tasks, catalog, filter } = state
  const { eligible, inside, start, cancel, refresh } = state.localSearch
  const [review, setReview] = useState<{ initial: Review; versions: Version[] }>()
  const [saved, setSaved] = useState<{ id: Version['id']; title: string; manualKind?: Kind }>()
  const lastManual = useRef<Kind | undefined>(undefined)
  const receipt = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = receipt.current
    if (!node || !saved) return
    // 短屏时搜索框会把回执挤到底栏后面；深页已吸顶时不要滚回第一张候选。
    const bottom = document.querySelector('.r7-destinations')?.getBoundingClientRect()
    const edge = bottom && bottom.top > window.innerHeight / 2 ? bottom.top : window.innerHeight
    const overflow = node.getBoundingClientRect().bottom + 8 - edge
    if (overflow > 0) window.scrollBy({ top: overflow, behavior: 'instant' })
    node.querySelector('button')?.focus({ preventScroll: true })
  }, [saved])
  const [expanded, setExpanded] = useState(false)
  const results = useRef<HTMLHeadingElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const ime = useSearchComposition()
  const scope = mediaLab ? categories[category] : '动画'
  const criteria = mediaQuery('novel', term)
  const issue = term && publicQueryIssue(active[0] ?? 'anime', term)
  const publicTip = criteria.author && mediaLab ? '作者仅在本机核对，只查小说和漫画。' : ''
  const anime = active.includes('anime')
  const records = mediaLab ? shelf : []
  const local = useMemo(() => localVersions(active, term, rows, mediaLab ? shelf : []), [active, term, rows, mediaLab, shelf])
  const index = useMemo(() => anime ? bangumiIndex(rows) : new Map<number, Version[]>(), [rows, anime])
  const groups = active.map(kind => {
    const group = tasks.filter(t => t.kind === kind)
    if (kind === 'anime') return (group[0]?.cards ?? []).map(card =>
      <AnimeCandidate key={'anime:' + card.id} card={card} versions={index.get(card.id) ?? []} onOpen={onOpen}
        collect={() => {
          if (!Number.isSafeInteger(card.id) || card.id <= 0 || index.has(card.id)) return
          props.onCollect(bangumiCandidate(card), id => setSaved({ id: `season:${id}`, title: card.title }))
        }}
        preview={() => { state.markPreview(card.id); previewBangumi(card); onBangumi() }}/>)
    const hits = combinedResults(kind, term, group.flatMap(t => t.update ? [t.update] : []), catalog?.items.filter(h => h.kind === kind))
    return hits.map(hit => <MediaCandidate key={kind + ':' + mediaRef(hit)} hit={hit} shelf={records} onOpen={onOpen}
      confirmation={trial.trial && kind === 'novel' ? { term, localOnly: !submitted && active.length === 1, refresh,
        onSaved: version => setSaved(version) } : undefined}
      review={versions => setReview({ initial: reviewDraft(kind, term, hit), versions })}/>)
  })
  // 按类交错排布，首屏不会被单一类型的长列表占满；网络到达顺序不影响终排。
  const cards = Array.from({ length: Math.max(0, ...groups.map(g => g.length)) }, (_, i) => groups.flatMap(g => g[i] ? [g[i]] : [])).flat()
  const pages = Math.max(1, Math.ceil(cards.length / pageSize))
  const page = Math.min(state.page, pages)
  const changePage = (next: number) => {
    state.setPage(next)
    results.current?.focus({ preventScroll: true })
    results.current?.scrollIntoView({ block: 'start' })
  }
  function edit(value: string) {
    state.edit(value)
    setExpanded(false)
    setSaved(undefined)
  }
  function shortcut(kind: MediaKind) { onSearch(kind, queryIssue(term) ? '' : term) }
  const shown = tasks.filter(t => active.includes(t.kind))
  const unfinished = shown.some(t => t.interrupted || t.update?.partial)
  const manualKinds = active.length ? active : filter ? [filter] : kinds
  function addManual(again?: Kind) {
    const previous = again ?? lastManual.current
    const kind = previous && manualKinds.includes(previous) ? previous : manualKinds[0]
    setReview({ initial: reviewDraft(kind, again || queryIssue(term) ? '' : term), versions: [] })
  }
  const placeholder = !mediaLab || category === 'anime' ? '动画标题'
    : category === 'screen' ? '影视作品名' : category === 'novel' || category === 'manga' ? '书名，可加作者' : '书名或片名'
  return <section className="dc" aria-label="发现作品" data-browse={!submitted && !saved}>
    <div className="dc-search">
      <header>
        <div className="dc-illustration lo-landscape" aria-hidden="true"><Coastline/></div>
        <div className="dc-title"><h2>{mediaLab ? '查找作品' : '动画 · 按标题查找'}</h2>
          {mediaLab && <span>{scope} · {kinds.length === 1 ? '按标题查找' : kinds.length + ' 类作品'}</span>}
        </div>
        <button type="button" onClick={() => addManual()}>
          <BookmarkPlus size={16}/>手动收录</button>
      </header>
      <form role="search" aria-label="发现搜索" onSubmit={e => { e.preventDefault(); if (!ime.active()) state.submit() }}>
        <div className="dc-input"><Search size={18} aria-hidden="true"/>
          <input type="search" ref={input} aria-label="查找作品" placeholder={placeholder} title={kinds.some(k => k === 'novel' || k === 'manga') ? '可加年份或作者' : '可加年份'}
            {...ime.events} onKeyDown={ime.guard}
            value={state.text} enterKeyHint="search" autoComplete="off" maxLength={100} onChange={e => edit(e.target.value)}/>
          {state.text && <button type="button" aria-label="清空查找" onClick={() => { edit(''); input.current?.focus() }}><X size={16}/></button>}
        </div>
        {busy ? <button key="stop" type="button" className="dc-primary" onClick={state.stop}>停止</button>
          : <button key="submit" type="submit" className="dc-primary">公开搜索</button>}
      </form>
      {(state.error || issue) && <p role="alert">{state.error || issue}</p>}
      {!queryIssue(term) && (criteria.ambiguous || criteria.author || criteria.year) && <div className="dc-criteria">
        {!criteria.ambiguous && <span>{[criteria.title && '题名「' + criteria.title + '」', criteria.author && '作者 ' + criteria.author, criteria.year].filter(Boolean).join(' · ')}</span>}
        <button type="button" onClick={() => edit('《' + term + '》')}>整句作为题名</button>
      </div>}
      <div className="dc-meta">
        {kinds.length > 1 && <select className="dc-filter" aria-label="细分类型" value={filter}
          onChange={e => { setSaved(undefined); state.narrow(kinds.find(k => k === e.target.value) ?? '') }}>
          <option value="">{scope === '全部' ? '全部类型' : '全部影视'}</option>
          {kinds.map(k => <option key={k} value={k}>{kindLabel[k]}</option>)}
        </select>}
        <DiscoverySources active={active} plan={state.plan} toggle={state.toggle} {...trial}/>
        <small>输入只查本机。公开搜索只向所选来源发送题名和公开别名。{publicTip}</small>
      </div>
      {!term && !!state.history.length && <div className="dc-history"><History size={15} aria-hidden="true"/>最近查询
        {state.history.map(value => <button type="button" key={value} onClick={() => edit(value)}>{value}</button>)}
        <button type="button" onClick={state.clearHistory}>清除</button>
      </div>}
      <div className="dc-shortcuts">
        {anime && <><button type="button" onClick={() => onAnime(issue ? '' : term)}>动画快速搜索<ArrowUpRight size={15}/></button>
          <button type="button" onClick={() => { previewBangumi(); onBangumi() }}>Bangumi 专区<ArrowUpRight size={15}/></button></>}
        {active.length === 1 && active[0] !== 'anime' ? <button type="button" onClick={() => shortcut(active[0] as MediaKind)}>
          {kindLabel[active[0]]}分类查找<ArrowUpRight size={15}/></button> : active.length > 1 && <details>
          <summary>分类查找</summary><div>{active.map(k => k !== 'anime' && <button type="button" key={k} onClick={() => shortcut(k)}>{kindLabel[k]}</button>)}</div>
        </details>}
        {mediaLab && category !== 'all' && <button type="button" onClick={() => onCategory('all')}>切到全部分类</button>}
      </div>
    </div>
    {saved && <div className="dc-saved" role="status" ref={receipt}>
      <strong title={saved.title}>已收藏 · {saved.title}</strong>
      <button type="button" onClick={() => onOpen(saved.id)}>打开记录</button>
      <button type="button" onClick={() => props.onPlan(saved.id)}>加计划</button>
      {saved.manualKind && <button type="button" onClick={() => addManual(saved.manualKind)}>再录一部</button>}
      <button type="button" aria-label="关闭收藏提示" onClick={() => setSaved(undefined)}><X size={16}/></button>
    </div>}
    {!!local.length && <section className="dc-local"><header><h3>本机收藏 · {local.length}</h3>
      {local.length > 4 && <button type="button" onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '查看全部收藏命中'}</button>}
    </header><Versions versions={expanded ? local : local.slice(0, 4)} onOpen={onOpen}/></section>}
    {catalog && !criteria.title && criteria.author && !catalog.authors && <p role="status">当前目录没有作者索引。可补题名查找，或重新导入目录。</p>}
    {(catalog?.failed || inside?.status === 'error') && <div className="dc-local-empty">
      <span role="status">{inside?.message || '离线目录暂不可用，可继续查收藏或手动收录。'}</span>
      <button type="button" onClick={refresh}>刷新本机目录</button>
    </div>}
    {inside?.status === 'running' ? <div className="dc-local-empty" aria-busy="true">
      <span role="status">正在查找{kindLabel[active[0]]}标题 · {inside.checked} / {inside.total || '…'}</span>
      <button type="button" onClick={cancel}>取消查找</button>
    </div> : inside?.status === 'done' ? <div className="dc-local-empty" role="status">
      已查本机标题 · {inside.checked} 条，{catalog?.items.length ? '显示前 ' + catalog.items.length + ' 条匹配' : '未找到匹配'}
    </div> : eligible && !cards.length && inside?.status !== 'error' && <div className="dc-local-empty">
      <span role="status">{inside?.status === 'cancelled' ? '已取消查找。' : '可在本机逐批查找题名中段和别名。'}</span>
      <button type="button" onClick={() => void start()}>在标题中查找</button>
    </div>}
    {submitted && <DiscoveryProgress hasResults={cards.length > 0} active={active} tasks={tasks} term={term} retry={state.retry}/>}
    {term && !submitted && !queryIssue(term) && !local.length && !cards.length && inside?.status !== 'running' && <div className="dc-empty dc-local-empty">
      <span role="status">{scope}范围没有匹配收藏。{active.some(k => k !== 'anime') && !catalog ? '正在查本机目录…' :
        catalog && !catalog.failed && !inside && (catalog.available ? active.length > 1 ? '可选定单个类型查找标题中段。' : '本机目录也未命中。' : '尚未导入离线目录。')}尚未查询公开来源。</span>
      {mediaLab && (category !== 'all' || filter) && <button type="button" onClick={state.widen}>用原词查全部收藏</button>}
    </div>}
    <CandidateExclusions key={term} local={catalog?.rejected} updates={shown.flatMap(t => t.update ? [t.update] : [])}/>
    {(submitted || cards.length > 0) && <section aria-busy={busy}>
      <h3 className="dc-heading" tabIndex={-1} ref={results}>{submitted ? '候选作品' : '本机离线目录'} · {cards.length}</h3>
      {cards.length ? <div className="dc-cards">{cards.slice((page - 1) * pageSize, page * pageSize)}</div>
        : busy ? <div className="dc-cards" aria-hidden="true"><i/><i/><i/></div>
        : <p className="dc-empty">{!shown.length ? '当前类型尚未检索，请点击公开搜索。' : unfinished ? '部分来源未完成，可展开来源状态补查。' : '所选来源没有匹配作品，可调整标题或手动收录。'}</p>}
      {pages > 1 && <div className="dc-pages"><button type="button" disabled={page === 1} onClick={() => changePage(page - 1)}><ChevronLeft size={16}/>上一页</button>
        <span>第 {page} / {pages} 页</span><button type="button" disabled={page === pages} onClick={() => changePage(page + 1)}>下一页<ChevronRight size={16}/></button>
      </div>}
    </section>}
    {review && <DiscoveryReview {...review} kinds={manualKinds} rows={rows} shelf={records} onClose={() => setReview(undefined)}
      onOpen={id => { setReview(undefined); onOpen(id) }} onSave={(v, kind, manual) => {
        const manualKind = manual ? kind : undefined
        if (manualKind) lastManual.current = manualKind
        setReview(undefined); setSaved({ ...v, manualKind })
      }}/>}
  </section>
}
