import type { SeasonRow } from '@/types'
import type { MemoryEntry } from './assistantMemoryStore'

export function deadline(period: string, now = new Date(Date.now())): number | null {
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate()
  if (/^(今晚|今天|今日|今夜)/.test(period)) return +new Date(y, m, d + 1)
  if (/^(本周|这周|这个星期)/.test(period)) return +new Date(y, m, d + 7 - (now.getDay() + 6) % 7)
  if (/^(本月|这个月)/.test(period)) return +new Date(y, m + 1, 1)
  return null
}

/** 新条件只遮住同维度旧条件；到期、撤销或暂停后，底层偏好仍在。 */
const subjects = [
  /国漫|国产|日漫|日番|日本|欧美|产地/, /短篇|短番|长篇|长番|泡面番|电影|剧场版|漫剧|OVA|TV/i,
  /分钟|小时|时长/, /连载|在播|完结/, /弃番|弃掉/, /防剧透|剧透/,
  /轻松|治愈|下饭|悬疑|冒险|日常|搞笑|喜剧|战斗|机战|恐怖|科幻|奇幻|热血|恋爱|运动|校园|美食|音乐|历史|武侠|仙侠|玄幻/,
]
export function resolvePreferences(temporary: MemoryEntry[], saved: MemoryEntry[], now: number) {
  const entries = [
    ...temporary.filter(e => e.source === '本次要求'), ...saved,
    ...temporary.filter(e => e.source === '记录推测'),
  ]
  const used = new Set<string>(), values = new Set<string>()
  const blocked = new Set<number>()
  for (const entry of entries) {
    if (entry.paused || (entry.until !== null && entry.until <= now)) continue
    if (entry.feedback) {
      values.add(`${entry.feedback.kind}:${entry.feedback.seasonId}`)
      used.add(entry.id)
      continue
    }
    const topics: number[] = []
    for (const clause of entry.text.split(/[，,；;。]/).map(v => v.trim()).filter(Boolean)) {
      const keys = subjects.flatMap((re, i) => re.test(clause) ? [i] : [])
      if (keys.some(k => blocked.has(k)) || values.has(clause)) continue
      values.add(clause)
      used.add(entry.id)
      topics.push(...keys)
    }
    for (const key of topics) blocked.add(key)
  }
  return { values: [...values], used }
}

/** 仅展开面板才算。样本单位是有观看事实的季，不把收藏、看过了反馈或未观看当成口味。 */
export function inferHabit(rows: SeasonRow[], now = new Date(Date.now())) {
  const start = +new Date(now.getFullYear(), now.getMonth(), now.getDate() - 89)
  const seen = new Set<string>()
  let known = 0, domestic = 0, japan = 0
  for (const { work, season } of rows) {
    if (work.deletedAt != null || !season.lastWatchedAt || season.lastWatchedAt < start || season.lastWatchedAt > +now ||
        season.watchedEps < 1 || !work.origin || seen.has(season.id)) continue
    seen.add(season.id)
    known++
    if (work.origin === 'cn') domestic++
    if (work.origin === 'jp') japan++
  }
  const count = Math.max(domestic, japan)
  const text = known >= 3 && count * 3 >= known * 2 ? (domestic > japan ? '优先国漫' : '优先日漫') : null
  const basis = `近 90 天有观看记录且标注产地的 ${known} 季中，国产 ${domestic} 季、日本 ${japan} 季。`
  return { text, basis }
}
