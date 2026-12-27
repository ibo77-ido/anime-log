import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, BookOpen, CalendarDays, CheckCheck, ChevronRight, CircleAlert, Crosshair, ExternalLink, GitBranch, History, Link2, List, Map as RouteMap, Network as Graph, Plus, Search, Send, ShieldCheck, X } from 'lucide-react'
import { findPaths, lensNetwork } from '@/lib/network'
import { bands, edgeStyle, hiddenWorks, local, opposite, readingEnds, reviseEdge, type Band } from '@/lib/graphLayout'
import type { Edge, GraphProps, Lens, Network, NodeKey, WorkNode } from '@/lib/r7'
import { Art, GraphContext, Hero, Nearby, progress, useGraph, type VisibleWork } from './WorkNetworkView'
import { CheckSeries, Chronology, Compare, EdgePanel, EditEdge, Ledger, remove, type Pair } from './WorkNetworkTools'
import { WorkNetworkCanvas } from './WorkNetworkCanvas'
import './workNetwork.css'

const lenses = [
  ['all', '关系全景', Graph], ['order', '正传顺序', RouteMap], ['adaptations', '改编脉络', GitBranch],
  ['timeline', '发行年表', CalendarDays], ['trail', '我的足迹', History],
] as const
const pages = { detail: '当前作品', compare: '这两部有什么关系？', check: '核对与管理', edge: '关系依据', edit: '添加关联', lookup: '核对公开来源' }
interface View { id: NodeKey; lens: Lens; page: keyof typeof pages; list?: boolean; edge?: string; pair?: Pair; index?: number }
const empty: Edge[] = []
const initial = (id: NodeKey): View => ({ id, lens: 'all', page: 'detail' })

