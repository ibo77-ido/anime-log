import { shiftDate, weekdayOf } from './updateCalendar'

/** today 是北京时间的日历日；选今天和明天以外最近的周六或周日。 */
export function planDates(today: string) {
  const afterTomorrow = shiftDate(today, 2)
  const weekend = shiftDate(afterTomorrow, Math.max(0, 6 - weekdayOf(afterTomorrow)))
  return [
    { label: '今天', day: today },
    { label: '明天', day: shiftDate(today, 1) },
    { label: weekdayOf(today) >= 6 ? '下周末' : '本周末', day: weekend },
  ]
}
