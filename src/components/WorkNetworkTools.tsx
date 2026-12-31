import { useMemo, useState } from 'react'
import { ArrowLeftRight, Check, ChevronRight, CircleAlert, Search } from 'lucide-react'
import { uid } from '@/db'
import { edgeLabel } from '@/lib/network'
import { edgeStyle, local, readingEnds } from '@/lib/graphLayout'
import type { Edge, EdgeKind, GraphProps, Network, NodeKey } from '@/lib/r7'
import { Direction, Evidence, identity, Jump, meta, sources, states, stamp, progress as progressText, useGraph, type VisibleWork } from './WorkNetworkView'

export type Pair = [NodeKey, NodeKey]
export type Save = (change: Edge, previous?: Edge) => void

export function remove(edge: Edge): Edge {
  const now = Date.now()
  return { ...edge, updatedAt: now, deletedAt: now }
}

function Picker({ value, label, options, onChange }: {
  value: NodeKey | ''; label: string; options: VisibleWork[]; onChange: (id: NodeKey) => void
}) {
  const [query, search] = useState('')
  const { works, reveal } = useGraph()
  const item = value && works.get(value)
  const results = useMemo(() => {
    const q = query.trim().toLocaleLowerCase()
    const names = new Map<string, number>()
    for (const n of options) names.set(identity(n), (names.get(identity(n)) ?? 0) + 1)
    return options.map(n => ({ n, title: identity(n) + (!n.locked && names.get(identity(n))! > 1 ? ` ｜ ${n.id}` : '') }))
      .filter(({ n, title }) => n.id === value || !q || title.toLocaleLowerCase().includes(q))
  }, [options, query, value])
  return <div className="wn-picker">
    <label>{label}
      {options.length > 12 && <input type="search" placeholder="筛选作品或版本" value={query} onChange={e => search(e.currentTarget.value)} />}
    </label>
    <select aria-label={label} value={value} onChange={event => { onChange(event.target.value as NodeKey); search('') }}>
      <option disabled value="">选择作品</option>
      {results.map(({ n, title }) => <option key={n.id} value={n.id}>{title}</option>)}
    </select>
    {item && !item.locked && <small className="wn-picked-meta">{meta(item)}</small>}
    {query && results.every(r => r.n.id === value) && <small>无其他匹配项</small>}
    {item && item.locked && <button className="wn-soft" onClick={() => reveal(item.id)}>揭示{item.title}</button>}
  </div>
}

const sentences: Record<EdgeKind, string> = {
  sequel: '的后续是', prequel: '是以下作品的前传：', adaptation: '改编自', edition: '是以下作品的一个版本：',
  part: '收录于', side: '是以下作品的番外：', recap: '是以下作品的总集：', remake: '重制自', personal: '与以下作品互相关联：',
}
function same(e: Edge, a: NodeKey, b: NodeKey, kind: EdgeKind) {
  return e.kind === kind && ((e.from === a && e.to === b) || (kind === 'personal' && e.to === a && e.from === b))
}

