import { createContext, useContext, useId, useState, type CSSProperties } from 'react'
import { ArrowRight, ArrowLeftRight, ChevronRight, LockKeyhole, Eye } from 'lucide-react'
import { coverSrc, coverFallbackSrc } from '@/lib/cover'
import { hashString } from '@/lib/text'
import { edgeStyle, opposite, readingEnds } from '@/lib/graphLayout'
import { edgeLabel } from '@/lib/network'
import type { Edge, NodeKey, WorkNode } from '@/lib/r7'

export type VisibleWork = WorkNode & { locked?: boolean }
export const GraphContext = createContext<{
  works: Map<NodeKey, VisibleWork>
  current: NodeKey
  choose: (id: NodeKey) => void
  inspect: (e: Edge) => void
  reveal: (id: NodeKey) => void
} | null>(null)
export const useGraph = () => useContext(GraphContext)!
export const states = { confirmed: '已确认', candidate: '待核对', conflict: '有冲突', expired: '已过期', ignored: '已忽略' }
export const sources = { user: '我的关联', library: '本地作品库', bgm: 'Bangumi' }
export const meta = (n: VisibleWork) => n.locked ? '防剧透 · 已隐藏' : [...new Set([n.media, n.year, n.edition].filter(s => s && s !== n.title))].join(' · ')
export const identity = (n: VisibleWork) => [n.title, meta(n)].filter(Boolean).join(' ｜ ')
export function progress(n: VisibleWork) {
  if (n.locked) return ''
  if (!n.collected) return '本次范围未匹配'
  return n.position || (n.done ? '已完成' : n.started ? '进行中' : '已收藏')
}
export function stamp(t?: number, time = false) {
  if (!t || !Number.isFinite(new Date(t).getTime())) return '日期不详'
  const date = new Date(t)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('.')
    + (time ? ' ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '')
}

// 无封面或离线时按稳定 ID 绘制装饰，不向第三方请求替代图；题名由外层提供。
const palettes = [
  ['#0d2244', '#576a94', '#ffa877', '#382d46', '#0c1a35'],
  ['#0a3448', '#287687', '#f1d7a1', '#14666d', '#10283c'],
  ['#282247', '#846390', '#ffc897', '#493966', '#161c38'],
  ['#27334c', '#a65969', '#fdb064', '#86374a', '#2a1d39'],
  ['#0a2944', '#427bb2', '#d2e6e0', '#29557b', '#112d4c'],
]
function Sky({ seed, wide }: { seed: number; wide: boolean }) {
  const id = useId()
  const [dusk, haze, glow, far, near] = palettes[wide ? 0 : seed % palettes.length]
  const sun = wide ? 646 : 278 + seed % 425
  const ridge = (depth: number) => Array.from({ length: 61 }, (_, i) => {
    const x = i * 17
    const wave = Math.sin(i * .37 + depth) * 30 + Math.cos(i * .61 + seed) * 20 + (i * (seed % 19 + 9) % 30)
    return `${x} ${190 + depth * 15 - (.5 + Math.abs(x - sun) / 570) * (wave + 20)}`
  }).join(' ')
  return <svg className="wn-sky" aria-hidden="true" viewBox="0 0 1000 260" preserveAspectRatio="xMidYMid slice">
    <defs>
      <linearGradient id={id + 'sky'} x2="0" y2="1">
        <stop stopColor={dusk} /><stop offset=".4" stopColor={haze} /><stop offset=".69" stopColor={glow} /><stop offset="1" stopColor={dusk} />
      </linearGradient>
      <radialGradient id={id + 'halo'}><stop stopColor="#ffdf9c" stopOpacity=".7"/><stop offset="1" stopColor="#ffce97" stopOpacity="0"/></radialGradient>
      <pattern id={id + 'dust'} width="109" height="77" patternUnits="userSpaceOnUse" fill="white" opacity=".8">
        <circle cx="9" cy="3" r=".55"/><circle cx="32" cy="42" r=".7"/><circle cx="27" cy="63" r=".45"/><circle cx="57" cy="53" r=".65"/><circle cx="87" cy="14" r="1"/><circle cx="98" cy="74" r=".4"/>
      </pattern>
    </defs>
    <path fill={`url(#${id}sky)`} d="M0 0H1000V260H0Z" />
    <path fill={`url(#${id}dust)`} d="M0 0H1000V134H0Z" />
    <circle cx={sun} cy="139" r="135" fill={`url(#${id}halo)`} />
    <circle cx={sun} cy="139" r="36" fill="#fff0c3"/>
    <path d={`M0 195L${ridge(0)}V196H0Z`} fill={far} opacity=".62"/>
    <path d={`M0 203L${ridge(1)}V204H0Z`} fill={near} opacity=".82"/>
    <path d="M0 194H1000V260H0Z" fill={`url(#${id}sky)`} opacity=".47"/>
    <g stroke="#ffe2ae" opacity=".66">{Array.from({length: 15}, (_, i) => <path key={i} d={`M${sun - 24 + (i * 17) % 28} ${195 + i * 3}h${42 - i * 2}`} />)}</g>
    <g transform={`translate(${sun + 50},97)`} stroke={near} fill="none" strokeWidth="1.6"><path d="M0 0q5 -1 8 3q1 -5 8 -6M19 -6q4 -1 6 2q2 -4 6 -4M-28 -14q4 -1 6 2q2 -4 5 -5"/></g>
    {wide && <g fill={near}>
      <path d="M566 260L720 196 757 183 786 189 804 173 833 177 875 149 926 166 965 134 1000 144V260Z"/>
      <path d="M776 188L781 126H789L794 188M775 126H795L785 115Z"/><path d="M781 131H789V138H781Z" fill="#ffd195"/>
      <path d="M779 148H791L792 157H778Z" fill="#c75c4e"/>
      <path d="M782 134L390 75V143Z" fill="#ffe9b0" opacity=".14"/>
      <path d="M711 184h8m10 -7h3m28 -6h6m40 -9h4m24 -3h8m22 -12h6m12 -2h4m24 5h5m-501 26h5m20 2h3m23 -3h5" stroke="#ffcf85" strokeWidth="2"/>
    </g>}
  </svg>
}

export function Art({ n, banner = false }: { n: VisibleWork; banner?: boolean }) {
  const [failed, setFailed] = useState('')
  if (n.locked) return <span aria-hidden="true" className="wn-art wn-locked"><LockKeyhole size={20} /></span>
  const primary = coverSrc(n.cover || null, undefined, banner ? 720 : 320, banner ? 940 : 420)
  const src = primary && failed === primary && n.cover ? coverFallbackSrc(n.cover, primary) : primary
  const available = src && src !== failed && failed !== 'broken'
  return <span aria-hidden="true" className={'wn-art' + (banner ? ' wn-banner' : '')}>
    {(!available || banner) && <Sky seed={hashString(n.id)} wide={banner} />}
    {available && <img src={src} alt="" draggable={false} decoding="async" loading={banner ? 'eager' : 'lazy'} referrerPolicy="no-referrer" onError={() => setFailed(src === primary ? src : 'broken')} />}
  </span>
}

export function Hero({ n }: { n: VisibleWork }) {
  return <div className="wn-hero">
    <Art key={n.id} n={n} />
    <div><small>{meta(n)}</small><h2>{n.title}</h2>{progress(n) && <strong>{progress(n)}</strong>}</div>
  </div>
}

export function Jump({ n, sub, compact = false }: { n: VisibleWork; sub?: string; compact?: boolean }) {
  const { choose, reveal, current } = useGraph()
  return <button className="wn-jump" aria-current={n.id === current || undefined} data-wn-focus={'node:' + n.id}
    onClick={() => n.locked ? reveal(n.id) : choose(n.id)}>
    <Art n={n} key={n.id} />
    <span>{n.title}{(!compact || n.locked) && <small>{n.locked ? '防剧透 · 点此揭示' : sub || meta(n)}</small>}</span>
    {n.locked ? <Eye size={16} /> : <ChevronRight size={16} />}
  </button>
}

export function Nearby({ edges, heading, compact }: { edges: Edge[]; heading: string; compact?: boolean }) {
  const { works, current, inspect } = useGraph()
  const [limit, setLimit] = useState(8)
  if (!edges.length) return null
  return <section className="wn-near">
    <h4>{heading} <small>{edges.length}</small></h4>
    {edges.slice(0, limit).map(e => <div key={e.id} className="wn-link" data-band={edgeStyle[e.kind].band}>
      <button className="wn-pill" title="查看关系依据" data-wn-focus={'nearby:' + e.id} onClick={() => inspect(e)}>{edgeLabel(e.kind, e.to === current)}</button>
      <Jump n={works.get(opposite(e, current))!} compact={compact} />
    </div>)}
    {edges.length > limit && <button className="wn-soft" onClick={() => setLimit(limit + 20)}>再看 {Math.min(edges.length - limit, 20)} 项</button>}
  </section>
}

export function Direction({ edge }: { edge: Edge }) {
  const { works } = useGraph()
  const [a, b] = readingEnds(edge)
  const label = edgeLabel(edge.kind, a === edge.to)
  const end = (id: NodeKey) => {
    const work = works.get(id)
    return <span><span className="wn-end-title">{work?.title}</span>
      {work?.level === 'record' && !work.locked && work.edition && <small className="wn-end-edition">{work.edition}</small>}
    </span>
  }
  return <span className="wn-direction" data-band={edgeStyle[edge.kind].band}>
    {end(a)}
    <strong>{label}{edge.kind === 'personal' ? <ArrowLeftRight size={15}/> : <ArrowRight size={15}/>}</strong>
    {end(b)}
  </span>
}

export function Evidence({ edge }: { edge: Edge }) {
  const { works, reveal } = useGraph()
  const ends = [works.get(edge.from)!, works.get(edge.to)!]
  const hidden = ends.filter(n => n.locked)
  return <div className="wn-evidence">
    <div><strong>{sources[edge.source]}</strong><span>{states[edge.status]}</span></div>
    {hidden.length ? <>{hidden.map(n => <button key={n.id} className="wn-soft" onClick={() => reveal(n.id)}><Eye size={15} />揭示{n.title}及依据</button>)}</> : <>
      <p>{edge.evidence || (edge.source === 'user' ? '由本人核对，不代表公共来源。' : '未提供额外说明')}</p>
      {edge.scope && <small>范围：{edge.scope}</small>}
      {edge.source === 'bgm' && <small>公开条目：{ends.map(n => n.bgmId ? '#' + n.bgmId : '未标注').join(' / ')}</small>}
    </>}
    <small>{edge.source === 'user' ? '更新' : '核对'}：{stamp(edge.updatedAt, true)}{edge.expiresAt ? ` · 有效至 ${stamp(edge.expiresAt, true)}` : ''}</small>
  </div>
}

export function fraction(position: string): CSSProperties | undefined {
  const m = position.match(/(\d+)\s*\/\s*(\d+)\s*(集|话|期|章|卷|页)/)
  if (!m || !Number(m[2]) || Number(m[1]) > Number(m[2])) return
  return { '--ratio': `${100 * Number(m[1]) / Number(m[2])}%` } as CSSProperties
}
