import { beijingDate, dateInWeek, shiftDate, weekdayOf } from '@/lib/updateCalendar'
import { plannerKinds, type PlannerKind, type PlannerLibrary, type PlannerRules } from './assistantPlannerData'
import type { Weekday } from '@/types'

const weekdays = '一二三四五六日'
const number = String.raw`(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百半]+)`
function amount(s: string): number {
  if (s === '半') return 0.5
  if (/^\d/.test(s)) return Number(s)
  for (const [unit, scale] of [['百', 100], ['十', 10]] as const) {
    if (s.includes(unit)) {
      const [left, right] = s.split(unit)
      return (left ? amount(left) : 1) * scale + (right ? amount(right) : 0)
    }
  }
  return Number([...s].map(c => '零一二三四五六七八九'.indexOf(c.replace('两', '二'))).join(''))
}

export function wantsCapacity(text: string) {
  return /看完.{0,8}(?:多长|多久|多少|几小时)|(?:按平时|按我的|这[个些]|本月|时间|分钟|小时).{0,15}(?:能看|能排|可以看|可安排)(?:几|多少)|(?:容量|时长|时间|节奏)估算|估算.{0,6}(?:容量|时长|时间|节奏)|按我的时间估算/.test(text)
}

export function isPlannerRequest(text: string): boolean {
  const s = normalize(text.trim())
  if (!s || /提醒|催看|订阅|定时|例如|举例|假如|不要安排|不用安排|取消安排|别安排了/.test(s)) return false
  if (/^(?:记录|记一下|记上|看过)|(?:看了|已看|看到第|记到第)\d+集|(?:加入|移出|添加到).{0,5}月计划/.test(s) && !/安排|重排/.test(s)) return false
  if (wantsCapacity(s)) return true
  if (/^(?:按|一集|每集|一部|每部|估计|估算).{1,6}(?:分钟|小时)(?:算|估|来算|估算|试试|一集|每集)?$/.test(s) ||
    /^(?:一口气看完|想(?:一口气看完|跟到最新)|取消估算|恢复全部|取消排除|取消优先|优先看国产|换一批安排)/.test(s)) return true
  if (/^(?:换一组|按刚才条件|国产优先|本月计划优先|优先(?:补)?月计划|优先今日更新|换换口味|保留原安排|放弃修改)/.test(s)) return true
  if (/重排|周计划|周末计划|安排草稿|观看安排|(?:追番|补番|观看)计划|(?:保存|恢复|放弃|清除|删除).{0,4}(?:安排|草稿)/.test(s)) return true
  if (/帮我排|给我排|怎么排|试排|排一下|安排|规划.{0,8}(?:追番|补番|观看|周|月|天)|(?:本月|月计划)优先/.test(s)) return true
  if (/^(?:改为|改成|换成|改到|只排|只安排)(?:这周|下周|下个?月|本月|周末|今天|明天|周[一二三四五六日天]|\d+月)/.test(s)) return true
  if (/(?:每集|一集按|每部|短篇|电影|番外|每天|平日|工作日|周末).{0,8}(?:分钟|小时)/.test(s) ||
    /^(?:每天|改成|改为|只有|按|预算)?[\d.一二三四五六七八九十两半]+(?:个)?(?:分钟|小时)(?:估算|一集|每集)?$/.test(s)) return true
  return /今晚|今[天日]|明[晚天]|后天|周|日|月|平日|工作日|每天|\d[/-]\d/.test(s) &&
    /空着|留空|不看|只留|只看|锁定|解锁|不动|保留|休息|看什么|优先月计划|分钟|小时/.test(s)
}

export function validPlannerDate(date: string) {
  return /^(?:19|20|21|22)\d\d-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && shiftDate(date, 0) === date
}

