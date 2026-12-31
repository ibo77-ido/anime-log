import { expect, it } from 'vitest'
import { planDates } from './planDates'
import { beijingDate } from './updateCalendar'

it('北京跨年午夜刷新今天和明天；周五的周六已在明天，周末指向周日', () => {
  const midnight = Date.parse('2026-12-31T16:00:00Z')
  expect(planDates(beijingDate(midnight - 1))).toEqual([
    { label: '今天', day: '2026-12-31' },
    { label: '明天', day: '2027-01-01' },
    { label: '本周末', day: '2027-01-02' },
  ])
  expect(planDates(beijingDate(midnight))).toEqual([
    { label: '今天', day: '2027-01-01' },
    { label: '明天', day: '2027-01-02' },
    { label: '本周末', day: '2027-01-03' },
  ])
})

it.each([
  ['2024-02-28', '2024-02-29', '本周末', '2024-03-02'],
  ['2024-02-29', '2024-03-01', '本周末', '2024-03-02'],
  ['2026-12-26', '2026-12-27', '下周末', '2027-01-02'],
  ['2026-12-27', '2026-12-28', '下周末', '2027-01-02'],
])('%s 的三个快选跨月、闰日和周末仍是三个不同日期', (today, tomorrow, label, weekend) => {
  const dates = planDates(today)
  expect(dates.map(d => d.day)).toEqual([today, tomorrow, weekend])
  expect(dates[2].label).toBe(label)
})
