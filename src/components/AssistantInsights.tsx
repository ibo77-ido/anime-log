import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, ListChecks, Shuffle } from 'lucide-react'
import { changeInsightPage, chooseInsights, currentInsightEvidence, expiredInsight, insightConditions, needsInsightEvidence, type InsightResult } from '@/lib/assistantInsights'
import { safeEpisodes } from '@/lib/assistantInsightsAdvice'
import { insightColumns, insightCsv } from '@/lib/assistantInsightsExport'
import { airingOf, mediaOf, progressOf, sourcesOf } from '@/lib/assistantInsightsFacts'
import { dimensions, sourceLabels, valueLabel, yearOf } from '@/lib/assistantInsightsFilters'
import { activeRows, insightTitle, pageRange, validList } from '@/lib/assistantReferences'
import { useLive } from '@/lib/useLive'
import { cachedBiliCover, coverSrc, initialOf } from '@/lib/cover'
import { REGION_LABEL, STATUS_LABEL, TYPE_LABEL, type SeasonRow } from '@/types'
import './assistantInsights.css'

export interface AssistantInsightsProps {
  result: InsightResult
  rows: SeasonRow[]
  onChange: (next: InsightResult) => void
  onAsk: (text: string) => void
  onOpen: (row: SeasonRow) => void
  onMonth: (ids: string[]) => void
  onFeedback: (row: SeasonRow, kind: '不感兴趣' | '看过了') => void
}

function Cover({ row }: { row: SeasonRow }) {
  const raw = row.season.coverUrl ?? row.work.coverUrl
  const url = cachedBiliCover(raw) ?? coverSrc(raw, row.season.source, 120, 160)
  return <span className="ins-cover" aria-hidden="true">{initialOf(row.work.title)}
    {url && <img key={url} loading="lazy" referrerPolicy="no-referrer" src={url} alt="" onError={event => { event.currentTarget.hidden = true }} />}
  </span>
}

function ExportPreview({ result, rows, onChange }: Pick<AssistantInsightsProps, 'result' | 'rows' | 'onChange'>) {
  const [selectedOnly, setSelectedOnly] = useState(!!result.selectedIds.length)
  const [error, setError] = useState('')
  const count = selectedOnly ? result.selectedIds.length : result.ids.length
  function close() { onChange({ ...result, intent: undefined, exportPreview: false }) }
  function download() {
    const content = insightCsv(result, rows, selectedOnly)
    if (!content) { setError('没有可导出的有效季度，请重新选择。'); return }
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }))
    try {
      const link = document.createElement('a')
      link.href = url
      link.download = `番账-季度查询-${new Date(result.ref.at).toISOString().slice(0, 10)}.csv`
      link.click()
      close()
    } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
  }
  return <section className="ins-box" aria-label="导出预览">
    <strong>导出 CSV · {count} 季</strong>
    <div className="ins-actions">
      <button type="button" aria-pressed={!selectedOnly} onClick={() => setSelectedOnly(false)}>本结果全部 {result.ids.length}</button>
      <button type="button" aria-pressed={selectedOnly} disabled={!result.selectedIds.length} onClick={() => setSelectedOnly(true)}>仅已选 {result.selectedIds.length}</button>
    </div>
    <p>将按原编号导出：{insightColumns(result).join('、')}。不含偏好、内部 ID 和分集资料。</p>
    {error && <p role="alert">{error}</p>}
    <div className="ins-actions">
      <button type="button" onClick={close}>取消</button>
      <button type="button" className="ins-primary" disabled={!count} onClick={download}><Download size={16} />确认下载</button>
    </div>
  </section>
}

