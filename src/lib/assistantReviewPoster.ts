import { reviewLabels, reviewMetrics, reviewRatio, type AssistantReviewReport, type ReviewBucket } from '@/lib/assistantReview'

export interface PosterOptions {
  hideTitles: boolean
  hideDates: boolean
  hideNotes: boolean
  note: string
}
export const privatePoster: PosterOptions = { hideTitles: true, hideDates: true, hideNotes: true, note: '' }

/** 绘图层只拿脱敏后的白名单，不读日志、请求原文、作品对象或 DOM。 */
export function posterData(report: AssistantReviewReport, options: PosterOptions) {
  const { current, selection, ranking, snapshot, matched, previous } = report
  const { hideTitles, hideDates, hideNotes } = options
  const labels = (list: ReviewBucket[]) => list.map(({ label, value }) => ({ label, value }))
  const comparison = selection.comparison === 'year' ? '同比' : '上期'
  const metrics = reviewMetrics(report)
  const item = metrics[0]
  const date = (range: { from: string; to: string }) => `${range.from} — ${range.to}`
  let note = hideNotes ? '' : options.note.trim().replace(/\s+/g, ' ').slice(0, 60)
  if (note && hideTitles) for (const { title } of ranking) if (title) note = note.replaceAll(title, '〔作品〕')
  if (note && hideDates) note = note.replace(/(?:\d{4}[-年./])?\d{1,2}[-月./]\d{1,2}[日号]?/g, '〔日期〕')
  return {
    title: reviewLabels[selection.key],
    period: hideDates ? '观看记录 · 已隐藏日期' : `${date(selection)} · ${selection.timeZone ?? '本地日期'}`,
    metrics: metrics.map(({ label, value, unit }) => ({ label, value, unit })),
    compare: item.diff == null ? `${comparison}数据不足，不推断变化` : `净推进 · 本期 ${item.after} 集 / ${comparison} ${item.before} 集`,
    comparedDates: hideDates || item.diff == null ? '' : `${date(matched.range)}  对比  ${date(previous.range)}`,
    trend: report.trend.map(({ label, value }, index) => ({ label: hideDates ? `第 ${index + 1} 段` : label, value })),
    week: labels(report.week), types: labels(report.types), regions: labels(report.regions),
    top: ranking.slice(0, 3).map(({ title, episodes }, i) => ({ label: hideTitles ? `作品 ${i + 1}` : title, value: episodes })),
    note, streak: report.streak, episodes: current.episodes,
    span: report.meanSpan == null ? '起止日证据不足' : `平均相隔 ${report.meanSpan} 天（${report.knownSpans} / ${current.finished} 季）`,
    dropped: `在库弃番快照  ${snapshot.dropped} / ${snapshot.known} 季 · ${reviewRatio(snapshot.dropped, snapshot.known)} · 缺失 ${snapshot.seasonCount - snapshot.known} 季`,
    source: `纳入 ${current.coverage.included} 条记录，含回收站 ${current.coverage.recycled} 条 · 未归期 ${current.coverage.partial} 条`,
  }
}
export type ReviewPoster = ReturnType<typeof posterData>

