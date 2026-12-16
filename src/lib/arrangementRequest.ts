import type { WatchArrangementArgs } from '../../shared/assistant-contracts.mjs'

const days = '一二三四五六日'

const numerals = '零一二三四五六七八九'
function amountOf(raw: string) {
  if (/^\d/.test(raw)) return Number(raw)
  const number = raw.replaceAll('两', '二')
  if (number === '半') return 0.5
  if (number.length === 1 && numerals.includes(number)) return numerals.indexOf(number)
  const tens = number.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/)
  return tens ? (tens[1] ? numerals.indexOf(tens[1]) : 1) * 10 + (tens[2] ? numerals.indexOf(tens[2]) : 0) : NaN
}

export function arrangementConstraints(text: string): WatchArrangementArgs | null {
  if (/不要|先别|别安排|不用安排|取消安排|假如|举例|例如|[「“]/.test(text)) return null
  if (/(?:下|上)(?:周|星期)|后天|周末|本周|昨天|[0-9]{1,2}月|(?:到|至)(?:周|星期)/.test(text)) return null
  const dates = [...new Set(text.match(/今天|今日|今晚|明天|明晚|(?:星期|周)[一二三四五六日天]/g) ?? [])]
  const parsedDates = new Set(dates.map(date => /^(周|星期)/.test(date)
    ? days.indexOf(date.at(-1)!.replace('天', '日')) + 1 : /^明/.test(date) ? 'tomorrow' : 'today'))
  if (parsedDates.size > 1) return null
  const date = [...parsedDates][0]
  if (/(?:负|[-−])\s*[\d零一二两三四五六七八九十半]+/.test(text)) return null
  const amounts = [...text.matchAll(/(\d+(?:\.\d+)?|[零一二两三四五六七八九十百半]+)\s*(小时|分钟)/g)]
  if (amounts.length > 1 || (!amounts.length && /小时|分钟/.test(text))) return null
  const budget = amounts[0] ? amountOf(amounts[0][1]) * (amounts[0][2] === '小时' ? 60 : 1) : null
  if (budget !== null && (!Number.isInteger(budget) || budget < 1 || budget > 720)) return null
  return { when: date === 'tomorrow' ? date : typeof date === 'number' ? null : 'today',
    weekday: typeof date === 'number' ? date : null, minutes: budget, priority: /优先.{0,6}(?:月计划|本月清单|补番)/.test(text) ? 'monthPlan' : 'updates' }
}

export function arrangementFromText(text: string) {
  if (!/怎么安排|安排|优先补|有.{0,10}(?:分钟|小时).{0,12}(?:看什么|追什么)|(?:今晚|今天|明天)看什么/.test(text)) return null
  return arrangementConstraints(text)
}
