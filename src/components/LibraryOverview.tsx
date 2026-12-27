import { RecentShelf, type ShelfHome } from './ShelfStart'
import { useMemo, useState, type CSSProperties } from 'react'
import { ArrowUpRight, Bookmark, CalendarDays, ChevronRight, CircleCheck, CirclePause, CirclePlay, History, Import, Search } from 'lucide-react'
import { STATUS_LABEL, STATUS_ORDER, type SeasonRow, type Status } from '@/types'
import { hueOf, initialOf } from '@/lib/cover'
import { animePosition } from '@/lib/mediaResume'
import { formatResumeTime } from '@/lib/resume'
import { percentOf, progressDenom, seasonProgressType } from '@/lib/runstate'
import { displayLabel } from '@/lib/series'
import './libraryOverview.css'

interface Props {
  shelfHome?: ShelfHome
  rows: SeasonRow[]
  counts: Record<Status, number>
  active: Status | 'library'
  onFilter: (status: Status) => void
  onOpen: (workId: string, seasonId: string) => void
  onWeekly: () => void
  onHistory: () => void
  onSearch: () => void
  onImport: () => void
}

const statusIcons = { watching: CirclePlay, wish: Bookmark, done: CircleCheck, dropped: CirclePause }

// 内联风景：无外部请求，夜间沿用同一构图，车窗和天色随主题变化。
export function Coastline() {
  return <svg className="lo-coast" viewBox="0 0 760 210" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">
    <g className="lo-sun" fill="var(--sun)">
      <circle cx="581" cy="73" r="68" opacity=".13" />
      <circle cx="581" cy="73" r="54" opacity=".23" />
      <circle cx="581" cy="73" r="42" />
    </g>
    <path className="lo-stars" fill="#fff3d2" d="M425 23l2 7 6 2-6 2-2 7-2-7-6-2 6-2zm253 38 2 6 5 2-5 2-2 6-2-6-5-2 5-2zm22-40 1 4 4 1-4 1-1 4-1-4-4-1 4-1zM382 84h3v3h-3zm267-47h3v3h-3zM518 68h3v3h-3zm-46-47h2v2h-2zm253 34h2v2h-2z" />
    <path className="lo-clouds" d="M365 71h102m-62-9h36m155 23h78m-28-31h89M481 31h31" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" />
    <path fill="var(--far)" d="M0 164 230 138 358 117 400 124 480 91 555 119 628 101 684 107 760 67V210H0Z"/>
    <path fill="var(--near)" d="M0 144 201 158 310 139 356 150 438 134 501 139 617 108 652 116 760 86V210H0Z"/>
    <path fill="var(--water)" d="M0 153H760V210H0Z"/>
    <path stroke="var(--sun)" strokeWidth="2.5" strokeLinecap="round" opacity=".82" d="M553 162h49m-38 6h28m-43 5h41m-12 7h16m-35 6h22m-5 8h9m-14 6h7"/>
    <path stroke="var(--sky)" strokeWidth="2" strokeLinecap="round" opacity=".8" d="M478 162h51m84 8h33m-12 9h25m-9-14h23m-230 17h68m-111-17h30m173 23h40"/>
    <g fill="none" stroke="var(--ink)" strokeWidth="2" strokeLinecap="round">
      <path className="lo-birds" d="M484 57q6 0 10 5 3-7 10-9m-54-7q5 0 8 4 3-6 8-6m39-18q4 0 6 4 4-6 8-6"/>
      <path d="M367 165v-49m-6 6h16m95 44v-56m-6 6h16m211 50v-65m-6 6h16M314 119q89 12 163-6 92 12 222-9l61-13" strokeWidth="1" />
    </g>
    <path fill="var(--ink)" d="M310 152h450v6H310Zm105 5h12v40h-12zm95 0h12v53h-12zm96 0h12v53h-12zm96 0h12v53h-12z" />
    <g className="lo-train">
      {[0, 1, 2].map(i => <g key={i} transform={`translate(${474 + i * 64} 130)`}>
        <path fill="var(--ink)" d="M9-3h12v4H9zm32 0h13v4H41z" />
        <rect width="63" height="21" rx="4" fill="var(--car)" stroke="#345854" />
        <path stroke="#dd7353" strokeWidth="3" d="M1 16h61" />
        <path stroke="var(--window)" strokeWidth="7" strokeDasharray="8 3" d="M5 8h53" />
        <path stroke="#345854" d="M24 20V3h15v17" fill="none" opacity=".5" />
      </g>)}
    </g>
    <path fill="var(--ink)" d="M0 148Q167 170 243 153T421 169L514 210H0ZM600 210 694 171 760 148V210Z" />
    {[295, 330, 363, 690, 717, 741, 758].map((x, i) => <path key={x} fill="var(--ink)" transform={`translate(${x} ${i < 3 ? 168 : 187}) scale(${[.8, 1.2, .68, .72, 1.3, .95, 1.9][i]})`} d="M0-52 11-26 6-27 17-6 3-7 3 5H-3V-7L-17-6-6-27-11-26Z"/>)}
  </svg>
}

