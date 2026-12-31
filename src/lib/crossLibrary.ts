import { REGION_LABEL, STATUS_LABEL, TYPE_LABEL, type SeasonRow } from '@/types'
import { categoryOf, type Category, type LocalKey, type RecordState } from './r7'
import { localMediaQuery } from './mediaQuery'
import { animePosition, hasProgress } from './mediaResume'
import { mediaLabels, positionLabel, removed, shelfTime, type Position, type ShelfRecord } from './mediaShelf'
import { formatResumeTime, validResumePoint } from './resume'

export const intents = { none: '未分类', wish: '想看 / 想读', doing: '进行中', done: '完成', hold: '搁置', drop: '放弃' }
export const releases = { unknown: '未知', upcoming: '未发布', ongoing: '更新中', finished: '已完结' }
export const progressLabels = { empty: '未开始', started: '有进度', complete: '已完成', unknown: '位置未知' }
export const sorts = { progress: '最近记录', changed: '最近变动', title: '按名称', year: '按年份' }
export type Intent = keyof typeof intents
export type Release = keyof typeof releases
export interface LibraryView {
  localFilters?: { kind: string; region: string }
  query: string; everywhere: boolean; kind: string; region: string; intent: Intent | ''; release: Release | ''
  progress: keyof typeof progressLabels | ''; sort: keyof typeof sorts; wall: boolean; split: boolean; folded: boolean; trash: boolean
}
export const defaultView: LibraryView = {
  query: '', everywhere: false, kind: '', region: '', intent: '', progress: '', release: '',
  sort: 'progress', wall: false, split: false, folded: false, trash: false,
}
export function intentText(value: Intent, reading: boolean) {
  return value === 'wish' ? reading ? '想读' : '想看' : intents[value]
}
export interface Entry {
  key: LocalKey; group: LocalKey; category: Category; title: string; kind: string; media: string
  edition: string; year: string; region: string; search: string; label: string; status: string
  intent: Intent; release: Release; progress: keyof typeof progressLabels; at: number; changed: number
  resume: number; trash: boolean; anime?: SeasonRow; record?: ShelfRecord
}
const normalize = (s: string) => s.normalize('NFKC').toLowerCase()
const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare
const yearOf = (year: string) => Number(normalize(year).match(/(?:^|\D)(\d{4})(?!\d)/)?.[1] ?? 0)
const animeIntent = { watching: 'doing', wish: 'wish', done: 'done', dropped: 'drop' } as const

function animation(row: SeasonRow): Entry {
  const { work, season: s } = row
  const type = s.mediaType ?? work.type
  const media = '动画 · ' + TYPE_LABEL[type]
  const year = s.sourceYear || work.yearSeason || ''
  const region = work.origin ? REGION_LABEL[work.origin] : ''
  const edition = s.label || s.entryTitle || (s.kind === 'extra' ? '番外' : '第' + s.order + '季')
  const text = [work.title, work.titleOriginal, ...work.aliases ?? [], edition, s.entryTitle, s.sourceTitle,
    ...s.sourceAliases ?? [], media, year, region].join(' ')
  const point = s.resume && validResumePoint(s.resume) && s.resume.episode > s.watchedEps ? s.resume : null
  // 只说明当前季的更新情况，没公布总数时不宣称完结。
  const release = s.airedEps && s.totalEps && s.airedEps <= s.totalEps
    ? s.airedEps === s.totalEps ? 'finished' : 'ongoing' : 'unknown'
  const complete = !!s.totalEps && s.watchedEps >= s.totalEps
  const progress = complete ? 'complete' : point || s.watchedEps ? 'started' : s.status === 'done' ? 'unknown' : 'empty'
  const caught = !complete && !!s.airedEps && s.airedEps === s.watchedEps
  const label = point ? '第' + point.episode + '集 ' + formatResumeTime(point.seconds)
    : progress === 'unknown' ? '位置未知' : (s.watchedEps || s.totalEps ? s.watchedEps + (s.totalEps ? ' / ' + s.totalEps : '') + ' 集' : '未开始')
  return {
    key: `season:${s.id}`, group: `work:${work.id}`, category: 'anime', title: work.title,
    kind: 'anime:' + type, media, edition, year, region, search: normalize(text),
    label: label + (caught ? ' · 已追平' : ''), status: STATUS_LABEL[s.status], intent: animeIntent[s.status],
    release, progress, at: Math.max(s.lastWatchedAt ?? 0, point ? s.resumeAt ?? 0 : 0),
    resume: complete ? 0 : animePosition(row)?.at ?? 0, changed: Math.max(work.updatedAt, s.updatedAt, s.progressAt ?? 0, s.resumeAt ?? 0),
    trash: false, anime: row,
  }
}