export function EditEdge({ edge, edges, save, discover }: {
  edge?: Edge; edges: Edge[]; save: Save; discover: GraphProps['onDiscover']
}) {
  const { works, current } = useGraph()
  const [a, setA] = useState<NodeKey>(edge?.from ?? current)
  const [b, setB] = useState<NodeKey | ''>(edge?.to ?? '')
  const [kind, change] = useState<EdgeKind>(edge?.kind ?? 'personal')
  const [basis] = useState(edge)
  const original = basis?.source === 'user' ? basis : undefined
  const stale = basis && (basis.updatedAt !== edge?.updatedAt || basis.status !== edge.status)
  const [note, setNote] = useState(original?.evidence ?? '')
  const [scope, setScope] = useState(original?.scope ?? '')
  const options = useMemo(() => [...works.values()].filter(local), [works])
  const one = works.get(a), two = b ? works.get(b) : undefined
  const error = stale ? '关联已在别处改变，请返回重新核对。'
    : !local(one) || !local(two) ? '请选择两部已入库的作品。' : a === b ? '不能关联作品自身。'
    : one.locked || two.locked ? '请先揭示两端，再核对身份与方向。'
    : edges.some(e => !e.deletedAt && e.status === 'confirmed' && e.id !== edge?.id && same(e, a, two.id, kind)) ? '这条关联已经存在，无需重复添加。'
    : kind === 'part' && (one.level === 'work' || two.level === 'season') ? '请从具体季、卷或分部指向其所属作品。'
    : kind === 'edition' && one.level === 'work' ? '版本端请选择具体季或版本。'
    : /:\/\/|www\./i.test(note + ' ' + scope) ? '请只填简短说明，不要包含网址。' : ''
  function submit() {
    if (error || !b) return
    const [from, to] = kind === 'personal' && b < a ? [b, a] : [a, b]
    save({ id: original?.id ?? uid('edge_'), from, to, kind, status: 'confirmed', source: 'user', updatedAt: Date.now(),
      evidence: note.trim() || '本人核对', ...(scope.trim() ? { scope: scope.trim() } : {}) }, original)
  }
  return <div className="wn-stack">
    <Picker label="作品 A" options={options} value={a} onChange={setA}/>
    <button className="wn-soft" disabled={!b} onClick={() => { if (b) { setA(b); setB(a) } }}><ArrowLeftRight size={15}/>交换方向</button>
    <Picker label="作品 B" options={options} value={b} onChange={setB}/>
    <label>关系类型<select value={kind} onChange={e => change(e.target.value as EdgeKind)}>
      {(Object.keys(edgeStyle) as EdgeKind[]).map(k => <option key={k} value={k}>{edgeLabel(k)}</option>)}
    </select></label>
    {one && two && <p className="wn-callout">《{identity(one)}》{sentences[kind]}《{identity(two)}》。</p>}
    <label>适用范围（选填）<input maxLength={160} value={scope} placeholder="例如：上篇、修订版" onChange={e => setScope(e.target.value)} /></label>
    <label>个人依据（选填）<input maxLength={240} value={note} placeholder="简记判断依据，不要粘贴原文" onChange={e => setNote(e.target.value)} /></label>
    <small role="status">{error || '仅保存为我的关联，不改变作品、收藏或进度。'}</small>
    <button className="wn-gold" disabled={!!error} onClick={submit}><Check size={16}/>{original ? '保存修改' : edge ? '确认为我的关联' : '确认添加'}</button>
    <button className="wn-soft" onClick={() => discover('', 'all')}><Search size={15}/>去发现核对其他作品</button>
  </div>
}
export function EdgePanel({ edge, save, edit, toggleCache }: { edge: Edge; save: Save; edit: () => void; toggleCache: () => void }) {
  const { works } = useGraph()
  const [confirm, setConfirm] = useState<Edge>()
  const [a, b] = readingEnds(edge)
  const one = works.get(a)!, two = works.get(b)!
  const mine = edge.source === 'user'
  const ignored = edge.status === 'ignored'
  const canEdit = local(one) && local(two)
  return <div className="wn-stack">
    <Jump n={one}/>
    <div className="wn-callout">{edgeLabel(edge.kind, a === edge.to)}{edge.kind !== 'personal' && ' ↓'}</div>
    <Jump n={two}/>
    <Evidence edge={edge}/>
    {edge.kind === 'adaptation' && <small>关系只说明改编依据，不等于章集映射，也不会换算进度。</small>}
    {!canEdit ? <><small>外部条目只读。请点作品，先去发现核对入库，再建立个人关联。</small>{edge.source === 'bgm' && edge.status !== 'confirmed' && <button className="wn-soft" onClick={toggleCache}>{ignored ? '恢复本机核对' : '仅在本机忽略'}</button>}</> : one.locked || two.locked ? null : <>
      {!ignored && <button className="wn-soft" onClick={edit}>{mine ? '编辑关联' : edge.status === 'candidate' ? '确认候选' : '手动纠正关系'}</button>}
      {mine ? confirm ? <>
        <small role="status">{confirm.updatedAt !== edge.updatedAt ? '关联已在别处改变，请重新核对。'
          : ignored ? '恢复后，原始来源可再次进入核对。' : '只解除本人的这条关联，不删除作品或改动进度。'}</small>
        <button className="wn-gold" disabled={confirm.updatedAt !== edge.updatedAt} onClick={() => save(remove(confirm), confirm)}>{ignored ? '确认恢复' : '确认解除'}</button>
        <button onClick={() => setConfirm(undefined)}>取消</button>
      </> : <button className="wn-soft" onClick={() => setConfirm(edge)}>{ignored ? '恢复核对' : '解除关联'}</button>
        : edge.status !== 'confirmed' && !ignored && <button className="wn-soft" onClick={() => save({
          id: uid('edge_'), kind: edge.kind, from: edge.from, to: edge.to, updatedAt: Date.now(),
          status: 'ignored', source: 'user', evidence: '本人忽略',
        })}>忽略候选</button>}
    </>}
  </div>
}