// 与左列保持同一顺序。不复制详情区的进度操作；一次只渲染一小批供核对。
export function ScopePreview({ rows }: { rows: SeasonRow[] }) {
  const [limit, setLimit] = useState(12)
  const size = new Set(rows.map(row => row.work.id)).size
  return <section className="library-overview scope-review" aria-label="提问范围预览">
    <header className="lo-landscape">
      <Coastline />
      <div><h1>本次提问</h1><p>{size} 部作品 · {rows.length} 季</p></div>
    </header>
    <div className="lo-heading"><h2>已选季度</h2></div>
    <p>{size ? '在左侧勾选或取消，完成选择后回到助手。' : '在左侧选取季度。只改变提问范围，不会改动观看进度。'}</p>
    <ol>
      {rows.slice(0, limit).map(({ work, season }) => <li key={season.id}>
        <span className="lo-letter" aria-hidden="true" style={{ '--h': hueOf(work.coverSeed) } as CSSProperties}>{initialOf(work.title)}</span>
        <span><b>{work.title}</b><small>{displayLabel(season)} · {STATUS_LABEL[season.status]}</small></span>
      </li>)}
    </ol>
    {rows.length > limit && <button className="lo-weekly" type="button" onClick={() => setLimit(n => n + 12)}>
      继续查看 · 还有 {rows.length - limit} 季
    </button>}
  </section>
}

function recentSeasons(rows: SeasonRow[]) {
  return rows.flatMap(row => {
    const position = animePosition(row)
    return position ? [{ ...position, row }] : []
  }).sort((a, b) => b.at - a.at).slice(0, 4)
}

export default function LibraryOverview({ shelfHome, rows, counts, active, onFilter, onOpen, onWeekly, onHistory, onSearch, onImport }: Props) {
  const recent = useMemo(() => recentSeasons(rows), [rows])
  const size = useMemo(() => new Set(rows.map(row => row.work.id)).size, [rows])
  return <section className="library-overview" aria-label={shelfHome ? '影视书架概览' : '番库概览'}>
    <header className="lo-landscape">
      <Coastline />
      <div>
        <h1>{size ? '我的番库' : shelfHome ? '我的影视书架' : '欢迎使用番账'}</h1>
        <p>{size ? `${size} 部作品 · ${rows.length} 条分季记录` : shelfHome
          ? `${shelfHome.total} 条收藏 · ${shelfHome.underway} 条进行中 · ${shelfHome.done} 条已完成` : '从第一部作品，开始记录。'}</p>
      </div>
    </header>
    {size > 0 && <div className="lo-counts choice-track" role="group" aria-label="分季状态" data-unselected={active === 'library' || undefined}
      style={{ '--slots': STATUS_ORDER.length, '--slot': active === 'library' ? 0 : STATUS_ORDER.indexOf(active) } as CSSProperties}>
      {STATUS_ORDER.map(status => {
        const Icon = statusIcons[status]
        return <button key={status} type="button" aria-pressed={active === status}
          aria-label={`查看${STATUS_LABEL[status]} · ${counts[status]} 条记录`} onClick={() => onFilter(status)}>
          <span><Icon size={16} aria-hidden="true" />{STATUS_LABEL[status]}</span><strong>{counts[status]}</strong>
        </button>
      })}
    </div>}
    {shelfHome && <RecentShelf home={shelfHome} />}
    <div className="lo-heading">
      <h2>{size ? '最近在追' : '添加番剧'}</h2>
      {size > 0 && <button type="button" onClick={onHistory}><History size={15} aria-hidden="true" />观看记录</button>}
    </div>
    {recent.length ? <div className="lo-recent">
      {recent.map(({ row, point }) => {
        const { work, season: s } = row
        const type = seasonProgressType(work.type, s)
        const denom = progressDenom(s)
        const percent = percentOf(s, type, s.watchedEps)
        const value = point ? `第 ${point.episode} 集 · ${formatResumeTime(point.seconds)}` : type === 'movie' ? '已观看' :
          `已看 ${s.watchedEps}${denom ? ` / ${denom}` : ''} 集`
        const label = displayLabel(s)
        return <button type="button" key={s.id} onClick={() => onOpen(work.id, s.id)}
          aria-label={`查看进度 ${work.title} ${label} ${value}`}>
          <span className="lo-letter" aria-hidden="true" style={{ '--h': hueOf(work.coverSeed) } as CSSProperties}>{initialOf(work.title)}</span>
          <span className="lo-title"><b>{work.title}</b><small>{label}</small></span>
          <span className="lo-value">{value}{percent != null && <span><i style={{ width: `${percent}%` }} /></span>}</span>
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      })}
    </div> : <div className="lo-start">
      <p>{size ? '记下一集或续看时间后，就能从这里回到对应的季。' : '按名称搜索，也可以从已有的收藏列表导入。'}</p>
      <button type="button" onClick={onSearch}><Search size={16} aria-hidden="true" />搜索作品</button>
      <button type="button" onClick={onImport}><Import size={16} aria-hidden="true" />导入收藏</button>
    </div>}
    <button type="button" className="lo-weekly" onClick={onWeekly}><CalendarDays size={19} aria-hidden="true" />查看本周排期<ArrowUpRight size={17} aria-hidden="true" /></button>
  </section>
}
