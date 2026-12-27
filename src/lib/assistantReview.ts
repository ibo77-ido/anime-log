import { REGION_LABEL, TYPE_LABEL, type Work } from '@/types'
import { seasonProgressType } from '@/lib/runstate'
import { daysApart, reviewRange, reviewWindow, shiftDay, shiftMonth, type ReviewKey, type ReviewRange, type ReviewSource } from '@/lib/review'
import { parseWatchDate, toInputValue, watchDayKey } from '@/lib/watchdate'

/** 只接个人回顾；剧情复述、批量操作、排期和普通番库筛选仍交给各自入口。 */
export function isReviewRequest(text: string): boolean {
  const q = text.normalize('NFKC').replace(/\s/g, '')
  if (/剧情|故事梗概|剧透|前情|看过的部分|补记|改日期|更正|(?:别|不用|不要|取消)(?:生成|展示|看)?(?:我的)?(?:观看|年度|个人)?(?:回顾|报告|总结)/.test(q)) return false
  if (/(?:周历|排期|月计划|安排|订阅|提醒|日报推送|周报推送|哪天播|番库体检)/.test(q)) return false
  if (/(?:观看|追番|看番|观影|个人|年度|年终|年末|本周|本月|今年|月度|每周|周度|自选|区间)(?:记录|数据)?(?:回顾|复盘|总结|报告|统计|长图)|观看节奏|净(?:推进|集数)|弃番(?:比例|率|比率|占比)|最长连续(?:观看|有记录|记录|看番)|长时间未打开的收藏|最投入的?作品|从开始到看完|看完用了多久/.test(q)) return true
  const period = /(?:[本这上下]个?[周月]|[今去明]年|[昨今前]天|\d{4}[-年/]|\d{1,2}月|(?:近|过去)\d+天|同比|环比|年度|自选)/.test(q)
  if (period && /(?:回顾|复盘|年报|月报|周报|看(?:了|过|完|的|多少|几集|哪些|什么)|新收录|记录天数|产地分布|类型分布|完成(?:了)?几季)/.test(q)) return true
  return /^(?:请|帮我|给我|看看|查看|打开|生成|导出|来一份|我的|个人|观看|追番|看番|记录|分享|做个)*(?:[周年月]?回顾|年报|月报|周报|年度总结|类型分布|产地分布)(?:长图|图片|报告|对比|一下|吧|[?。!])*$/.test(q)
}

export type ReviewMode = ReviewKey | 'custom'
export type Comparison = 'previous' | 'year'
export interface ReviewSelection extends ReviewRange {
  key: ReviewMode
  comparison: Comparison
  timeZone?: string
}
export const reviewLabels = { week: '周回顾', month: '月回顾', year: '年度总结', custom: '区间回顾' }
export const reviewZones: Record<string, string> = {
  北京: 'Asia/Shanghai', 上海: 'Asia/Shanghai', 洛杉矶: 'America/Los_Angeles', 美西: 'America/Los_Angeles',
  纽约: 'America/New_York', 美东: 'America/New_York', 伦敦: 'Europe/London', 东京: 'Asia/Tokyo',
  香港: 'Asia/Hong_Kong', 台北: 'Asia/Taipei', 悉尼: 'Australia/Sydney', 巴黎: 'Europe/Paris', UTC: 'UTC',
}

function requestedZone(text: string) {
  const zone = text.match(/[A-Za-z_]+(?:\/[A-Za-z_+\d-]+)+|(?:UTC|GMT)[+-]\d{1,2}(?::?\d\d)?/i)?.[0]
  if (zone) return zone.replace(/^(?:UTC|GMT)([+-])(\d{1,2})(?::?(\d\d))?$/i, (_, sign, hours, mins) => `${sign}${hours.padStart(2, '0')}:${mins ?? '00'}`)
  return Object.entries(reviewZones).find(([name]) => text.toUpperCase().includes(name))?.[1]
}