function Breakdown({ result, index }: { result: InsightResult; index: Map<string, SeasonRow> }) {
  const [expanded, setExpanded] = useState(false)
  const { query, matched, stats } = result
  const labels = useMemo(() => query.group === 'series' ? new Map([...index.values()].map(r => [r.work.id, r.work.title])) : null,
    [query.group, index])
  if (!query.group || !matched) return null
  const multi = query.group === 'tags' || query.group === 'source'
  return <section className="ins-groups" aria-label={`${dimensions[query.group]}分布`}>
    <strong>{dimensions[query.group]} · 占命中 {matched} 季{multi && '（可多选）'}</strong>
    {stats.groups.slice(0, expanded ? undefined : 3).map(([key, count]) => <div className="ins-group" key={key}>
      <span>{labels?.get(key) ?? key}</span><meter min={0} max={matched} value={count} /><span>{count} 季 · {+(100 * count / matched).toFixed(1)}%</span>
    </div>)}
    {stats.groups.length > 3 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : `展开全部 ${stats.groups.length} 组`}</button>}
  </section>
}

function RowSummary({ row, result }: { row: SeasonRow; result: InsightResult }) {
  const { watched, total, pending, aired, percent } = progressOf(row)
  const run = airingOf(row)
  const chips = [STATUS_LABEL[row.season.status], row.work.origin ? REGION_LABEL[row.work.origin] : '产地未知', TYPE_LABEL[mediaOf(row)],
    yearOf(row), run ? valueLabel('run', run) : '播出状态未知']
  const source = sourcesOf(row).map(key => sourceLabels[key]).join(' / ') || '来源未知'
  return <>
    <span>{chips.filter(Boolean).join(' · ')}</span>
    <span>已看 {watched} · 已播 {aired ?? '未知'} · 共 {total ?? '未知'} 集
      {result.query.pending && ` · 已播未看 ${pending ?? '未知'}`}
      {result.query.sort?.by === 'percent' && ` · 进度 ${percent == null ? '未知' : `${Math.round(percent)}%`}`}
    </span>
    {result.mode === 'list' && <span>{source}</span>}
  </>
}

function Recap({ row }: { row: SeasonRow }) {
  const [open, setOpen] = useState(false)
  const episodes = open ? safeEpisodes(row) : []
  return <details className="ins-more" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>仅查看完整看过的分集</summary>
    {open && (episodes.length ? episodes.map(ep => <p key={ep.no}>第 {ep.no} 集 · {ep.title}</p>) : <p>没有能按集号安全核对的分集资料。</p>)}
  </details>
}

