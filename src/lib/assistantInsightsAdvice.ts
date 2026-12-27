import type { SeasonRow } from '@/types'
import { countOf, insightTitle, numeral } from '@/lib/assistantReferences'
import { normalized, recognizedTags, sourceLabels, valueLabel, type InsightQuery } from '@/lib/assistantInsightsFilters'
import type { Facts } from '@/lib/assistantInsightsFacts'
import { formatResumeTime, validResumePoint } from '@/lib/resume'
import { seasonNoOf } from '@/lib/series'
import { REGION_LABEL, STATUS_LABEL, TYPE_LABEL } from '@/types'

export type AdviceMode = 'recommend' | 'draw' | 'compare' | 'recap'
export interface Explanation { id: string; reason: string; limit: string; facts: string[] }

export function adviceMode(q: string): AdviceMode | undefined {
  if (/防剧透|无剧透|不剧透|别剧透|回顾.*(?:看过|剧情|部分)|看到哪|上次看.*哪|续看点|看过的部分|前情提要/.test(q) && !/推荐|比较|对比|抽/.test(q)) return 'recap'
  if (/对比|比较|哪个更|哪部更|二选一|选哪[个部]|哪个适合/.test(q)) return 'compare'
  if (/抽(?:一|两|几|个|卡|取|番|张|部|[0-9三四五])|随机(?:挑|选|来|给|推荐|抽)|再抽|帮我抽|抽$/.test(q)) return 'draw'
  if (/推荐|推[一两几0-9三四五]|挑[一两几0-9三四五个部]|挑选|看(?:点)?什么|看[哪啥]部|来[一两几0-9三四五]部|适合.*看|哪(?:一)?部适合(?:今晚|今夜|今天|现在)(?:呢|呀|啊)?$|换个类型|换一[组批部]|换个番|换一点|只从.+挑|类似|相似/.test(q)) return 'recommend'
}

export function requestedCount(q: string, mode: AdviceMode, old?: number) {
  const count = q.match(new RegExp(`(${numeral})(?:[个部张项]|季(?!度))`))
  return count && !q.slice(0, count.index).endsWith('第') ? countOf(count[1]) : old ?? (mode === 'draw' ? 1 : 2)
}

export function namedRows(q: string, rows: SeasonRow[]) {
  const quotes = [...q.matchAll(/《([^》]+)》|「([^」]+)」|“([^”]+)”/g)].map(m => m[1] || m[2] || m[3])
  const ordinal = q.match(new RegExp(`第(${numeral})季`))
  const found = rows.flatMap(row => {
    const { work: w, season: s } = row
    if (ordinal && (s.kind === 'extra' || seasonNoOf(s) !== countOf(ordinal[1]))) return []
    const names = [w.title, w.titleOriginal, ...w.aliases ?? [], s.entryTitle, s.sourceTitle, s.sourceSeriesTitle,
      ...s.sourceAliases ?? [], s.label && `${w.title}${s.label}`, insightTitle(row)]
      .filter((s): s is string => !!s).map(normalized).sort((a, b) => b.length - a.length)
    const name = names.find(name => name && (quotes.length ? quotes.includes(name) : q.includes(name)))
    return name ? [{ row, name, start: q.indexOf(name) }] : []
  })
  // 短标题是另一个已命中标题的子串时，不能据此多选一季。
  const longest = new Map<number, number>()
  for (const { start, name } of found) longest.set(start, Math.max(longest.get(start) ?? 0, name.length))
  return found.filter(({ start, name }) => longest.get(start) === name.length).sort((a, b) => a.start - b.start).map(m => m.row)
}

export function nextSeason(base: SeasonRow, rows: SeasonRow[], offset: number) {
  const no = seasonNoOf(base.season)
  if (!no || base.season.kind === 'extra' || no + offset < 1) return []
  return rows.filter(({ work, season }) => work.id === base.work.id && season.kind !== 'extra' && seasonNoOf(season) === no + offset)
}

export function recapText(row: SeasonRow) {
  const { season: s } = row
  const point = s.resume && validResumePoint(s.resume) ? s.resume : null
  const full = Math.min(s.watchedEps, point ? point.episode - 1 : Infinity, s.airedEps ?? Infinity, s.totalEps ?? Infinity)
  const at = point ? `续看点：第 ${point.episode} 集 ${formatResumeTime(point.seconds)}。` : ''
  if (!Number.isSafeInteger(full) || full <= 0) return `${at}还不能确认完整看过哪一集。请先核对进度，我不会推断剧情。`
  return `${at}仅回顾已确认看完的前 ${full} 集。没有可靠的分段剧情资料，只显示这部分的本地分集记录。`
}