/** 按实际类别数排版。预览就是下载的画布，不另行截图或请求远程图片。 */
export function paintPoster(canvas: HTMLCanvasElement, data: ReviewPoster) {
  const { trend, types, regions, top, week } = data
  const height = (data.streak ? 1030 : 740) + [types, regions, top].reduce((sum, list) => sum + 65 + Math.max(1, list.length) * 46, 0) + (data.note ? 155 : 0)
  canvas.width = 1080
  canvas.height = Math.ceil(height * 1.5)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建图片')
  ctx.scale(1.5, 1.5)
  const green = '#087761', ink = '#133b34', muted = '#506b65', light = '#d8f1e9'
  function box(x: number, y: number, w: number, h: number, color: string, r = 12) {
    ctx!.fillStyle = color
    ctx!.beginPath()
    ctx!.roundRect(x, y, w, h, r)
    ctx!.fill()
  }
  function text(value: string, x: number, y: number, size = 21, color = ink, bold = false, width = 628, align: CanvasTextAlign = 'left') {
    ctx!.fillStyle = color
    ctx!.font = `${bold ? 700 : 500} ${size}px "Microsoft YaHei", "PingFang SC", sans-serif`
    ctx!.textAlign = align
    const chars = Array.from(value)
    while (chars.length && ctx!.measureText(chars.join('')).width > width) chars.pop()
    ctx!.fillText(chars.length < Array.from(value).length ? `${chars.join('')}…` : value, x, y, width)
  }
  box(0, 0, 720, height, '#f1f7f4', 0)
  box(0, 0, 720, 234, '#0c5146', 0)
  text('番账    /    观看记录', 44, 56, 20, light, true)
  text(data.title, 44, 125, 48, '#fff', true)
  text(data.period, 44, 169, 19, light)
  for (let i = 0; i < 5; i++) box(518 + i * 31, 120 - [34, 67, 48, 81, 60][i], 20, [34, 67, 48, 81, 60][i], i === 3 ? '#aaf6db' : '#4d9988', 6)
  box(30, 199, 660, 183, '#fff', 22)
  data.metrics.forEach(({ label, value, unit }, index) => {
    const x = 114 + index * 164
    text(label, x, 243, 19, muted, false, 147, 'center')
    text(`${value} ${unit}`, x, 294, value > 9999 ? 24 : 32, green, true, 145, 'center')
  })
  text(data.compare, 360, data.comparedDates ? 334 : 346, 20, muted, false, 615, 'center')
  text(data.comparedDates, 360, 362, 17, muted, false, 615, 'center')
  text('观看节奏', 44, 438, 27, ink, true)
  if (data.streak) {
    text(`最长连续 ${data.streak} 天`, 674, 438, 20, green, true, 270, 'right')
    text('按可靠观看日去重 · 各段观看天数', 44, 473, 19, muted)
    const max = Math.max(1, ...trend.map(t => t.value))
    const step = 620 / trend.length
    trend.forEach(({ value }, i) => {
      const x = 50 + (i + .5) * step
      const bar = Math.min(47, step * .58)
      const h = 111 * value / max
      box(x - bar / 2, 637 - h, bar, h || 3, h ? green : '#a5cac0', 7)
      text(String(value), x, 624 - h, 19, green, true, step - 4, 'center')
    })
    text(trend[0].label, 48, 671, 18, muted)
    if (trend.length > 1) text(trend.at(-1)!.label, 672, 671, 18, muted, false, 300, 'right')
    week.forEach((row, i) => {
      box(44 + i * 91, 695, 84, 76, '#fff', 10)
      text(row.label, 86 + i * 91, 725, 17, muted, false, 76, 'center')
      text(`${row.value} 天`, 86 + i * 91, 754, 18, green, true, 76, 'center')
    })
  } else {
    text('没有可靠的日精度观看记录，不计算连续天数。', 44, 477, 20, muted)
  }
  let y = data.streak ? 784 : 494
  function section(label: string, rows: ReviewBucket[]) {
    y += 48
    text(label, 44, y, 25, ink, true)
    y += 17
    if (!rows.length) { y += 46; text('没有可归入的净推进', 46, y - 10, 20, muted); return }
    for (const row of rows) {
      y += 46
      text(row.label, 46, y - 10, 21, ink, false, 288)
      box(360, y - 25, 187, 14, '#d5e6df', 7)
      box(360, y - 25, 187 * row.value / data.episodes, 14, green, 7)
      text(`${row.value} 集`, 674, y - 10, 20, green, true, 116, 'right')
    }
  }
  section('最投入作品 · 前三', top)
  section('类型 · 按净集数', types)
  section('产地 · 按净集数', regions)
  if (data.note) {
    box(36, y + 30, 648, 138, '#fff')
    text('个人备注', 54, y + 66, 19, green, true)
    const chars = Array.from(data.note)
    for (let i = 0; i < 2; i++) text(chars.slice(i * 30, i * 30 + 30).join(''), 54, y + 106 + i * 32, 19, ink, false, 608)
    y += 155
  }
  text(`看完跨度 · ${data.span}，非播放时长`, 44, y + 53, 20, ink)
  text(data.dropped, 44, y + 93, 20, ink)
  text(data.source, 44, y + 133, 19, muted)
  box(44, y + 161, 632, 1, '#b9d5ca', 0)
  text('番账     /     我的观看回顾', 44, y + 207, 19, green, true)
}