export default function AssistantInsights({ result, rows, onChange, onAsk, onOpen, onMonth, onFeedback }: AssistantInsightsProps) {
  const index = useMemo(() => activeRows(rows), [rows])
  const valid = useMemo(() => validList(result, index), [result, index])
  const watch = valid && needsInsightEvidence(result)
  const evidence = useLive(async () => watch ? { stamp: result.ref.evidence, ok: await currentInsightEvidence(result, index) } : null,
    [watch, result.ref?.evidence, result.ref?.order, index])
  if (watch && evidence?.stamp !== result.ref.evidence) return <p className="insights" role="status">正在核对本地查询依据…</p>
  if (result.mode === 'clarify' || !valid || watch && !evidence?.ok) return <p className="insights" role="status">{result.mode === 'clarify' ? result.message : expiredInsight}</p>
  const { ids, selectedIds, query, mode, ref, page } = result
  const { start, end } = pageRange(result)
  const selected = new Set(selectedIds)
  const choosing = mode === 'draw' || mode === 'recommend'
  const conditions = insightConditions(query)
  const changeSelection = (ids: string[]) => onChange(chooseInsights(result, ids, index))
  const current = ids.slice(start, end)
  return <section className="insights" aria-label="本地查询结果">
    <p role="status" className="ins-lead">{result.message}</p>
    <Breakdown key={ref.at} result={result} index={index} />
    {ids.length > 0 && <>
      <div className="ins-between">
        <span aria-live="polite">共 {ids.length} 季 · 当前 {start + 1}–{end}</span>
        {mode !== 'recap' && <button type="button" onClick={() => changeSelection(selected.size === ids.length ? [] : ids)}>
          <ListChecks size={16} />{selected.size === ids.length ? '清空选择' : '全选结果'}
        </button>}
      </div>
      <ol className="ins-items" start={start + 1}>
        {current.map((id, i) => {
          const row = index.get(id)!, number = start + i + 1
          const explanation = result.explanations?.find(e => e.id === id)
          const title = insightTitle(row)
          return <li key={id} className={selected.has(id) ? 'ins-picked' : undefined}>
            <div className="ins-row">
              {mode !== 'recap' && <label className="ins-check">
                <span>{number}</span>
                <input type="checkbox" aria-label={`选择第 ${number} 项 ${title}`} checked={selected.has(id)} onChange={e =>
                  changeSelection(e.currentTarget.checked ? [...selectedIds, id] : selectedIds.filter(key => key !== id))} />
              </label>}
              <button className="ins-work" type="button" onClick={() => onOpen(row)}>
                {mode !== 'recap' && <Cover row={row} />}
                <span className="ins-copy"><strong>{title}</strong>{mode !== 'recap' && <RowSummary row={row} result={result} />}</span>
              </button>
            </div>
            {mode === 'recap' && <Recap row={row} />}
            {explanation && <div className="ins-why">
              <p>{explanation.reason}</p><small>{explanation.limit}</small>
              <details className="ins-more" open={mode === 'compare'}>
                <summary>{mode === 'compare' ? '比较依据' : '为什么选它'}</summary>
                <p>{explanation.facts.join(' · ')}</p>
                {choosing && <div className="ins-actions">
                  {row.season.status !== 'wish' && <button type="button" onClick={() => onAsk(`把第${number}项加入想看`)}>加入想看</button>}
                  <button type="button" onClick={() => onFeedback(row, '不感兴趣')}>不感兴趣</button>
                  <button type="button" onClick={() => onFeedback(row, '看过了')}>看过了</button>
                </div>}
                {choosing && <small>反馈仅影响推荐，不改观看记录。</small>}
              </details>
            </div>}
          </li>
        })}
      </ol>
      {(start > 0 || end < ids.length) && <nav aria-label="查询结果翻页" className="ins-between">
        <button type="button" disabled={!page} onClick={() => onChange(changeInsightPage(result, page - 1))}><ChevronLeft size={16} />上一页</button>
        <button type="button" disabled={end === ids.length} onClick={() => onChange(changeInsightPage(result, page + 1))}>下一页<ChevronRight size={16} /></button>
      </nav>}
    </>}
    <details className="ins-more ins-box">
      <summary>依据 · {ref.from} · 命中 {result.matched} 季</summary>
      <p>截至 {new Date(ref.at).toLocaleString('zh-CN')}，检查 {result.checked} 季，排除 {result.checked - result.matched - result.unknown} 季，条件未知 {result.unknown} 季。</p>
      {conditions.length > 0 && <p>{conditions.join('；')}</p>}
      <p>{result.sortReason}。</p>
      {result.notes.map(note => <p key={note}>{note}</p>)}
    </details>
    {!ids.length && result.notes.length > 0 && <p>{result.notes.at(-1)}</p>}
    {mode !== 'recap' && ids.length > 0 && <>
      <div className="ins-actions">
        {(selected.size > 0 || ids.length === 1) && <button type="button" className="ins-primary" onClick={() => onMonth(selected.size ? selectedIds : ids)}>
          预览加入月计划 · {selected.size || 1} 季
        </button>}
        {choosing && <button type="button" onClick={() => onAsk(mode === 'draw' ? '再抽一张' : '换一批')}><Shuffle size={16} />{mode === 'draw' ? '再抽一张' : '换一批'}</button>}
        {!result.exportPreview && <button type="button" onClick={() => onChange({ ...result, intent: undefined, exportPreview: true })}><Download size={16} />导出预览</button>}
      </div>
      {result.exportPreview && <ExportPreview key={ref.at} result={result} rows={rows} onChange={onChange} />}
      {mode === 'list' && <details className="ins-more"><summary>缩小范围或调整排序</summary>
        <div className="ins-actions">{['只保留10集以内的', '只看已完结的', '按总集数升序', '按年份降序'].map(text =>
          <button type="button" key={text} onClick={() => onAsk(text)}>{text}</button>)}</div>
      </details>}
    </>}
  </section>
}
