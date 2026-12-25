import { useState } from 'react'
import { reviewMetrics, reviewRatio, type AssistantReviewReport, type Comparison, type ReviewBucket } from '@/lib/assistantReview'

function Bars({ rows, total }: { rows: ReviewBucket[]; total: number }) {
  if (!total) return <p>没有可分组的净推进。</p>
  return <div className="ar-bars">{rows.map(({ label, value }, index) => <div key={index}>
    <span>{label}</span><i aria-hidden="true"><i style={{ width: `${value / total * 100}%` }} /></i>
    <b>{value} 集</b><small>{reviewRatio(value, total)}</small>
  </div>)}</div>
}

function Trend({ report }: { report: AssistantReviewReport }) {
  const { trend, week, current } = report
  const max = Math.max(1, ...trend.map(b => b.value))
  const points = trend.map(({ value }, i) => ({ x: trend.length === 1 ? 150 : 12 + 276 * i / (trend.length - 1), y: 83 - 56 * value / max, value }))
  const peak = Math.max(1, ...week.map(b => b.value))
  if (!current.activeDays) return <p>没有可确认的日精度观看记录，不计算连续天数。</p>
  return <>
    <div className="ar-row"><strong>观看节奏</strong><small>最长连续 {report.streak} 天</small></div>
    <div className="ar-chart">
      <small>各段观看天数 · 去重后合计 {current.activeDays} 天</small>
      <svg viewBox="0 0 300 94" role="img" aria-label={trend.map(b => `${b.label}：${b.value} 天`).join('；')}>
        {[27, 55, 83].map(y => <line key={y} x1="10" x2="290" y1={y} y2={y} />)}
        <polyline points={points.map(p => `${p.x},${p.y}`).join(' ')} />
        {points.map(({ x, y, value }, i) => <g key={i}><title>{trend[i].label} · {value} 天</title>
          <circle cx={x} cy={y} r="3.5" /><text x={x} y={y - 10} textAnchor="middle">{value}</text></g>)}
      </svg>
      <div className="ar-row"><small>{trend[0].label}</small>{trend.length > 1 && <small>{trend.at(-1)!.label}</small>}</div>
      <div className="ar-week">{week.map(({ label, value }) => <span key={label}>
        <small>{value}</small><i style={{ height: `${value / peak * 32}px` }} /><small>{label}</small>
      </span>)}</div>
    </div>
    <details><summary>查看节奏数据表</summary>
      <table><thead><tr><th>时段</th><th>观看天数</th></tr></thead>
        <tbody>{[...trend.map(item => ({ ...item, label: item.from === item.to ? item.from : `${item.from} 至 ${item.to}` })), ...week]
          .map(({ label, value }) => <tr key={label}><th>{label}</th><td>{value}</td></tr>)}</tbody>
      </table>
    </details>
  </>
}

export function ReviewComparison({ report, onChange }: { report: AssistantReviewReport; onChange: (value: Comparison) => void }) {
  const { previous, current, matched, selection } = report
  const metrics = reviewMetrics(report)
  const name = selection.comparison === 'year' ? '同比' : '上期'
  return <section>
    <div className="ar-row"><strong>同口径对比</strong>
      <select aria-label="对比时段" value={selection.comparison} onChange={e => onChange(e.target.value as Comparison)}>
        <option value="previous">上期对比</option><option value="year">去年同期</option>
      </select>
    </div>
    <p>本期　{matched.range.from} 至 {matched.range.to}<br />{name}　{previous.range.from} 至 {previous.range.to}</p>
    {matched !== current && <p>本期尚未结束，按截至今天的同期对比。月、年补记只计入完整覆盖的区间。</p>}
    <table><thead><tr><th>指标</th><th>本期</th><th>{name}</th><th>相差</th></tr></thead>
      <tbody>{metrics.map(({ label, key, unit, before, after, diff }) => <tr key={key}>
        <th>{label} · {unit}</th><td>{after ?? '—'}</td><td>{before ?? '—'}</td><td>{diff === null ? '—' : `${diff > 0 ? '+' : ''}${diff}`}</td>
      </tr>)}</tbody>
    </table>
    {metrics.some(m => m.diff === null) && <p>{name}数据不足的项标为「—」，不把缺少记录当作零。</p>}
  </section>
}

export function ReviewCharts({ report }: { report: AssistantReviewReport }) {
  const { current, ranking, snapshot } = report
  const [count, setCount] = useState(3)
  return <>
    <section><Trend report={report} /></section>
    {ranking.length > 0 && <section>
      <div className="ar-row"><strong>最投入作品</strong><small>占 {current.episodes} 集净推进</small></div>
      <Bars rows={ranking.slice(0, count).map(({ title, episodes }) => ({ label: title, value: episodes }))} total={current.episodes} />
      {ranking.length > count && <button type="button" className="ar-more" onClick={() => setCount(count + 10)}>再看 {Math.min(10, ranking.length - count)} 部</button>}
    </section>}
    <section>
      <div className="ar-row"><strong>类型与产地</strong><small>分母 {current.episodes} 集，含未知</small></div>
      <Bars rows={report.types} total={current.episodes} />
      {!!current.episodes && <><p>产地</p><Bars rows={report.regions} total={current.episodes} /></>}
    </section>
    <details>
      <summary>从开始到看完 · {report.meanSpan === null ? '跨度未知' : `平均相隔 ${report.meanSpan} 天`}</summary>
      <p>按季度起止日期的日历差，同日为 0 天。{report.knownSpans} / {current.finished} 季可确认，缺失 {current.finished - report.knownSpans} 季。没有实际播放分钟记录。</p>
      {!!report.durations.length && <table><thead><tr><th>完成季度</th><th>日历跨度</th></tr></thead>
        <tbody>{report.durations.map(({ title, label, days }, i) => <tr key={i}><th>{title} · {label}</th><td>{days === null ? '未知' : `${days} 天`}</td></tr>)}</tbody>
      </table>}
    </details>
    <details>
      <summary>收藏与弃番 · 当前快照</summary>
      <p>截至 {snapshot.asOf}，在库 {snapshot.workCount} 部作品、{snapshot.seasonCount} 季。已标记弃番 {snapshot.dropped} / {snapshot.known} 季（{reviewRatio(snapshot.dropped, snapshot.known)}），状态缺失 {snapshot.seasonCount - snapshot.known} 季。没有完整状态变更日志，不能推断期间主动弃番次数或趋势。</p>
      <strong>30 天未打开的收藏</strong>
      <p>{snapshot.unknownOpen === snapshot.workCount ? '缺少打开记录，无法判断。' : `${snapshot.unopened.length} 部，缺少打开记录 ${snapshot.unknownOpen} 部。${snapshot.unopened.join('、')}`}</p>
      {!!snapshot.unwatched.length && <p>另有 {snapshot.unwatched.length} 部最后一笔观看推进已满 30 天，不代表没打开：{snapshot.unwatched.join('、')}。</p>}
    </details>
  </>
}