// 外部候选只按本次来源修订在本机折叠，不入个人关系、备份、同步；不存标题与证据。
const cacheKey = 'anime-log:network:muted-v1'
const cacheId = (e: Edge) => [e.from, e.kind, e.to, e.updatedAt].join('|')
function readMuted(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(cacheKey) ?? '[]')
    if (Array.isArray(ids)) return ids.filter(id => typeof id === 'string').slice(-250)
  } catch { /* 本地缓存不可用时退回当前弹窗。 */ }
  return []
}
function useSmallScreen() {
  const [small, set] = useState(() => window.matchMedia('(max-width: 760px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)')
    const sync = () => set(mq.matches)
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  return small
}

function PublicLookup({ n, lookup }: { n: VisibleWork; lookup: GraphProps['onLookup'] }) {
  const [result, set] = useState('')
  const [busy, wait] = useState(false)
  const req = useRef<AbortController | null>(null)
  useEffect(() => () => req.current?.abort(), [])
  async function start() {
    if (req.current || !n.bgmId) return
    const ctrl = new AbortController()
    req.current = ctrl
    set(''); wait(true)
    try {
      const response = await lookup(n.bgmId, ctrl.signal)
      if (!ctrl.signal.aborted) set(response || '本次没有返回可核对的关系。')
    } catch (e) {
      if (!ctrl.signal.aborted) set(e instanceof Error ? e.message : '查询失败。已有本地关系不受影响，可以稍后重试。')
    } finally {
      if (!ctrl.signal.aborted) { req.current = null; wait(false) }
    }
  }
  return <div className="wn-stack">
    <Hero n={n}/>
    {!n.bgmId ? <p>这部作品还没有可核对的 Bangumi ID。请先核对来源或手动关联本地作品。</p> : <>
      <p>只向 Bangumi 查询公开条目 <b>#{n.bgmId}</b> 的关系。不递归查询，不上传个人笔记、进度和作品库。</p>
      <button className="wn-gold" disabled={busy} onClick={start}><Search size={15}/>{busy ? '正在核对…' : `确认查询 #${n.bgmId}`}</button>
      {busy && <button onClick={() => { req.current?.abort(); req.current = null; wait(false); set('已取消查询。') }}>取消查询</button>}
      <p role="status">{result}</p>
    </>}
  </div>
}

function Guidance({ lens, edges, current, issue }: { lens: Lens; edges: Edge[]; current: VisibleWork; issue: boolean }) {
  const { works } = useGraph()
  if (lens === 'adaptations') return <div className="wn-guide"><h3>原作与改编</h3><p>从依据指向改编版本。共用原著不等于互相翻拍，进度也不会跨版本换算。</p></div>
  if (lens !== 'order') return null
  const next = [...new Set(edges.filter(e => e.kind === 'sequel' && e.from === current.id).map(e => e.to))]
  const label = issue ? '正传关系存在冲突，暂不建议顺序。' : next.length > 1 ? '有多条后续路线，请分别核对。'
    : !current.done && current.started ? `先继续《${current.title}》。` : next.length ? `已确认的后续：《${works.get(next[0])!.title}》。` : '当前范围暂无已确认的后续。'
  return <div className="wn-guide"><h3>{label}</h3><p>{progress(current)} · 仅列已核实的正传，番外、重制与总集不插队。</p></div>
}

export default function WorkNetwork(props: GraphProps) {
  return createPortal(<Workspace {...props} key={props.root}/>, document.body)
}

function Workspace({ root, nodes, edges, notice, onOpen, onClose, onSave, onDiscover, onLookup }: GraphProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const panel = useRef<HTMLElement>(null)
  const [view, setView] = useState(() => initial(root))
  const [history, stack] = useState<View[]>([])
  const [protect, shield] = useState(true)
  const [seen, setSeen] = useState(new Set<NodeKey>())
  const [saving, busy] = useState(false)
  const [error, fail] = useState('')
  const [receipt, saved] = useState<{ change: Edge; previous?: Edge }>()
  const [muted, mute] = useState(readMuted)
  function toggleCache(edge: Edge) {
    const key = cacheId(edge)
    const next = muted.includes(key) ? muted.filter(id => id !== key) : [...muted, key].slice(-250)
    try { localStorage.setItem(cacheKey, JSON.stringify(next)) } catch { fail('本机缓存不可用，本次操作仅在当前关系网中有效。') }
    mute(next)
    back()
  }
  const small = useSmallScreen()
  const full = useMemo<Network>(() => {
    const ids = new Set(nodes.map(n => n.id))
    const keys = new Set(muted)
    const visible = edges.filter(e => !e.deletedAt && e.from !== e.to && ids.has(e.from) && ids.has(e.to))
    return { nodes, edges: visible.map(e => e.source === 'bgm' && e.status !== 'confirmed' && keys.has(cacheId(e))
      ? { ...e, status: 'ignored' as const } : e) }
  }, [nodes, edges, muted])
  const confirmed = useMemo(() => ({ nodes, edges: full.edges.filter(e => e.status === 'confirmed') }), [full, nodes])
  const works = useMemo(() => {
    const hidden = protect ? hiddenWorks(full, root) : new Set()
    let count = 0
    return new Map<NodeKey, VisibleWork>(nodes.map(n => [n.id, !hidden.has(n.id) || seen.has(n.id) ? n : {
      ...n, title: `后续作品 ${++count}`, media: '', edition: '', cover: undefined, year: '', bgmId: undefined,
      position: '', touchedAt: undefined, locked: true,
    }]))
  }, [full, nodes, root, protect, seen])
  const current = works.get(view.id) ?? works.get(root)
  const focus = current?.id ?? root
  const selected = full.edges.find(e => e.id === view.edge)
  const page = view.page
  const pair = page === 'compare' && view.pair && view.pair.every(id => works.has(id)) ? view.pair : undefined
  const lens = view.lens
  const universe = useMemo(() => lensNetwork(confirmed, focus, 'all'), [confirmed, focus])
  const network = useMemo(() => lens === 'all' ? universe : lensNetwork(confirmed, focus, lens), [lens, focus, universe, confirmed])
  const order = useMemo(() => lens === 'order' ? network : lensNetwork(confirmed, focus, 'order'), [lens, network, confirmed, focus])
  const scope = useMemo(() => new Set(universe.nodes.map(n => n.id)), [universe])
  const pending = full.edges.filter(e => e.status !== 'confirmed' && (scope.has(e.from) || scope.has(e.to) || e.from === focus || e.to === focus))
  const direct = network.edges.filter(e => e.from === focus || e.to === focus)
  const paths = useMemo(() => pair && pair[0] !== pair[1] ? findPaths(confirmed, ...pair).slice(0, 3) : [], [confirmed, pair])
  const index = paths[view.index ?? 0] ? view.index ?? 0 : 0
  const trace = paths[index] ?? empty
  const pairNet = useMemo(() => pair ? lensNetwork(confirmed, pair[0], 'all') : network, [confirmed, network, pair])
  useLayoutEffect(() => {
    const el = dialog.current!
    const before = document.activeElement as HTMLElement | null
    el.showModal()
    return () => { el.close(); if (before?.isConnected) before.focus({ preventScroll: true }) }
  }, [])
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || !dialog.current) return
    el.scrollTop = 0
    if (view.page !== 'detail') {
      el.focus({ preventScroll: true })
      if (window.innerWidth < 1030) el.scrollIntoView({ block: 'start' })
    } else {
      dialog.current.scrollTop = 0
      if (!dialog.current.contains(document.activeElement)) dialog.current.querySelector<HTMLButtonElement>('.wn-close')?.focus({ preventScroll: true })
    }
  }, [view.page, view.id, view.edge, view.lens, view.list])
  function go(next: View) {
    if (saving) return
    fail('')
    stack(h => [...h.slice(-31), view]); setView(next)
  }
  function back() {
    if (saving) return
    fail('')
    if (!history.length) return onClose()
    setView(history.at(-1)!); stack(history.slice(0, -1))
  }
  function reset() { setView(initial(root)); stack([]); fail('') }
  function reveal(id: NodeKey) { setSeen(old => new Set(old).add(id)) }
  function choose(id: NodeKey) {
    if (works.get(id)?.locked) return reveal(id)
    if (page === 'detail' && id === focus && !view.list) return
    go({ id, page: 'detail', lens })
  }
  function open(page: keyof typeof pages, edge?: Edge) { go({ id: focus, page, lens, edge: edge?.id }) }
  function compare() {
    const other = direct.find(e => !works.get(opposite(e, focus))?.locked) ?? direct[0]
    const b = other ? opposite(other, focus) : nodes.find(n => n.id !== focus)?.id ?? focus
    go({ id: focus, page: 'compare', lens: 'all', pair: [focus, b] })
  }
  function update(pair: Pair) { setView({ ...view, pair, index: 0 }) }
  async function save(change: Edge, previous?: Edge, undo = false) {
    if (saving || !local(works.get(change.from)) || !local(works.get(change.to))) return
    const latest = full.edges.find(e => e.id === change.id && e.source === 'user')
    if (undo && ((latest && latest.updatedAt !== receipt?.change.updatedAt) || (!latest && !receipt?.change.deletedAt))) {
      fail('关联发生了变化，请重新核对。'); saved(undefined); return
    }
    busy(true); fail('')
    try {
      change = reviseEdge(change, undo ? receipt?.change : previous)
      await onSave(change)
      saved(undo ? undefined : { change, previous })
      if (!undo) {
        setView({ id: focus, page: 'detail', lens: 'all' })
        stack(prev => prev.filter(v => v.page === 'detail'))
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : '未能保存关联，请核对两端后重试。')
    } finally { busy(false) }
  }
  const issue = pending.some(e => e.status === 'conflict' && e.kind === 'sequel') || !!order.notice
  const categories = [...new Set(universe.nodes.map(n => works.get(n.id)!).filter(n => !n.locked).map(n => n.media).filter(Boolean))]
  const lensList = lens === 'timeline' || lens === 'trail'
  const compact = small && page !== 'detail'
  const edit = page === 'edit'
  const pageName = edit && selected ? selected.source === 'user' ? '编辑关联' : '核对个人关联' : pages[page]
  const checked = pending.filter(e => e.status !== 'ignored').length
  const legend = (Object.keys(bands) as Band[]).filter(band => pairNet.edges.some(e => edgeStyle[e.kind].band === band))
  function detail(n: WorkNode) {
    if (local(n)) onOpen(n.id)
    else onDiscover(n.title, n.category === 'book' ? 'all' : n.category)
  }
  const inspect = (e: Edge) => open('edge', e)
  const hint = notice || network.notice
  return <dialog ref={dialog} className="wn" aria-label="作品关系网" onCancel={event => {
      event.stopPropagation()
      // 连续触发系统“返回”时，浏览器可能派发不可取消的 cancel。
      if (event.cancelable) { event.preventDefault(); back() }
    }}
    onClose={event => {
      event.stopPropagation()
      if (!event.currentTarget.open && dialog.current === event.currentTarget) onClose()
    }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return
      event.preventDefault()
      if (!event.repeat) back()
    }} onClick={event => event.stopPropagation()}>
    {!current ? <div className="wn-body"><h2>作品已移除或暂时不可用</h2><button className="wn-soft" onClick={onClose}>返回作品</button></div> :
      <GraphContext.Provider value={{ works, current: focus, inspect, choose, reveal }}>
        <header className="wn-head">
          <Art n={works.get(root) ?? current} banner />
          <div className="wn-wrap">
            <div className="wn-brand"><Send size={23} fill="currentColor"/><b>番账</b><span>/</span>作品关系网
              <button className="wn-switch" role="switch" aria-checked={protect} disabled={saving} onClick={() => {
                if (!protect) { setSeen(new Set()); reset() }
                shield(!protect)
              }}>防剧透<i/></button>
              <button className="wn-close" disabled={saving} aria-label="关闭作品关系网" onClick={onClose}><X size={19}/></button>
            </div>
            <div className="wn-title"><h1>{(works.get(root) ?? current).title}</h1><span>作品<br/>关系</span></div>
            <div className="wn-meta"><span>{categories.slice(0, 5).join(' · ') || current.media}</span><span>{universe.nodes.length} 个节点　{universe.edges.length} 条关系</span></div>
          </div>
        </header>
        <div className="wn-wrap wn-body">
          <nav aria-label="关系视角" className="wn-nav">
            <div>{lenses.map(([key, title, Icon]) => <button key={key} aria-pressed={lens === key} disabled={saving}
              onClick={() => go({ id: focus, lens: key, page: 'detail' })}><Icon size={17}/>{title}</button>)}</div>
            <button className="wn-gold" disabled={saving} aria-pressed={page === 'compare'} onClick={page === 'compare' ? back : compare}><Link2 size={16}/>{page === 'compare' ? '结束比较' : '查两部的关系'}</button>
          </nav>
          {hint && <p className="wn-notice"><CircleAlert size={15}/>{hint}</p>}
          <div className="wn-main">
            <section className="wn-board" aria-label="关系探索">
              <div className="wn-tools">
                <div className="wn-key">{legend.map(band => <span key={band} data-band={band}><i/>{bands[band]}</span>)}</div>
                <button aria-label="返回上一步" title="返回上一步" disabled={saving || !history.length} onClick={back}><ArrowLeft size={16}/></button>
                <button onClick={reset} disabled={saving} title="回到当前作品"><Crosshair size={16}/>复位</button>
                <button disabled={saving} onClick={() => go({ id: focus, page: 'detail', lens, list: !view.list })} aria-pressed={!!view.list}><List size={16}/>{view.list ? '返回视图' : '清单'}</button>
              </div>
              {!compact && <>
                {view.list ? <Ledger edges={network.edges} title="关系清单"/> : lensList ? <Chronology net={network} trail={lens === 'trail'}/> : <>
                  <Guidance lens={lens} edges={direct} current={current} issue={issue}/>
                  {small ? <div className="wn-mobile" key={focus}>
                    <Hero n={current}/>
                    <Nearby edges={direct.filter(e => e.kind !== 'personal' && readingEnds(e)[1] === focus)} heading="来源与前作 · 指向当前作品"/>
                    <Nearby edges={direct.filter(e => e.kind !== 'personal' && readingEnds(e)[0] === focus)} heading="从这里出发 · 指向其他作品"/>
                    <Nearby edges={direct.filter(e => e.kind === 'personal')} heading="我的关联 · 双向"/>
                  </div> : <WorkNetworkCanvas key={`${focus}/${lens}/${pair?.[0] ?? ''}`} net={pairNet} trace={trace} pair={pair} selected={selected}
                    onNode={id => pair ? update([pair[0], id]) : choose(id)}/>}
                  {!pair && !direct.length && <div className="wn-empty">{lens === 'all' ? '还没有已确认的关系。可添加本地关联，或核对公开来源。' : '这个视角下还没有已确认的关系。'}</div>}
                </>}
                <div className="wn-foot">
                  <button disabled={saving} onClick={() => open('check')}><CheckCheck size={16}/>收录核对{checked > 0 && <b>{checked} 待核对</b>}</button>
                  <button disabled={saving} onClick={() => open('lookup')}><ShieldCheck size={16}/>核对来源</button>
                  {local(current) && <button disabled={saving} onClick={() => open('edit')}><Plus size={16}/>添加关联</button>}
                </div>
              </>}
            </section>
            <aside className="wn-panel" ref={panel} aria-label={pageName} tabIndex={-1}>
              {page !== 'detail' && <div className="wn-panel-head"><h3>{pageName}</h3><button disabled={saving} aria-label="返回作品信息" onClick={back}><X size={17}/></button></div>}
              {page === 'detail' ? <div key={focus} className="wn-info">
                {!small || view.list || lensList ? <Hero n={current}/> : null}
                <div className="wn-info-body">
                  <button className="wn-open" onClick={() => detail(current)}>
                    {local(current) ? <><BookOpen size={16}/>查看作品详情</> : <><ExternalLink size={16}/>去发现核对入库</>}<ChevronRight size={16}/>
                  </button>
                  {(!small || view.list || lensList) && <Nearby edges={direct} heading="直接关系" compact={!small}/>}
                  <button className="wn-soft" onClick={compare}><Link2 size={16}/>与另一部作品比较</button>
                </div>
              </div> : <fieldset className="wn-panel-body" disabled={saving}>
                {page === 'compare' && pair ? <Compare pair={pair} paths={paths} net={confirmed} index={index} update={update} select={i => setView({ ...view, index: i })}/>
                  : page === 'check' ? <CheckSeries scope={order} pending={pending}/>
                    : page === 'lookup' ? <PublicLookup n={current} lookup={onLookup}/>
                      : view.edge && !selected ? <p>这条关系已经更新，请返回重新核对。</p>
                        : edit ? <EditEdge edge={selected} edges={full.edges} save={save} discover={onDiscover}/>
                          : selected ? <EdgePanel toggleCache={() => toggleCache(selected)} key={selected.id} edge={selected} save={save} edit={() => open('edit', selected)}/>
                            : <p>作品信息已经变化，请返回重新选择。</p>}
              </fieldset>}
            </aside>
          </div>
          <div className="wn-note"><span>点作品聚焦 · 点关系看依据 · 关联不等于观看顺序</span><span>作品与版本各自保留进度</span></div>
        </div>
        {(receipt || error || saving) && <div className="wn-toast" role="status">
          {saving ? '正在保存…' : error || (receipt?.change.deletedAt ? '已解除个人决定' : receipt?.change.status === 'ignored' ? '已忽略候选' : '已保存个人关联')}
          {!saving && !error && receipt && <button onClick={() => save(receipt.previous ? { ...receipt.previous, updatedAt: Date.now() } : remove(receipt.change), undefined, true)}>撤销</button>}
          {!saving && <button aria-label="关闭提示" onClick={() => { fail(''); saved(undefined) }}><X size={15}/></button>}
        </div>}
      </GraphContext.Provider>}
  </dialog>
}