export function plannerDates(start: string, end: string) {
  if (!validPlannerDate(start) || !validPlannerDate(end) || start > end) throw new Error('请核对起止日期，结束日不能早于开始日。')
  const count = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
  if (count > 366) throw new Error('一次最多试排 366 天，请缩短日期区间。')
  return Array.from({ length: count }, (_, i) => shiftDate(start, i))
}
const iso = String.raw`(?<![\d.])(?:\d{4}[年/.-])?\d{1,2}[月/.-]\d{1,2}(?:日|号)?(?!\d|小时|分钟|[.-]\d{2}(?!\d))`
const dayName = '(?:下下|下|本|这)?周[一二三四五六日天]'
const single = `(?:${iso}|${dayName}|今天|今晚|今日|明天|明晚|大后天|后天|\\d{1,2}[号日])`
const span = new RegExp(`(${single})(?:起)?(?:到|至|~|～|—|–|-|→)(${single}|\\d{1,2}(?!\\d))`)
const pad = (n: number) => String(n).padStart(2, '0')
function resolveDay(token: string, today: string, after?: string) {
  if (/^[今明后大]/.test(token)) return shiftDate(today, '今明后大'.indexOf(token[0]))
  if (token.includes('周')) {
    const weekday = (weekdays.indexOf(token.slice(-1).replace('天', '日')) + 1) as Weekday
    const base = token.startsWith('周') ? after ?? today : today
    const date = dateInWeek(base, weekday)
    return shiftDate(date, token.startsWith('下下') ? 14 : token.startsWith('下') || (token.startsWith('周') && date < base) ? 7 : 0)
  }
  const parts = token.match(/\d+/g)!.map(Number)
  const [y, m] = (after ?? today).split('-').map(Number)
  const day = parts.pop()!
  const month = parts.pop() ?? m
  const year = parts.pop() ?? y
  const date = `${year}-${pad(month)}-${pad(day)}`
  if (after && date < after && month < m && !/^\d{4}/.test(token)) return `${y + 1}-${date.slice(5)}`
  return date
}

