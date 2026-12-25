import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronRight, Globe, ListOrdered } from 'lucide-react'
import { relatedSeries, type RelatedEntry, type SeriesReport } from '@/lib/assistantRelated'
import { emptyRelatedCatalog, fetchRelatedPage, freshRelations, readRelatedCatalog, type RelatedCatalog } from '@/lib/assistantRelatedCatalog'
import type { SeasonRow } from '@/types'
import './assistantRelated.css'

interface Props {
  rows: SeasonRow[]
  request: string
  onOpen: (r: SeasonRow) => void
  onSearch: (title: string) => void
}
const stamp = (at: number) => new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })

function Entries({ title, entries, onOpen, onSearch }: Pick<Props, 'onOpen' | 'onSearch'> & { title: string; entries: RelatedEntry[] }) {
  const [limit, setLimit] = useState(5)
  if (!entries.length) return null
  return <section className="rel-section">
    <h5>{title} · {entries.length}</h5>
    <ul>{entries.slice(0, limit).map(entry => <li key={entry.key}>
      <div className="rel-line"><strong>{entry.title}</strong><span className="rel-kind">{entry.kind}</span></div>
      <p>{entry.date ? `${entry.date} · ` : '日期未知 · '}{entry.status} · {entry.match}</p>
      <div className="rel-line"><details><summary>依据</summary>
        {entry.evidence.map((text, index) => <p key={index}>{text}</p>)}
      </details>
        {entry.row ? <button type="button" onClick={() => onOpen(entry.row!)}>打开详情<ChevronRight size={14} /></button> :
          entry.searchTitle && <button type="button" onClick={() => onSearch(entry.searchTitle!)}>搜索并核对收录<ChevronRight size={14} /></button>}
      </div>
    </li>)}</ul>
    {entries.length > limit && <button type="button" onClick={() => setLimit(limit + 5)}>再看 5 条</button>}
  </section>
}

