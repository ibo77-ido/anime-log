import type { SeasonRow } from '@/types'
import { positionLabel, removed, type ShelfRecord } from './mediaShelf'
import { localMediaQuery } from './mediaQuery'
import { categoryOf, type Category, type LocalKey } from './r7'
import { editionLabel, seasonLabel, type TrailEntry, type TrailTarget } from './trail'

export const trailKey = (target: TrailTarget): LocalKey => target.kind === 'anime' ? `season:${target.row.season.id}` : `record:${target.row.id}`
export const trailName = (target: TrailTarget) => target.kind === 'anime'
  ? `${target.row.work.title} · ${seasonLabel(target.row)}` : `${target.row.title} · ${editionLabel(target.row)}`
export const trailPosition = (target: TrailTarget) => target.kind === 'anime'
  ? `已看 ${target.row.season.watchedEps} 集` : positionLabel(target.row.position)

const normalize = (text: string) => text.normalize('NFKC').toLowerCase()
const quickLimit = 3

function choice(target: TrailTarget) {
  const key = trailKey(target), name = trailName(target)
  const extra = target.kind === 'anime' ? ['动画', target.row.work.titleOriginal, ...target.row.work.aliases ?? [],
    target.row.season.entryTitle, target.row.season.sourceTitle, ...target.row.season.sourceAliases ?? [],
    target.row.season.sourceYear || target.row.work.yearSeason] : [target.row.region]
  return { key, target, name, code: key.slice(-6), search: normalize([name, ...extra].join(' ')) }
}

export function trailPicker(rows: SeasonRow[], shelf: ShelfRecord[], category: Category, entries: TrailEntry[]) {
  const choices = []
  if (category === 'all' || category === 'anime') {
    for (const row of rows) if (!row.work.deletedAt) choices.push(choice({ kind: 'anime', row }))
  }
  for (const row of shelf) if (!removed(row) && (category === 'all' || categoryOf(row.kind) === category)) {
    choices.push(choice({ kind: 'shelf', row }))
  }
  choices.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  const byKey = new Map(choices.map(c => [c.key, c]))
  const labels = new Set<string>()
  const ambiguous = new Set<string>()
  for (const c of choices) {
    if (labels.has(c.name)) ambiguous.add(c.name)
    labels.add(c.name)
  }
  // 完全同名、同季名或版次时，短尾号也可能碰撞。直选、原下拉框和预览都用同一个标识。
  for (const c of choices) if (ambiguous.has(c.name)) c.code = c.key.slice(c.key.indexOf(':') + 1)

  // 沿用足迹的发生日期顺序和撤销、只读、时间范围口径。不按作品名合并，也不拿更新时间冒充记录。
  const recent = []
  const seen = new Set<LocalKey>()
  for (const entry of entries) {
    if (!entry.ref || seen.has(entry.target)) continue
    const c = byKey.get(entry.target)
    if (!c) continue
    seen.add(c.key)
    recent.push(c)
    if (recent.length === quickLimit) break
  }
  return { choices, byKey, recent, ambiguous }
}

export function trailMatches({ choices, recent }: ReturnType<typeof trailPicker>, query: string) {
  const searching = !!query.trim()
  const search = localMediaQuery(query)
  const matches = searching ? choices.filter(({ search: index, target }) => target.kind === 'anime'
    ? search(index, target.row.season.sourceYear || target.row.work.yearSeason)
    : search(index, target.row.year, target.row.author)) : choices
  const useRecent = !searching && recent.length > 0
  const quick = useRecent ? recent : matches.slice(0, quickLimit)
  const label = searching ? `匹配结果 · ${matches.length}` : useRecent ? '最近记录' : '可选收藏'
  return { matches, quick, label }
}