function windowFor(text: string, previous: string[], today: string) {
  const range = text.match(span)
  if (range) {
    const start = resolveDay(range[1], today)
    return { dates: plannerDates(start, resolveDay(range[2], today, start)), body: text.replace(range[0], '') }
  }
  const month = text.match(/(?:[这本下]个?月(?!计划|清单)|整(?:个)?月|(?:\d{4}年)?\d{1,2}月(?!\d|计划))/)
  if (month) {
    const [year, m] = today.split('-').map(Number)
    const value = month[0].match(/\d+/g)?.map(Number) ?? []
    const n = value.pop() ?? m + Number(month[0].startsWith('下'))
    if (n < 1 || n > 12 && !month[0].startsWith('下')) throw new Error('请核对月份。')
    const start = beijingDate(Date.UTC(value.pop() ?? year, n - 1, 1))
    return { dates: plannerDates(start, shiftDate(shiftDate(start, 32).slice(0, 8) + '01', -1)), body: text.replace(month[0], '') }
  }
  const week = text.match(/(下下|下|本|这)周(?![末一二三四五六日天])/)
  if (week) {
    const start = shiftDate(dateInWeek(today, 1), (week[1].match(/下/g)?.length ?? 0) * 7)
    return { dates: plannerDates(start, shiftDate(start, 6)), body: text.replace(week[0], '') }
  }
  const rolling = text.match(new RegExp(`(${number})(?:个)?(天|周)(?![末一二三四五六日天])`))
  if (rolling && !/周[一二三四五六日天]天/.test(text) && !(/周末/.test(text) && rolling[2] === '天' && amount(rolling[1]) === 2)) {
    const days = amount(rolling[1]) * (rolling[2] === '周' ? 7 : 1)
    if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error('请给 1 到 366 天的范围。')
    const anchor = text.match(new RegExp(`(${single})(?:起|开始)`))
    const start = anchor ? resolveDay(anchor[1], today) : today
    if (!validPlannerDate(start)) throw new Error('请核对起始日期。')
    return { dates: plannerDates(start, shiftDate(start, days - 1)), body: text.replace(rolling[0], '').replace(anchor?.[0] ?? '', '') }
  }
  const weekend = text.match(/(下下|下|本|这)?周末/)
  const dates = [...text.matchAll(new RegExp(single, 'g'))].map(m => resolveDay(m[0], today))
  const replace = new RegExp(`(?:改为|改成|换成|只排|只安排|重新安排|改到|重新规划)(?:${single}|(?:下|本|这)?周末)`).test(text)
  if (previous.length && !replace) return { dates: previous, body: text }
  if (weekend && !/平日|工作日/.test(text)) {
    const sat = shiftDate(dateInWeek(today, 6), 7 * (weekend[1]?.match(/下/g)?.length ?? 0))
    dates.push(sat, shiftDate(sat, 1))
  }
  if (dates.some(d => !validPlannerDate(d))) throw new Error('日期不存在，请核对后再试。')
  if (dates.length) return { dates: [...new Set(dates)].sort(), body: text }
  if (previous.length) return { dates: previous, body: text }
  return { dates: plannerDates(today, shiftDate(today, /一晚|只有.{1,5}(?:分钟|小时)/.test(text) ? 0 : 6)), body: text }
}
export interface DayPatch { budget?: number; limit?: number | null; rest?: boolean; locked?: boolean }
const timePattern = new RegExp(`(${number})(?:个)?(小时|分钟|分(?!钟))(半)?`, 'g')
function minutes(text: string) {
  const times = [...text.matchAll(timePattern)]
  if (!times.length) return
  const total = times.reduce((sum, [, n, unit, half]) => sum + amount(n) * (unit === '小时' ? 60 : 1) + (half ? 30 : 0), 0)
  if (!Number.isInteger(total) || total < 0 || total > 1440 || times.length > 2 || (times.length === 2 &&
    (times[0][2] !== '小时' || times[1][2] === '小时')) || /(?:负|[-−])(?:\d+|[一二三四五六七八九十两半]+)(?:分钟|小时)/.test(text)) {
    throw new Error('时间请用 0～1440 的整分钟数，同一天只给一个预算。')
  }
  return total
}
const kindNames: [PlannerKind, RegExp][] = [
  ['movie', /电影|剧场版|每部/], ['short', /短篇|泡面番|短番/], ['extra', /番外|特别篇|ova/i], ['series', /剧集|正片|普通番|TV/i],
]
function updateRules(text: string, rules: PlannerRules, library: PlannerLibrary) {
  if (/只(?:排|看|选|安排).{0,4}(?:月计划|本月清单)/.test(text)) rules.onlyPlan = true
  if (/不限月计划|不只排月计划/.test(text)) rules.onlyPlan = false
  if (/(?:优先|先看|先补).{0,5}(?:月计划|本月清单)|月计划优先/.test(text)) rules.priority = 'month'
  if (/(?:优先|先看).{0,4}更新|更新优先/.test(text)) rules.priority = 'updates'
  if (/一口气|一次看完/.test(text)) rules.priority = 'finish'
  if (/(跟|追)到?最新/.test(text)) rules.priority = 'latest'
  if (/换换口味|轮流|多样/.test(text)) rules.priority = 'variety'
  if (/最近观看|取消优先/.test(text)) rules.priority = 'recent'
  if (/(国产|国漫)优先|优先(看)?(国产|国漫)/.test(text)) rules.origin = 'cn'
  if (/(日番|日本)优先|优先(看)?(日番|日本)/.test(text)) rules.origin = 'jp'
  if (/不限产地|取消优先/.test(text)) rules.origin = null
  const max = text.match(new RegExp(`(?:超过|多于|不超过|至多|最多)(${number})集(?:的)?(?:季|番|先?不排|先?不看|以下|以内)?`))
  if (max && /超过|多于|的番|的季/.test(text)) rules.maxTotal = amount(max[1])
  if (/取消集数限制|不限总集数/.test(text)) rules.maxTotal = null
  if (/换一[批组]|换个组合/.test(text)) rules.rotation++
  if (/取消排除|恢复全部/.test(text)) { rules.excluded = []; rules.omitted = [] }
  if (/排除|跳过|不要排|先?不排|不想看|不要看|别排|去掉|不看/.test(text) && !max) {
    const ids = library.candidates.filter(c => text.includes(c.row.work.title) || text.includes(c.title)).map(c => c.id)
    if (ids.length) rules.excluded = [...new Set([...rules.excluded, ...ids])]
    else for (const [kind, pattern] of kindNames) {
      if (pattern.test(text) && !rules.omitted.includes(kind)) rules.omitted.push(kind)
    }
  }
}
function targets(text: string, dates: string[], today: string) {
  const days = [...text.matchAll(new RegExp(`${single}|(?:下下|下|本|这)?周末|平日|工作日`, 'g'))].map(m => m[0])
  if (!days.length) return dates
  return dates.filter(date => days.some(token => {
    if (/平日|工作日/.test(token)) return weekdayOf(date) <= 5
    if (token === '周末') return weekdayOf(date) >= 6
    if (token.endsWith('周末')) return weekdayOf(date) >= 6 && dateInWeek(date, 6) === resolveDay(token.replace('末', '六'), today)
    if (token.startsWith('周')) return weekdayOf(date) === weekdays.indexOf(token[1].replace('天', '日')) + 1
    if (/^\d+[号日]$/.test(token)) return Number(date.slice(-2)) === parseInt(token)
    return date === resolveDay(token, today)
  }))
}