function Series({ report, catalog, onOpen, onSearch, onUpdate }: Pick<Props, 'onOpen' | 'onSearch'> & {
  report: SeriesReport; catalog: RelatedCatalog; onUpdate: (result: Awaited<ReturnType<typeof fetchRelatedPage>>) => void
}) {
  const [mode, setMode] = useState<'collection' | 'dates' | 'order'>('collection')
  const [choice, setChoice] = useState<number>()
  const [confirm, setConfirm] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const pending = useRef<AbortController | null>(null)
  const { entries, anchors, gaps, steps } = report
  const anchor = choice === undefined ? anchors[0] : anchors.find(a => a.id === choice)
  const page = anchor && catalog.pages.get(anchor.id)
  const actions = { onOpen, onSearch }
  const matches = entries.filter(e => e.row)
  const other = entries.filter(e => !e.row && !gaps.includes(e))
  const [stepLimit, setStepLimit] = useState(5)
  useEffect(() => () => pending.current?.abort(), [])
  async function query() {
    if (!anchor || confirm !== anchor.id || pending.current) return
    const control = new AbortController()
    pending.current = control
    setConfirm(undefined)
    setBusy(true)
    setNotice('')
    try {
      const result = await fetchRelatedPage(anchor.id, confirm, control.signal)
      if (control.signal.aborted) return
      onUpdate(result)
      setNotice(`已查 Bangumi #${anchor.id} 的直接动画关系${result.saved ? '。' : '，缓存不可用，仅本次显示。'}`)
    } catch {
      if (!control.signal.aborted) setNotice('暂时无法读取公开关系。保留本机结果，未切换来源或提交其他条目。')
    } finally {
      if (pending.current === control) { pending.current = null; setBusy(false) }
    }
  }
  return <>
    <div className="rel-tabs" role="group" aria-label="查看方式">
      {([['collection', '收录核对'], ['dates', '发布时间'], ['order', '建议顺序']] as const).map(([key, label]) =>
        <button key={key} type="button" aria-pressed={mode === key} onClick={() => setMode(key)}>{label}</button>)}
    </div>
    {mode === 'collection' ? <>
      <p>{gaps.length ? `${gaps.length} 条续集关系在当前范围内未匹配到完整来源 ID，请先核对版本。` : '暂未确认有未收录的续作，不代表系列已完整。'}</p>
      <Entries title="已核对续集 · 收录待核实" entries={gaps} {...actions} />
      <Entries title="已收录" entries={matches} {...actions} />
      <Entries title="其他关联与待核实" entries={other} {...actions} />
    </> : mode === 'dates' ? <>
      <p>按目录首播日期或来源年份排列；仅有年份时不推断年内先后。计划日期不等于实际开播。</p>
      <Entries title="有日期依据" entries={entries.filter(e => e.date)} {...actions} />
      <Entries title="日期待核实" entries={entries.filter(e => !e.date)} {...actions} />
    </> : <div className="rel-order">
      <h5><ListOrdered size={15} aria-hidden="true" />建议的前置关系</h5>
      {steps.length ? <ul>{steps.slice(0, stepLimit).map(({ from, to, reason }) => <li key={`${from.key}:${to.key}`}>
        <strong>{from.title} → {to.title}</strong><p>{reason}</p></li>)}</ul> : <p>没有足够的前置关系或连续编号，建议顺序暂未确认。</p>}
      {steps.length > stepLimit && <button type="button" onClick={() => setStepLimit(stepLimit + 5)}>查看更多顺序</button>}
      <p>每行只说明这两项的建议先后。番外、总集篇或独立作品不替代正传；没有依据时不指定穿插位置。</p>
    </div>}
    {report.warnings.map(w => <p key={w}>{w}</p>)}
    <div className="rel-query">
      <h5><Globe size={15} aria-hidden="true" />公开关系核对</h5>
      {!anchors.length ? <p>没有唯一的整季 Bangumi ID。请先在详情核对来源；不会用本机片名代查。</p> : <>
        <select aria-label="公开来源 ID" value={anchor?.id ?? ''} disabled={busy} onChange={event => {
          setChoice(Number(event.target.value)); setConfirm(undefined); setNotice('')
        }}>{anchors.map(a => <option key={a.id} value={a.id}>Bangumi #{a.id} · {a.title}</option>)}</select>
        {page && <p>关系缓存 · {stamp(page.fetchedAt)}（北京时间）{!freshRelations(page, Date.now()) ? ' · 已过期' : ` · ${page.links.length} 条直接关系`}</p>}
        {busy ? <button type="button" onClick={() => { pending.current?.abort(); pending.current = null; setBusy(false); setNotice('已停止查询。') }}>停止查询</button> :
          anchor && confirm === anchor.id ? <div className="rel-check">
            <p>仅向 api.bgm.tv 查询公开条目 <b>#{anchor.id}</b> 的直接关系。不发送片名、提问、观看记录或其他条目。返回的公开关系仅缓存在本机。</p>
            <div className="rel-line"><button type="button" onClick={query}>确认查询 #{anchor.id}</button>
              <button type="button" onClick={() => setConfirm(undefined)}>取消</button></div>
          </div> : <button type="button" onClick={() => { setNotice(''); setConfirm(anchor?.id) }}>联网核对这个 ID</button>}
        {notice && <p role="status">{notice}</p>}
      </>}
    </div>
  </>
}

function RelatedView({ rows, request, onOpen, onSearch }: Props) {
  const [catalog, setCatalog] = useState<RelatedCatalog>()
  const [selected, setSelected] = useState<string>()
  useEffect(() => {
    let active = true
    void readRelatedCatalog(rows).then(value => { if (active) setCatalog(value) }).catch(() => {
      if (active) setCatalog({ ...emptyRelatedCatalog(), limited: true })
    })
    return () => { active = false }
  }, [rows])
  const reports = useMemo(() => catalog ? relatedSeries(rows, request, catalog) : [], [rows, request, catalog])
  const report = selected ? reports.find(r => r.id === selected) : reports[0]
  const count = reports.filter(r => r.gaps.length).length
  return <section className="ai-related" aria-label="系列顺序与续作查漏">
    <h4><BookOpen size={17} aria-hidden="true" />系列与续作</h4>
    {!catalog ? <p role="status">正在读取本机公开目录…</p> : <>
      <p>本轮 {rows.length} 条记录 · 匹配 {reports.length} 部 · {count} 部有续集候选。只对照本机资料与已核对的公开关系，不代表全站结果。</p>
      {catalog.limited && <p>部分本机缓存不可用，核对范围有限。</p>}
      {reports.length > 1 && <select aria-label="选择系列" value={report?.id ?? ''} onChange={event => setSelected(event.target.value)}>
        {!report && <option value="">重新选择系列</option>}
        {reports.map(r => <option key={r.id} value={r.id}>{r.title} · {r.gaps.length ? `${r.gaps.length} 条续集候选` : '待核对'}{r.anchors[0] && ` · #${r.anchors[0].id}`}</option>)}
      </select>}
      {report ? <>
        {reports.length === 1 && <strong>{report.title}</strong>}
        <Series key={JSON.stringify([report.id, report.anchors])} report={report} catalog={catalog} onOpen={onOpen} onSearch={onSearch}
          onUpdate={({ page }) => setCatalog(current => current && ({ ...current, pages: new Map(current.pages).set(page.id, page) }))} />
      </> : <p>当前范围没有可核对的系列，请指定已收录作品或调整范围。</p>}
    </>}
  </section>
}

export default function AssistantRelated(props: Props) {
  return <RelatedView key={props.request} {...props} />
}