export function validReviewRange(range: ReviewRange): boolean {
  return [range.from, range.to].every(v => /^\d{4}-\d\d-\d\d$/.test(v) && parseWatchDate(v)?.precision === 'day') && range.from <= range.to
}

/** 只把明确的时间表达式预填进可编辑控件。缺一端或无效日期留空，不能默默变成本月。 */
export function parseReviewRequest(request: string, now = new Date()): ReviewSelection {
  const text = request.normalize('NFKC')
  const timeZone = requestedZone(text)
  let today: string
  try { today = watchDayKey(timeZone)(now.getTime()) } catch { today = watchDayKey()(now.getTime()) }
  const q = text.replace(/\s+/g, '')
  const comparison = /同比|去年同期|上年同期/.test(q) ? 'year' : 'previous'
  const make = (key: ReviewMode, range: ReviewRange): ReviewSelection => ({ key, ...range, timeZone, comparison })
  const custom = (from: string, to: string) => make('custom', { from, to })
  const dates = [...q.matchAll(/(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?)/g)]
  if (dates.length) {
    const parse = (token: string, year: string) => {
      const wd = parseWatchDate(/^\d{1,2}月/.test(token) ? `${year}年${token}` : token)
      return wd?.precision === 'day' ? toInputValue(wd) : ''
    }
    const first = parse(dates[0][0], today.slice(0, 4))
    if (dates.length > 1) return custom(first, parse(dates[1][0], first.slice(0, 4)))
    const tail = q.slice(dates[0].index! + dates[0][0].length)
    if (/^(?:至|到|~|—|-)/.test(tail)) {
      const last = tail.match(/^(?:至|到|~|—|-)(\d{1,2})[日号]/)
      return custom(first, last ? `${first.slice(0, 8)}${last[1].padStart(2, '0')}` : /今天|现在|今$/.test(tail) ? today : '')
    }
    return custom(first, first)
  }
  const recent = q.match(/(?:最?近|过去)(\d{1,5})天/)
  if (recent) return custom(shiftDay(today, 1 - Number(recent[1])), today)
  const day = q.match(/今天|昨天|前天/)?.[0]
  if (day) {
    const value = shiftDay(today, -['今天', '昨天', '前天'].indexOf(day))
    return custom(value, value)
  }
  if (/上个?周|上个?星期|本周|这周|周报|周度|周回顾|这星期/.test(q)) return make('week', reviewRange('week', shiftDay(today, /上个?(?:周|星期)/.test(q) ? -7 : 0)))
  const month = q.match(/(\d{4})[年\-/](\d{1,2})月?|(?:(今年|去年))?(\d{1,2})月/)
  if (month) {
    const year = month[1] ?? String(Number(today.slice(0, 4)) - Number(month[3] === '去年'))
    const value = `${year}-${(month[2] ?? month[4]).padStart(2, '0')}-01`
    return parseWatchDate(value) ? make('month', reviewRange('month', value)) : custom('', '')
  }
  if (/上个?月/.test(q)) return make('month', reviewRange('month', shiftMonth(today, -1)))
  const year = q.match(/(?:^|\D)(\d{4})(?:年|年度|年报|回顾|总结|$)/)?.[1]
  if (year || /今年|去年(?!同期)|年度|年报|年终|年末|全年|年回顾/.test(q) && !/(?:本|这)个?月/.test(q)) {
    const value = year ? `${year}-01-01` : shiftMonth(today, /去年(?!同期)/.test(q) ? -12 : 0)
    return parseWatchDate(value) ? make('year', reviewRange('year', value)) : custom('', '')
  }
  const range = reviewRange('month', today)
  return /自选|自定义/.test(q) ? custom(range.from, today) : make('month', range)
}

export function comparisonRange(s: ReviewSelection): ReviewRange {
  if (s.comparison === 'year') {
    const from = shiftMonth(s.from, -12)
    return s.key === 'month' || s.key === 'year' ? reviewRange(s.key, from) : { from, to: shiftMonth(s.to, -12) }
  }
  if (s.key === 'month' || s.key === 'year') return reviewRange(s.key, shiftMonth(s.from, -1))
  return { from: shiftDay(s.from, -(daysApart(s.from, s.to) + 1)), to: shiftDay(s.from, -1) }
}