export function Compare({ pair, paths, net, index, update, select }: {
  pair: Pair; paths: Edge[][]; net: Network; index: number; update: (pair: Pair) => void; select: (n: number) => void
}) {
  const { works } = useGraph()
  const [a, b] = pair
  const options = useMemo(() => [...works.values()], [works])
  const direct = net.edges.filter(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))
  const origins = new Set(net.edges.filter(e => e.from === a && e.kind === 'adaptation').map(e => e.to))
  const common = new Set(net.edges.filter(e => e.from === b && e.kind === 'adaptation' && origins.has(e.to)).map(e => e.to))
  const pathsList = paths[index] ?? []
  return <div className="wn-stack">
    <div className="wn-choices">
      <Picker label="作品 A" value={a} options={options} onChange={id => update([id, b])}/>
      <button aria-label="交换两部作品" onClick={() => update([b, a])}><ArrowLeftRight size={15}/></button>
      <Picker label="作品 B" value={b} options={options} onChange={id => update([a, id])}/>
    </div>
    <small>更换 A、B 或在图中点选 B。只查询，不改进度。</small>
    {a === b ? <p role="status">请选两部不同的作品。</p> : !paths.length ? <p className="wn-callout" role="status">当前范围暂无已核实路径。未找到证据不代表两部作品无关。</p> : <>
      <div role="status" className="wn-callout">
        {direct.map(e => <Direction key={e.id} edge={e}/>)}
        {common.size ? <>共同改编自{[...common].map(id => `《${works.get(id)!.title}》`).join('、')}。共用原著不能证明两者互相改编。</> : !direct.length && <>通过 {paths[0].length - 1} 部作品相连，并非直接关系。</>}
      </div>
      <div className="wn-routes">{paths.map((path, i) => <button key={i} onClick={() => select(i)} aria-pressed={i === index}>{i ? `路径 ${i + 1}` : '最短路径'} · {path.length} 段</button>)}</div>
      {pathsList.map((e, i) => <div key={e.id} className="wn-step">
        <small>{String(i + 1).padStart(2, '0')} · {sources[e.source]}</small>
        <Direction edge={e}/>
        <details><summary>查看本段依据</summary><Evidence edge={e}/></details>
      </div>)}
      <small>箭头保留关系方向，不代表建议观看顺序。最多展示三条简单路径。</small>
    </>}
  </div>
}
export function Ledger({ edges, title }: { edges: Edge[]; title: string }) {
  const { inspect } = useGraph()
  const [limit, more] = useState(32)
  return <div className="wn-ledger">
    <h3>{title} <small>{edges.length} 条</small></h3>
    {!edges.length && <p>当前范围没有对应的关系。</p>}
    {edges.slice(0, limit).map(e => <button key={e.id} className="wn-record" data-wn-focus={'ledger:' + e.id} onClick={() => inspect(e)}>
      <Direction edge={e}/><small>{sources[e.source]} · {states[e.status]}</small><ChevronRight size={15}/>
    </button>)}
    {limit < edges.length && <button className="wn-soft" onClick={() => more(limit + 32)}>展开更多（余 {edges.length - limit}）</button>}
  </div>
}

export function Chronology({ net, trail }: { net: Network; trail: boolean }) {
  const { works } = useGraph()
  const [limit, more] = useState(40)
  const now = new Date().getFullYear()
  const nodes = net.nodes.map(n => works.get(n.id)!).filter(n => !trail || (n.collected && n.touchedAt && !n.locked))
  const year = (n: VisibleWork) => /^\d{4}/.test(n.year) ? Number(n.year.slice(0, 4)) : Infinity
  nodes.sort((a, b) => trail ? b.touchedAt! - a.touchedAt! : year(a) - year(b))
  const groups = new Map<string, VisibleWork[]>()
  for (const n of nodes.slice(0, limit)) {
    const y = year(n)
    const label = trail ? stamp(n.touchedAt) : n.locked ? '防剧透' : !isFinite(y) ? '年份待核对' : (y > now ? '预计 ' : '') + y + ' 年'
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push(n)
  }
  return <div className="wn-ledger">
    <h3>{trail ? '我最近记录了哪一部？' : '这些作品最早何时发行？'}</h3>
    <p>{trail ? '按每部作品的最近一次记录排列，与发行先后无关。' : '同年作品并列，年内不分先后。发行顺序不等于观看顺序。'}</p>
    {!nodes.length && <p>这里还没有可核对的{trail ? '个人记录' : '作品'}。</p>}
    {[...groups].map(([date, records]) => <div className="wn-group" key={date}>
      <strong>{date}</strong><div>{records.map(n => <Jump key={n.id} n={n} sub={[n.media, n.edition, progressText(n)].filter(Boolean).join(' · ')}/>)}</div>
    </div>)}
    {nodes.length > limit && <button className="wn-soft" onClick={() => more(limit + 40)}>展开更多</button>}
  </div>
}

export function CheckSeries({ scope, pending }: { scope: Network; pending: Edge[] }) {
  const { works } = useGraph()
  const [limit, more] = useState(20)
  const missing = scope.nodes.filter(n => !n.collected)
  const unresolved = pending.filter(e => e.status !== 'ignored')
  const ignored = pending.filter(e => e.status === 'ignored')
  return <div className="wn-check">
    <h3>系列收录核对</h3>
    <p>仅核对当前作品的已确认正传，不代表完整目录。未匹配不等于缺失；候选、冲突、过期与已忽略项不计入。</p>
    <h4>本次范围未匹配 <small>{missing.length} 项</small></h4>
    {missing.slice(0, limit).map(n => <Jump key={n.id} n={works.get(n.id)!}/>)}
    {missing.length > limit && <button className="wn-soft" onClick={() => more(limit + 20)}>展开更多</button>}
    {!!unresolved.length && <p><CircleAlert size={14}/> 以下线索只供核对，不参与已确认路径。</p>}
    <Ledger edges={unresolved} title="待核对"/>
    {!!ignored.length && <details><summary>管理已忽略项 · {ignored.length}</summary><Ledger edges={ignored} title="已忽略"/></details>}
  </div>
}