function version(row: ShelfRecord, state?: RecordState): Entry {
  const { id, title, kind, year, region, position } = row
  const media = mediaLabels[kind]
  const progress = position.done ? 'complete' : hasProgress(position) ? 'started' : 'empty'
  const intent = state?.intent ?? 'none'
  const at = progress === 'empty' ? 0 : row.progressAt
  return {
    key: `record:${id}`, group: `record:${id}`, category: categoryOf(kind), title, kind, media,
    edition: [row.edition, row.author].filter(Boolean).join(' · '), year, region,
    search: normalize([title, row.edition, row.author, year, region, media].join(' ')), label: positionLabel(position),
    status: intentText(intent, 'volume' in position), intent, release: state?.release ?? 'unknown', progress, at,
    resume: progress === 'started' && (intent === 'none' || intent === 'doing') ? at : 0,
    changed: Math.max(shelfTime(row), state?.updatedAt ?? 0), trash: removed(row), record: row,
  }
}

export function projectLibrary(rows: SeasonRow[], shelf: ShelfRecord[], states: RecordState[] = []) {
  const byId = new Map(states.map(s => [s.id, s]))
  return [...rows.filter(r => !r.work.deletedAt).map(animation), ...shelf.map(r => version(r, byId.get(r.id)))]
}

export function scopedEntries(entries: Entry[], category: Category, view: LibraryView) {
  const all = category === 'all' || (view.everywhere && !!view.query.trim())
  return entries.filter(e => e.trash === view.trash && (all || e.category === category))
}

export function matchesLibrary(scope: Entry[], view: LibraryView) {
  const search = localMediaQuery(view.query)
  const matches = scope.filter(e => (!view.kind || view.kind === e.kind) && (!view.region || view.region === e.region) &&
    (!view.intent || view.intent === e.intent) && (!view.release || view.release === e.release) &&
    (!view.progress || view.progress === e.progress) && search(e.search, e.year, e.record?.author))
  return matches.sort((a, b) => {
    const order = view.sort === 'title' ? byName(a.title, b.title) || byName(a.edition, b.edition)
      : view.sort === 'year' ? yearOf(b.year) - yearOf(a.year) : view.sort === 'progress' ? b.at - a.at : 0
    return order || b.changed - a.changed || byName(a.key, b.key)
  })
}

// 先逐季匹配，再按本机作品 ID 分组。版本即使同名、来源相同也保留独立按钮。
export function libraryGroups(matches: Entry[]) {
  const groups = new Map<LocalKey, Entry[]>()
  for (const e of matches) {
    const group = groups.get(e.group)
    if (group) group.push(e)
    else groups.set(e.group, [e])
  }
  return [...groups.values()].map(items => items.sort((a, b) => (a.anime?.season.order ?? 0) - (b.anime?.season.order ?? 0)))
}
export function targetOf(group: Entry[], selected?: LocalKey) {
  if (group.length === 1) return group[0]
  const explicit = group.find(e => e.key === selected)
  const watching = group.filter(e => e.intent === 'doing')
  return explicit ?? (watching.length === 1 ? watching[0] : undefined)
}
// 右栏只跟随明确选中的季或版本。过滤、同步移除后，不借同一作品的其他季填补。
export function libraryDetail(groups: Entry[][], seasons: Partial<Record<LocalKey, LocalKey>>, key?: LocalKey) {
  if (!key) return
  const group = groups.find(items => items.some(item => item.key === key))
  if (group) {
    const entry = targetOf(group, seasons[group[0].group])
    if (entry?.key === key && !entry.trash) return entry
  }
}
export function resumeEntry(matches: Entry[], view: LibraryView) {
  if (view.trash || view.query.trim() || (view.intent && view.intent !== 'doing') || view.progress === 'complete') return
  let last: Entry | undefined
  for (const e of matches) if (e.resume > (last?.resume ?? 0)) last = e
  return last
}
export function quickPosition(row: ShelfRecord): Position | null {
  const p = row.position
  if (removed(row) || p.done || p.part) return null
  if (row.kind === 'movie' && p.unit === '部') return { ...p, number: 1, done: true }
  if (row.kind === 'series' && p.unit === '集' && !p.seconds && !p.date && p.number < 9999999) {
    return { ...p, number: p.number + 1 }
  }
  // 卷章、上下段、日期综艺及结构不明的纪录片交给位置编辑器，绝不从上个数字猜下一条。
  return null
}