export interface ReviewBucket { label: string; value: number }
export interface ReviewInterval extends ReviewBucket { from: string; to: string }
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
function rhythm(selection: ReviewSelection, days: Set<string>) {
  const { key, from, to } = selection
  const length = daysApart(from, to) + 1
  const step = key === 'month' ? 7 : Math.ceil(length / 12)
  const trend: ReviewInterval[] = []
  for (let start = from; start <= to;) {
    const next = key === 'year' ? shiftMonth(start, 1) : shiftDay(start, step)
    const end = next > to ? to : shiftDay(next, -1)
    const label = key === 'year' ? `${Number(start.slice(5, 7))} 月` : start === end ? start.slice(5) : `${start.slice(5)} – ${end.slice(5)}`
    trend.push({ from: start, to: end, label, value: 0 })
    start = next
  }
  const week = weekdays.map(label => ({ label, value: 0 }))
  let streak = 0, run = 0, last = ''
  for (const day of [...days].sort()) {
    const index = key === 'year' ? Number(day.slice(5, 7)) - 1 : Math.floor(daysApart(from, day) / step)
    trend[index].value++
    week[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7].value++
    run = last && shiftDay(last, 1) === day ? run + 1 : 1
    streak = Math.max(run, streak)
    last = day
  }
  return { trend, week, streak }
}

function categories(source: ReviewSource, perSeason: Map<string, number>) {
  const types = new Map<string, number>(), regions = new Map<string, number>()
  const add = (map: Map<string, number>, key: string | undefined, n: number) => map.set(key || '未知', (map.get(key || '未知') ?? 0) + n)
  for (const [id, n] of perSeason) {
    const season = source.bySeason.get(id)
    const work = season && source.byWork.get(season.workId)
    const type = season?.mediaType ?? work?.type
    add(types, season && type ? TYPE_LABEL[seasonProgressType(type, season)] : undefined, n)
    add(regions, work?.origin ? REGION_LABEL[work.origin] : undefined, n)
  }
  const list = (map: Map<string, number>) => [...map].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value)
  return { types: list(types), regions: list(regions) }
}

/** 只看当前在库状态。作品打开事件不是 updatedAt，也不是观看日期。 */
function snapshot(source: ReviewSource, asOf: string) {
  const works = [...source.byWork.values()].filter(w => w.deletedAt == null)
  const active = new Set(works.map(w => w.id))
  const seasons = [...source.bySeason.values()].filter(s => active.has(s.workId))
  const known = seasons.filter(s => ['wish', 'watching', 'done', 'dropped'].includes(s.status))
  const dropped = known.filter(s => s.status === 'dropped').length
  const old = shiftDay(asOf, -30)
  const unopened: string[] = [], unwatched: string[] = []
  const lastRecord = new Map<string, string>()
  for (const { log, to } of source.records) {
    const id = source.bySeason.get(log.seasonId)?.workId
    if (id && log.toEp > log.fromEp && to > (lastRecord.get(id) ?? '')) lastRecord.set(id, to)
  }
  let unknownOpen = 0
  for (const work of works) {
    // 旧库没有此字段。只允许可证实的作品打开时间，不能用资料刷新时间替代。
    const opened = (work as Work & { lastOpenedAt?: number }).lastOpenedAt
    if (!opened || !Number.isFinite(opened) || source.day(opened) > asOf) unknownOpen++
    else if (source.day(opened) <= old) unopened.push(work.title)
    const last = lastRecord.get(work.id)
    if (last && last <= old) unwatched.push(work.title)
  }
  return { asOf, workCount: works.length, seasonCount: seasons.length, dropped, known: known.length,
    unknownOpen, unopened, unwatched, recycled: source.byWork.size - works.length }
}

export function reviewRatio(value: number, denominator: number) {
  return denominator ? `${Math.round(value / denominator * 1000) / 10}%` : '暂无比例'
}

