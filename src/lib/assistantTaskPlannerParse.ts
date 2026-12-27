import { assistantMatches, asNumber } from '@/lib/assistant'
import { searchableNames } from '@/lib/libraryIdentity'
import { dateKeyOf, relativeDate, resolveWatchDate, todayText } from '@/lib/watchdate'
import { taskRef, type RecordIntent, type TaskLine } from '@/lib/assistantTaskPlannerSnapshot'
import { literalTitle } from '../../shared/search-title.mjs'
import type { SeasonRow } from '@/types'

const otherIntent = /[?？“”「」"『』]|截图|图中|图片|附件|聊天|转发|转述|原话|引用|朋友|(?:他|她|别人|群里|有人|同学)说|听说|示例|例如|比如|假如|如果|假设|能否|能不能|可否|可以吗|不要|不想|不记|不改|不用|不必|不能|不打算|别(?:给|记|改|加|动|把)|先别|没看|没有|未看|不是|打开|转给|建议|假定|帮忙查|帮我找|看过吗|是否|吗|怎么|多少|哪些|哪天|什么|帮我查|查询|搜索|找一下|推荐|安排|计划|收录|更新|播到|排期|加入|想看|更正|改成|改为|改到|改日期|改时间|修改|撤销|删除|取消|明天|后天|下周|只看了半|一半|看了一点|打算|准备|预计|可能|好像|记得|应该|想要/
const calendar = /\d{4}年\d{1,2}月(?:\d{1,2}[日号])?|\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?|\d{1,2}月\d{1,2}[日号]|上月|本月|今年|去年|昨日|\d{4}年|大前天|前天|昨天|昨晚|今天|今日|(?:上上|上|本|这)?(?:周|星期)[一二三四五六日天]/
const number = '(?:\\d{1,5}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])'
const absolute = new RegExp(`^(.+?)(?:已?看(?:到|至)了?|进度到|加到|到|记到|记至|看了第|第)第?(${number})[集话]$`)
const relative = new RegExp(`^(.+?)(?:又看了?|已看了?|看了?|加看|多看|记了?|加|\\+)?(${number})[集话]$`)
const plus = new RegExp(`^(.+?)(?:加|\\+)(${number})$`)
const ordinal = new RegExp(`^(.+?)(?:第)?(${number})季$`)
const group = new RegExp(`^(?:看完了?)?(?:这批|这)(${number})?[部季个]?(?:都|全都|全部)?(?:看完了?)?$`)

function amount(value: string) {
  const [tens, units] = value.split('十')
  return units == null ? asNumber(value) : (tens ? asNumber(tens) : 1) * 10 + (units ? asNumber(units) : 0)
}

function localDate(raw: string, now: Date) {
  const week = raw.match(/^(上上|上|本|这)?(?:周|星期)([一二三四五六日天])$/)
  if (week) {
    const offset = week[1] === '上上' ? -14 : week[1] === '上' ? -7 : 0
    const day = '一二三四五六日'.indexOf(week[2].replace('天', '日'))
    return relativeDate(day - (now.getDay() + 6) % 7 + offset, now)
  }
  if (['大前天', '昨晚', '昨日', '今日'].includes(raw)) return relativeDate(raw === '大前天' ? -3 : raw.startsWith('昨') ? -1 : 0, now)
  const wd = resolveWatchDate(/^\d{1,2}月/.test(raw) ? `${now.getFullYear()}年${raw}` : raw, now)
  return wd ? dateKeyOf(wd) : raw
}

function identify(label: string, intent: RecordIntent, rows: SeasonRow[]): TaskLine {
  const numbered = label.match(ordinal)
  const name = (numbered?.[1] ?? label).replace(/^《|》$/g, '')
  const matches = assistantMatches(rows, name, numbered ? amount(numbered[2]) : null)
  // 模糊命中即使只有一项也不代选；分篇标题不能当作整季身份。
  const only = matches.length === 1 ? matches[0] : undefined
  const exact = only && searchableNames(only.work, { ...only.season, sourceLinks: only.season.sourceLinks?.filter(link =>
    link.start == null && link.end == null) }).some(candidate => literalTitle(candidate) === literalTitle(name))
  return { label, intent, ref: exact ? taskRef(only) : undefined, choices: exact ? undefined : matches.map(taskRef),
    selected: !!exact, detail: '' }
}

/** 只接管明确的多条本人记录或带历史日期的补记；不解析聊天原文、问句或复合操作。 */
export function parseRecordRequest(input: string, scope: SeasonRow[], now = new Date()): TaskLine[] | null {
  const text = input.normalize('NFKC').trim().replace(/[。!]+$/, '')
  if (!text || text.length > 1200 || otherIntent.test(text)) return null
  const rows = [...new Map(scope.filter(r => r.work.deletedAt == null && r.season.workId === r.work.id).map(r => [r.season.id, r])).values()]
  const explicit = /补记|补录/.test(text)
  const batch = text.match(new RegExp('^(?:补记|补录)(' + number + ')[季部]:\\s*'))
  const body = batch ? text.slice(batch[0].length) : text
  const parts = body.split(/[,，、;。\n]+|和(?=[《「\w\u3400-\u9fff])/).map(s => s.trim()).filter(Boolean)
  const countedBatch = !!batch && parts.length > 1 && amount(batch[1]) === parts.length
  if (batch && !countedBatch) return null
  const lines: TaskLine[] = []
  let commonDate: string | undefined
  for (const [index, part] of parts.entries()) {
    const raw = part.match(calendar)?.[0]
    const date = raw ? localDate(raw, now) : commonDate
    if (index === 0 && raw) commonDate = date
    const clause = (raw ? part.replace(raw, '') : part).replace(/\s+/g, '')
      .replace(/^(?:请|帮我|我|把|给|批量|补记|补录|记一下|记录一下|记录|记账|:)+/, '').replace(/(?:补记|补录)/, '')
    if (!clause && !index && parts.length > 1) continue
    if (calendar.test(clause)) return null
    // 有声明数量的批量进度可在逐行预览中核对当天；普通补记仍须提供日期。
    const info = { date: date ?? (explicit && !countedBatch ? '' : todayText(now)), backfill: explicit || !!date }
    const all = clause.match(group)
    if (all && clause.includes('看完') && /这(?:批|[一二两三四五六七八九十\d]+[部季个])/.test(clause)) {
      if (parts.length !== 1 || !rows.length || (all[1] && amount(all[1]) !== rows.length)) return null
      return rows.map(row => ({ label: row.work.title, intent: { ...info, mode: 'finish' }, ref: taskRef(row), selected: true, detail: '' }))
    }
    const to = clause.match(absolute)
    const delta = clause.match(relative) ?? clause.match(plus)
    const finish = clause.match(/^(.+?)(?:已经|已|都)?看完了?$/) ?? clause.match(/^看完了?(.+)$/)
    const name = (to ?? delta ?? finish)?.[1]
    if (!name || /(?:到|看了?|记了?|加|减|退|少|第|\+|\d{4}-|\d月|:)$/.test(name)) return null
    const intent: RecordIntent = to ? { ...info, mode: 'absolute', value: amount(to[2]) }
      : delta ? { ...info, mode: 'delta', value: amount(delta[2]) } : { ...info, mode: 'finish' }
    // 无日期时只接受明确的目标位置，不推断额外观看的时间。
    if (countedBatch && !date && intent.mode === 'delta') intent.date = ''
    lines.push(identify(name, intent, rows))
  }
  if (!lines.length || (lines.length === 1 && !explicit && (!commonDate || commonDate === todayText(now)))) return null
  return lines.some(line => line.ref || line.choices?.length) ? lines : null
}
