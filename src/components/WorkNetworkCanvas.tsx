import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Focus, Minus, Plus, LockKeyhole } from 'lucide-react'
import { bands, edgeStyle, graphLayout, readingEnds, type Band } from '@/lib/graphLayout'
import type { Edge, Network, NodeKey } from '@/lib/r7'
import { Art, fraction, identity, meta, progress, useGraph } from './WorkNetworkView'

interface Props {
  net: Network
  trace: Edge[]
  pair?: [NodeKey, NodeKey]
  selected?: Edge
  onNode: (id: NodeKey) => void
}

function useViewport() {
  const viewport = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = viewport.current!
    const measure = () => resize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const drag = useRef<{ x: number; y: number } | null>(null)
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.pointerType === 'touch' || (event.target as Element).closest('button, .wn-hit')) return
    const el = event.currentTarget
    el.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX + el.scrollLeft, y: event.clientY + el.scrollTop }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    event.currentTarget.scrollTo(drag.current.x - event.clientX, drag.current.y - event.clientY)
  }
  return { viewport, size, pan: { onPointerDown: start, onPointerMove: move, onLostPointerCapture: () => { drag.current = null } } }
}

export function WorkNetworkCanvas({ net, trace, pair, selected, onNode }: Props) {
  const { works, current, inspect, reveal } = useGraph()
  const id = useId()
  const focus = pair?.[0] ?? current
  const [extra, setExtra] = useState<Partial<Record<Band, number>>>({})
  const [zoom, setZoom] = useState<number>()
  const [hovered, hover] = useState<NodeKey>()
  const { viewport, size, pan } = useViewport()
  const active = useMemo(() => trace.length ? trace : selected ? [selected] : [], [trace, selected])
  const layout = useMemo(() => graphLayout(net, focus, extra, active), [net, focus, extra, active])
  const { cards, wires, width, height, folded } = layout
  const fit = Math.min(1.17, size.width / width, size.height / height) || 1
  const scale = zoom ?? Math.max(.78, fit)
  const insetX = Math.max(0, (size.width - width * scale) / 2)
  const insetY = Math.max(0, (size.height - height * scale) / 2)
  const anchor = useRef<{ x: number; y: number } | null>(null)
  const center = cards[0]
  useLayoutEffect(() => {
    if (!center || !viewport.current) return
    const el = viewport.current
    const prev = anchor.current
    const x = center.x * scale + insetX, y = center.y * scale + insetY
    el.scrollTo(x - (prev?.x ?? size.width / 2), y - (prev?.y ?? size.height / 2))
    anchor.current = null
  }, [viewport, center, size, scale, insetX, insetY])
  const path = new Set(active.map(e => e.id))
  const adjacent = new Set<NodeKey>([hovered ?? focus])
  for (const { edge } of wires) {
    if (path.size ? path.has(edge.id) : edge.from === (hovered ?? focus) || edge.to === (hovered ?? focus)) {
      adjacent.add(edge.from); adjacent.add(edge.to)
    }
  }
  const featured = new Set(pair ?? [])
  function expand(band: Band) {
    const el = viewport.current!
    anchor.current = { x: center.x * scale + insetX - el.scrollLeft, y: center.y * scale + insetY - el.scrollTop }
    setZoom(scale)
    setExtra({ ...extra, [band]: (extra[band] ?? 0) + 5 })
  }
  if (!center) return null
  return <>
    <div className="wn-viewport" style={{ minHeight: Math.min(620, Math.ceil(height * .79)) }} ref={viewport} tabIndex={0} role="region" aria-label="关系图，可用方向键平移，按 Tab 遍历作品和关系" {...pan}>
      <div className="wn-space" style={{ width: width * scale, height: height * scale, marginLeft: insetX, marginTop: insetY }}>
        <div className="wn-plane" style={{ width, height, transform: `scale(${scale})` }}>
          <svg className="wn-lines" width={width} height={height} aria-hidden="true">
            <defs>{Object.keys(bands).map(band => <marker key={band} data-band={band} id={`${id}-${band}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10L2 5Z" fill="var(--ink)" />
            </marker>)}</defs>
            {wires.map(({ edge: e, path: d }) => {
              const band = edgeStyle[e.kind].band
              const faded = path.size ? !path.has(e.id) : hovered && e.from !== hovered && e.to !== hovered
              return <g key={e.id} data-band={band} data-dim={!!faded} data-active={path.has(e.id)}>
                <path className="wn-stroke" d={d} markerEnd={e.kind === 'personal' ? undefined : `url(#${id}-${band})`} />
                <path className="wn-hit" d={d} onClick={() => inspect(e)} />
              </g>
            })}
          </svg>
          {cards.map(c => {
            const n = works.get(c.id)!
            const here = c.id === focus
            const badge = featured.has(c.id) ? (pair?.[0] === c.id ? 'A' : 'B') : here ? '在此' : undefined
            const ratio = fraction(n.position)
            return <button key={c.id} className={'wn-card ' + (c.primary ? 'wn-primary' : 'wn-secondary')}
              style={{ width: c.width, height: c.height, left: c.x, top: c.y }}
              data-focus={here} data-active={featured.has(c.id)} data-dim={!!(path.size || hovered) && !adjacent.has(c.id) && !featured.has(c.id)}
              data-branch={!adjacent.has(c.id)} aria-current={here || undefined}
              title={n.locked ? '揭示这一项' : identity(n)}
              onMouseEnter={() => hover(c.id)} onMouseLeave={() => hover(undefined)}
              onFocus={e => { if (e.currentTarget.matches(':focus-visible')) hover(c.id) }} onBlur={() => hover(undefined)}
              onClick={() => n.locked ? reveal(c.id) : onNode(c.id)}>
              <Art n={n} />
              {badge && <strong className="wn-badge">{badge}</strong>}
              <span className="wn-copy">
                <small>{n.locked ? <><LockKeyhole size={12}/> 点此揭示</> : meta(n)}</small>
                <b>{n.title}</b>
                {!n.locked && <span>{progress(n)}</span>}
                {here && ratio && <i style={ratio}/>}
              </span>
            </button>
          })}
          {wires.map(({ edge: e, tag }) => {
            if (!tag) return null
            const [a, b] = readingEnds(e)
            const { band, label } = edgeStyle[e.kind]
            return <button key={e.id} className="wn-tag" data-band={band} data-active={path.has(e.id)}
              data-dim={path.size ? !path.has(e.id) : !!hovered && e.from !== hovered && e.to !== hovered}
              style={{ left: tag.x, top: tag.y }} onClick={() => inspect(e)}
              aria-label={`${works.get(a)!.title} · ${label} · ${works.get(b)!.title}，查看依据`}><span>{label}</span></button>
          })}
        </div>
      </div>
    </div>
    <div className="wn-canvas-tools">
      <div className="wn-fold">
        {(Object.keys(folded) as Band[]).map(band => <button key={band} className="wn-pill" data-band={band} onClick={() => expand(band)}>{bands[band]} +{folded[band]}</button>)}
        {!!Object.keys(extra).length && <button onClick={() => { setExtra({}); setZoom(undefined) }}>收拢</button>}
        {net.edges.length > wires.length && <small>完整关系见清单</small>}
      </div>
      <button aria-label="缩小" disabled={scale <= .32} onClick={() => setZoom(Math.max(.32, scale / 1.2))}><Minus size={15} /></button>
      <button onClick={() => setZoom(1)} title="原始尺寸">{Math.round(scale * 100)}%</button>
      <button aria-label="放大" disabled={scale >= 2} onClick={() => setZoom(Math.min(2, scale * 1.2))}><Plus size={15} /></button>
      <button aria-label="适应画布" title="适应画布" onClick={() => { setZoom(fit); viewport.current?.scrollTo(0, 0) }}><Focus size={16}/></button>
    </div>
  </>
}