function dayPatch(text: string, skipTime: boolean): DayPatch {
  const patch: DayPatch = {}
  const budget = !skipTime ? minutes(text) : undefined
  if (budget != null) { patch.budget = budget; patch.rest = !budget }
  const limit = text.match(new RegExp(`(?:只(?:留|看|排|要|安排)?|至多|最多|限|每天|改为|改成|留)(${number})集(?!的|按|估)`))
  if (limit && !/超过|每集|一集(?:按|约|估)/.test(text)) {
    const n = amount(limit[1])
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('请给出整数集数。')
    patch.limit = n
    patch.rest = !n
  }
  if (/不限集|取消上限/.test(text)) patch.limit = null
  if (/留空|空着|空出|休息|不安排|暂停|不看了?$|不排了?$/.test(text)) patch.rest = true
  if (/恢复安排|取消休息|照常|恢复观看/.test(text)) patch.rest = false
  if (/解锁|取消(?:锁定|固定)|解除(?:锁定|固定)/.test(text)) patch.locked = false
  else if (/锁住|锁定|固定|保留|别动|不动|不改|保持原样/.test(text) && !/其[他余]|剩余|已锁定|锁定日|锁定的/.test(text)) patch.locked = true
  return patch
}
function normalize(text: string) {
  return text.normalize('NFKC').replace(/\s+/g, '').replace(/星期|礼拜/g, '周').replace(/周末(?:两|2)天/g, '周末')
    .replace(/(\d+|[一二两三四五六七八九十]+)个?半小时/g, '$1小时半')
    .replace(/(小时半?|分钟|休息|空着|不看|不排|集)(?=工作日|平日|周末|每集|每天|周[一二三四五六日天]|电影|短篇|番外|优先)/g, '$1,')
}

/** 先取日期窗口，再逐句覆盖预算。对话追问只返回被点名的日期，不用新默认值冲掉旧条件。 */
export function plannerRequest(text: string, previous: string[], rules: PlannerRules, library: PlannerLibrary, preferences: string[] = []) {
  const normalized = normalize(text)
  if (/周[一二三四五六日天](?:或|还是)|今天或|明天或/.test(normalized)) throw new Error('请先选定日期，或用“到”指定连续区间。')
  if (/取消重排|保留原安排/.test(normalized) && previous.length) {
    return { dates: previous, patches: new Map<string, DayPatch>(), rules, affected: new Set<string>(), replan: false, rulesChanged: false, sameRange: true }
  }
  const { dates, body } = windowFor(normalized, previous, library.today)
  const patches = new Map<string, DayPatch>()
  const next = structuredClone(rules)
  function apply(clause: string, preference: boolean) {
    updateRules(clause, next, library)
    const kind = kindNames.find(([, pattern]) => pattern.test(clause))?.[0]
    const estimate = /每集|一集(?:按|约|估|算|\d)|(?:分钟|小时)(?:一集|每集)|按.+(?:估|一集|分钟算)|估计每|每部|取消估算|清除估算|不用估算/.test(clause) ||
      (!!kind && !/每天|预算|今天|明天|可用|只有|周[末一二三四五六日天]/.test(clause))
    if (estimate) {
      const key = kind ?? 'series'
      if (/取消估算|不用估算|清除估算/.test(clause)) delete next.estimates[key]
      const m = minutes(clause)
      if (m === 0) throw new Error(`${plannerKinds[key]}的时长估算需要大于 0 分钟。`)
      if (m) next.estimates[key] = m
    }
    const patch = dayPatch(clause, estimate)
    if (/超过|多于|电影|短篇|番外|剧场版|泡面番/.test(clause) || library.candidates.some(c => clause.includes(c.row.work.title))) {
      if (patch.rest) delete patch.rest
    }
    if (preference) { delete patch.locked; delete patch.limit }
    if (!Object.keys(patch).length) return
    const selected = targets(clause, dates, library.today)
    if (!selected.length && !preference) throw new Error('指定日期不在当前范围。可说“改为下周”或重新选择起止日。')
    for (const date of selected) patches.set(date, { ...patches.get(date), ...patch })
  }
  if (!previous.length) for (const pref of preferences) {
    for (const clause of normalize(pref).split(/[,。;！!？?]/)) {
      try { apply(clause, true) } catch { /* 无法解析的偏好不替代本轮明确条件 */ }
    }
  }
  for (const clause of body.split(/[,。;！!？?]/)) apply(clause, false)
  const replan = /重排|重新(?:安排|排)|换一[组批]|换个组合/.test(normalized) && !/别重排|不要重排|不用重排/.test(normalized)
  const scope = targets(body.split(/[,。;！!？?]/).filter(c => /重排|重新(?:安排|排)/.test(c)).join(''), dates, library.today)
  if (replan && !scope.length) throw new Error('要重排的日期不在当前范围。')
  const sameRange = dates.join() === previous.join()
  const rulesChanged = JSON.stringify(rules) !== JSON.stringify(next)
  const affected = new Set(!sameRange || rulesChanged ? dates : replan ? [...scope, ...patches.keys()] : [...patches.keys()])
  return { dates, patches, rules: next, affected, replan, rulesChanged, sameRange }
}