/** 只索引本次回顾已读取的主标题，不把标题清单放进报告或长图。 */
function createTitleMasker(works: Iterable<Work>) {
  const titles = new Set<string>()
  for (const { title } of works) if (title) titles.add(title.trim().replace(/\s+/g, ' '))
  return (note: string) => {
    // 备注最多 60 字，逐处优先匹配长标题，不重复替换已生成的占位符。
    let masked = ''
    while (note) {
      let length = note.length
      while (length && !titles.has(note.slice(0, length))) length--
      masked += length ? '〔作品〕' : note[0]
      note = note.slice(length || 1)
    }
    return masked
  }
}

export function analyzeReview(source: ReviewSource, selection: ReviewSelection, now = new Date()) {
  const current = reviewWindow(source, selection)
  const asOf = source.day(now.getTime())
  const base = comparisonRange(selection)
  // 原生卡片保留整个日历周期（含月/年补记）。未结束时另取两段同期，不拿半个月比整月。
  const open = selection.from <= asOf && asOf < selection.to
  const matched = open ? reviewWindow(source, { from: selection.from, to: asOf }) : current
  const cutoff = selection.comparison === 'year' || selection.key === 'year' ? shiftMonth(asOf, -12)
    : selection.key === 'month' ? shiftMonth(asOf, -1) : shiftDay(base.from, daysApart(selection.from, asOf))
  const previous = reviewWindow(source, open && cutoff < base.to ? { from: base.from, to: cutoff } : base)
  const durations = current.completed.map(season => {
    const start = source.seasonDay(season.id, season.startedAt)
    const finish = source.seasonDay(season.id, season.finishedAt)
    const days = start && finish && finish >= start ? daysApart(start, finish) : null
    return { title: source.byWork.get(season.workId)?.title ?? '已移除的作品', label: season.label, days }
  })
  const totals = durations.flatMap(d => d.days === null ? [] : [d.days])
  const meanSpan = totals.length ? Math.round(totals.reduce((sum, n) => sum + n, 0) / totals.length * 10) / 10 : null
  const ranking = [...current.perWork].sort((a, b) => b[1] - a[1]).map(([id, episodes]) => ({
    title: source.byWork.get(id)?.title ?? '已移除的作品', episodes,
  }))
  const calendar = rhythm(selection, current.days)
  // 完整年/月仍显示完整区间；趋势不把未来的时段绘制成已经观测到的零。
  if (open) calendar.trend = calendar.trend.filter(item => item.from <= asOf || item.value > 0)
  const peak = Math.max(...calendar.trend.map(b => b.value))
  const peaks = calendar.trend.filter(b => peak > 0 && b.value === peak).map(b => b.label)
  return { selection, current, matched, previous, ranking, durations, meanSpan, knownSpans: totals.length, peaks,
    maskNoteTitles: createTitleMasker(source.byWork.values()), snapshot: snapshot(source, asOf), ...calendar, ...categories(source, current.perSeason) }
}
export type AssistantReviewReport = ReturnType<typeof analyzeReview>

export function reviewMetrics(report: AssistantReviewReport) {
  const { current, matched, previous } = report
  const fields = [
    ['episodes', '净推进', '集'], ['finished', '完成季度', '季'], ['added', '新收录', '部'], ['activeDays', '观看天数', '天'],
  ] as const
  return fields.map(([key, label, unit]) => {
    // 零条日志不代表看了 0 集；也不能据空的历史快照推断从未完成/收录。
    const hasEvidence = (period: typeof current) => key === 'finished' || key === 'added' ? period[key] > 0
      : key === 'activeDays' ? !!period.days.size : period.coverage.included > 0
    const value = current[key]
    const before = hasEvidence(previous) ? previous[key] : null
    const after = hasEvidence(matched) ? matched[key] : null
    const diff = before !== null && after !== null ? after - before : null
    return { key, label, unit, value, before, after, diff }
  })
}

export function zoneLabel(timeZone?: string) {
  return timeZone || `本地日期 · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`
}
