import { createWork, db } from '@/db'
import { TYPE_LABEL, type MediaType, type SeasonRow } from '@/types'
import { categoryOf, type Category, type LocalKey } from './r7'
import { primarySourceKey } from './source'
import { searchableNames } from './libraryIdentity'
import { hitLinks, mediaLabels, positionLabel, removed, type ShelfRecord } from './mediaShelf'
import { draftRecord, saveRecord } from './mediaStore'
import { mediaQuery } from './mediaQuery'
import { mediaKinds, mediaRef, type MediaHit, type MediaKind } from '../../shared/media-discovery.mjs'

export type Kind = MediaKind | 'anime'
export const kindLabel = { anime: '动画', ...mediaLabels }
const allKinds: Kind[] = ['anime', ...mediaKinds]
export function discoveryKinds(category: Category, mediaLab: boolean): Kind[] {
  if (!mediaLab) return ['anime']
  return allKinds.filter(kind => category === 'all' || categoryOf(kind) === category)
}

export function queryIssue(query: string) {
  if (!query.trim()) return '请输入作品标题。'
  if (query.length > 100) return '搜索词请控制在 100 字以内。'
  if (/[:：]\/\/|[\x00-\x1f]|(?:^|\s)(?:www\.|mailto:|data:|file:|[a-z]:[\\/])|[?&](?:token|key|code|secret)=/i.test(query)) return '只可搜索公开标题，请勿发送网址、路径或私人信息。'
  return ''
}

const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
export type Version = { id: LocalKey; title: string; detail: string; range?: string }
export function seasonVersion({ work, season }: Pick<SeasonRow, 'work' | 'season'>): Version {
  return {
    id: `season:${season.id}`,
    title: work.title,
    detail: [season.label, season.sourceYear ?? work.yearSeason, TYPE_LABEL[season.mediaType ?? work.type],
      '已看 ' + season.watchedEps + (season.totalEps ? ' / ' + season.totalEps : '') + ' 集'].filter(Boolean).join(' · '),
  }
}
export function shelfVersion(row: ShelfRecord): Version {
  return { id: `record:${row.id}`, title: row.title, detail: [mediaLabels[row.kind], row.year, row.author, row.region,
    row.edition || '默认版', positionLabel(row.position)].filter(Boolean).join(' · ') }
}

// 只认季的主键和明确关联。作品级 ID、别名及同名不能证明对应到某一季。
export function bangumiIndex(rows: Pick<SeasonRow, 'work' | 'season'>[]) {
  const index = new Map<number, Version[]>()
  for (const row of rows) {
    const { work, season } = row
    if (work.deletedAt || work.id !== season.workId) continue
    const add = (source: string | null, range?: string) => {
      if (!source || !/^bgm:[1-9]\d*$/.test(source)) return
      const id = Number(source.slice(4))
      if (!Number.isSafeInteger(id)) return
      const versions = index.get(id) ?? []
      const version = seasonVersion(row)
      if (!versions.some(v => v.id === version.id)) versions.push({ ...version, range })
      index.set(id, versions)
    }
    add(primarySourceKey(season))
    for (const { key, start, end } of season.sourceLinks ?? []) {
      const range = start === undefined && end === undefined ? undefined
        : start && end && Number.isInteger(start) && Number.isInteger(end) && start > 0 && end >= start && (!season.totalEps || end <= season.totalEps)
          ? '合集第 ' + start + '–' + end + ' 集' : '分篇范围待核对'
      add(key, range)
    }
  }
  return index
}

export function localVersions(kinds: Kind[], term: string, rows: SeasonRow[], shelf: ShelfRecord[]) {
  if (!term.trim()) return []
  const criteria = mediaQuery('novel', term)
  const needle = key(criteria.title)
  if (!needle) return []
  const results: Version[] = []
  if (kinds.includes('anime') && !criteria.author) {
    for (const row of rows) {
      const { work, season } = row
      if (work.deletedAt || season.workId !== work.id || !criteria.matches({ year: (season.sourceYear ?? work.yearSeason)?.slice(0, 4) })) continue
      if (searchableNames(work, season).some(name => key(name).includes(needle))) results.push(seasonVersion(row))
    }
  }
  for (const row of shelf) {
    if (!kinds.includes(row.kind) || removed(row) || !criteria.matches(row)) continue
    if ([row.title, row.author, row.edition].some(s => key(s).includes(needle))) results.push(shelfVersion(row))
  }
  return results
}

// 同一公开 ID 可有多个译本/季度，只有明确到版且没有冲突才能显示唯一命中。
export function hitVersions(hit: MediaHit, shelf: ShelfRecord[]) {
  const ref = mediaRef(hit)
  const peers = shelf.filter(r => r.kind === hit.kind && r.sourceRef === ref && !removed(r))
  const one = peers.length === 1 ? peers[0] : undefined
  const exact = !!one && !hit.reviewKind && key(one.edition) === key(hit.edition || '') &&
    (!hit.author || !one.author || key(one.author) === key(hit.author)) && (!hit.year || !one.year || one.year === hit.year)
  return { exact, versions: peers.map(shelfVersion) }
}

export type Review = {
  kind: Kind; title: string; year: string; author: string; region: string; edition: string; type: MediaType; hit?: MediaHit
}
export function reviewDraft(kind: Kind, query: string, hit?: MediaHit): Review {
  const criteria = mediaQuery('novel', query)
  return { kind, hit, type: 'tv', title: hit?.title ?? criteria.title,
    year: hit ? hit.year || '' : criteria.year, author: hit ? hit.author || '' : criteria.author,
    region: hit?.region || '', edition: hit?.edition || '' }
}

// 与原有写入服务共用事务。无来源的手动条目也须在事务内复查，不能只靠按钮防抖。
export async function saveReview(input: Review): Promise<Version> {
  const { kind, type, hit } = input
  const title = input.title.trim(), year = input.year.trim()
  if (!title || title.length > 180 || /[:：]\/\/|[\x00-\x1f]/.test(title)) throw new Error('请填写有效的作品标题。')
  if (hit && hit.kind !== kind) throw new Error('来源分类不符，请重新核对。')
  if (kind === 'anime') {
    return db.transaction('rw', db.works, db.seasons, async () => {
      const prior = await db.works.filter(w => !w.deletedAt && key(w.title) === key(title) && w.type === type &&
        (!year || !w.yearSeason || w.yearSeason.slice(0, 4) === year)).first()
      if (prior) throw new Error('库中有同名动画，请先核对已有季，或补充年份、版本以区分。')
      return seasonVersion(await createWork({ title, type, yearSeason: year || null, status: 'wish', skipAutoLookup: true }))
    })
  }
  const row = { ...draftRecord(kind, title), year, edition: input.edition.trim(), region: input.region.trim(),
    author: kind === 'novel' || kind === 'manga' ? input.author.trim() : '', sourceRef: hit ? mediaRef(hit) : '', links: hitLinks(hit) }
  return db.transaction('rw', db.mediaShelf, async () => {
    const prior = await db.mediaShelf.filter(r => !removed(r) && r.kind === kind && (!r.sourceRef || !row.sourceRef) &&
      (['title', 'year', 'author', 'edition', 'region'] as const).every(field => key(r[field]) === key(row[field]))).first()
    if (prior) throw new Error('库中已有相同资料，请先核对，或补充不同的版本 / 季度。')
    return shelfVersion(await saveRecord(row))
  })
}