/** 不把分集内容写入会话；只在用户展开时从当前行取已完整看完的条目。 */
export function safeEpisodes({ season: s }: SeasonRow) {
  const end = Math.min(s.watchedEps, s.resume?.episode != null ? s.resume.episode - 1 : Infinity, s.airedEps ?? Infinity, s.totalEps ?? Infinity)
  if (s.epNoNative || s.resume && !validResumePoint(s.resume) || !Number.isSafeInteger(end) || end < 1) return []
  const safe: { no: number; title: string }[] = []
  for (let i = 0; i < Math.min(end, s.episodes?.length ?? 0); i++) {
    const episode = s.episodes![i]
    if (episode.no !== i + 1) break
    if (episode.title) safe.push({ no: episode.no, title: episode.title })
  }
  return safe
}

export function excludedByFeedback(f: Facts, preferences: string[]) {
  return f.blocked || preferences.includes(`不感兴趣:${f.id}`) || preferences.includes(`看过了:${f.id}`)
}

function strengths(f: Facts, prefs: string[], query: InsightQuery) {
  const reasons: string[] = []
  const text = prefs.filter(p => !/不感兴趣|看过了|不推荐|别推|不喜欢|不要/.test(p)).map(normalized).join(' ')
  if (f.origin && (text.includes(REGION_LABEL[f.origin]) || text.includes(f.origin === 'cn' ? '国漫' : '日漫') && f.origin !== 'other')) reasons.push(`${REGION_LABEL[f.origin]}作品`)
  if (text.includes(TYPE_LABEL[f.type].split(' ')[0].toLowerCase()) || text.includes('短篇') && f.type === 'short') reasons.push(TYPE_LABEL[f.type])
  const tags = recognizedTags(text).filter(t => f.tags.includes(t))
  if (tags.length) reasons.push(tags.join('、'))
  if (text.includes('完结') && f.run === 'finished') reasons.push('已完结')
  if (text.includes('想看') && f.status === 'wish') reasons.push('想看')
  if (query.month && f.plan === 'yes' && text.includes('月计划')) reasons.push('月计划')
  return reasons
}

export function rankSuggestions(candidates: Facts[], preferences: string[], query: InsightQuery) {
  const scores = new Map(candidates.map(f => [f.id, strengths(f, preferences, query).length * 10 +
    (f.before === 'yes' ? 2 : f.before === 'no' ? -2 : 0) + Number(f.run === 'finished')]))
  candidates.sort((a, b) => scores.get(b.id)! - scores.get(a.id)!)
  const used = new Set<string>(), repeats: Facts[] = [], first: Facts[] = []
  for (const f of candidates) {
    if (used.has(f.series)) repeats.push(f)
    else { used.add(f.series); first.push(f) }
  }
  return first.concat(repeats)
}

export function explain(f: Facts, preferences: string[], query: InsightQuery, mode: AdviceMode): Explanation {
  const reasons = mode === 'draw' ? [] : strengths(f, preferences, query)
  const kind = valueLabel('type', f.type)
  const run = f.run ? valueLabel('run', f.run) : '播出状态未知'
  const order = f.before === 'yes' ? '正传前置已满足或为首季' : f.before === 'no' ? '前置季度未收录或未确认看完' : '前置关系未核实'
  const time = f.minutes == null ? '时长未知' : `按每集 ${query.estimate} 分钟估算，约 ${f.minutes} 分钟`
  const reason = mode === 'draw' ? `在符合条件的${query.rules.some(r => r.by === 'pool') ? '本地卡池' : '季度'}中随机抽取。` :
    reasons.length ? `符合偏好：${reasons.join('、')}。` : `${STATUS_LABEL[f.row.season.status]}中的${kind}，${f.tags.slice(0, 2).join('、') || run}。`
  const limit = f.before !== 'yes' ? order : f.minutes == null ? '时长未知，不能保证能看完' : '时长是本轮估算，不是片源实测'
  return { id: f.id, reason, limit, facts: ['已收录', kind, run, order, time,
    f.tags.length ? `题材（Bangumi 本地缓存）：${f.tags.join('、')}` : '题材与情绪未核实',
    f.source.length ? `来源：${f.source.map(key => sourceLabels[key]).join('、')}` : '来源未知'] }
}
