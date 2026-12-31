import { createWork, db } from '@/db'
import { TYPE_LABEL, type MediaType, type SeasonRow } from '@/types'
import { categoryOf, type Category, type LocalKey } from './r7'
import { primarySourceKey } from './source'
import { searchableNames } from './libraryIdentity'
import { hitLinks, mediaLabels, positionLabel, removed, type ShelfRecord } from './mediaShelf'
import { draftRecord, saveRecord } from './mediaStore'
import { matchesShelfDraft } from './shelfDraft'
import { applyProgress, markDone } from './progress'
import { matchesLocalShelf, mediaQuery } from './mediaQuery'
import { withCatalogLock } from './mediaCatalog'
import { quickIssue, sameCatalogBook, verifyCatalogSelection } from './mediaIdentity'
import { mediaKinds, mediaRef, mediaVersionConflict, type MediaHit, type MediaKind } from '../../shared/media-discovery.mjs'

export type Kind = MediaKind | 'anime'
export const kindLabel = { anime: '动画', ...mediaLabels }
const allKinds: Kind[] = ['anime', ...mediaKinds]
export function discoveryKinds(category: Category, mediaLab: boolean): Kind[] {
  if (!mediaLab) return ['anime']
  return allKinds.filter(kind => category === 'all' || categoryOf(kind) === category)
}

export { queryIssue } from './mediaQuery'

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
  if (!needle && !criteria.author) return []
  const results: Version[] = []
  if (kinds.includes('anime') && !criteria.author) {
    for (const row of rows) {
      const { work, season } = row
      if (work.deletedAt || season.workId !== work.id || !criteria.matches({ year: (season.sourceYear ?? work.yearSeason)?.slice(0, 4) })) continue
      if (searchableNames(work, season).some(name => key(name).includes(needle))) results.push(seasonVersion(row))
    }
  }
  for (const row of shelf) {
    if (!kinds.includes(row.kind) || removed(row)) continue
    if (criteria.author && row.kind !== 'novel' && row.kind !== 'manga') continue
    if (matchesLocalShelf(criteria, row)) results.push(shelfVersion(row))
  }
  return results
}

// 同一公开 ID 可有多个译本/季度，只有明确到版且没有冲突才能显示唯一命中。
export function hitVersions(hit: MediaHit, shelf: ShelfRecord[]) {
  const ref = mediaRef(hit)
  const peers = shelf.filter(r => r.kind === hit.kind && r.sourceRef === ref && !removed(r))
  const one = peers.length === 1 ? peers[0] : undefined
  const versions = peers.map(row => {
    const fields = [
      key(row.title) !== key(hit.title) && (mediaVersionConflict(hit, row.title) || '题名不同'),
      key(row.edition) !== key(hit.edition ?? '') && '版次不同',
      key(row.author) !== key(hit.author ?? '') && (row.author && hit.author ? '作者不同' : '作者待核对'),
      row.year !== (hit.year ?? '') && (row.year && hit.year ? '年份不同' : '年份待核对'),
    ].filter(Boolean)
    return { ...shelfVersion(row), range: fields.join(' · ') }
  })
  const exact = !!one && !hit.reviewKind && !versions[0].range
  return { exact, versions }
}

export type Review = {
  kind: Kind; title: string; year: string; author: string; region: string; edition: string; type: MediaType; hit?: MediaHit; progress?: number
}
export function reviewDraft(kind: Kind, query: string, hit?: MediaHit): Review {
  const criteria = mediaQuery('novel', query)
  return { kind, hit, type: 'tv', title: hit?.title ?? criteria.title,
    year: hit ? hit.year || '' : criteria.year, author: hit ? hit.author || '' : criteria.author,
    region: hit?.region || '', edition: hit?.edition || '' }
}

// 提示同名版本，但不凭标题合并；真正的查重在写入事务内完成。
export function relatedVersions(kind: Kind, title: string, rows: SeasonRow[], shelf: ShelfRecord[], source: Version[]) {
  const name = key(title)
  if (!name) return source
  const same = kind === 'anime'
    ? rows.filter(({ work, season }) => !work.deletedAt && work.id === season.workId && key(work.title) === name).map(seasonVersion)
    : shelf.filter(r => !removed(r) && r.kind === kind && key(r.title) === name).map(shelfVersion)
  const known = new Set(source.map(v => v.id))
  return [...source, ...same.filter(v => !known.has(v.id))]
}

// 与原有写入服务共用事务。无来源的手动条目也须在事务内复查，不能只靠按钮防抖。
export function saveReview(input: Review): Promise<Version> {
  return input.hit?.catalogRevision ? withCatalogLock('shared', () => commitReview(input)) : commitReview(input)
}

type QuickCheck = { term: string; signal: AbortSignal; online: () => boolean }
function checkActive(check: QuickCheck) {
  check.signal.throwIfAborted()
  if (!check.online()) throw Error('当前离线，请恢复连接后重试，或使用普通核对。')
}

export async function confirmCatalogNovel(hit: MediaHit, check: QuickCheck) {
  checkActive(check)
  const reason = quickIssue(hit, check.term, [])
  if (reason) throw Error(reason)
  return withCatalogLock('shared', async () => {
    checkActive(check)
    const current = await verifyCatalogSelection(hit, true)
    checkActive(check)
    // 只从回读条目构造空进度的新草稿，不接受调用方的进度、链接或状态。
    return commitReview(reviewDraft('novel', check.term, current), check)
  })
}

async function commitReview(input: Review, quick?: QuickCheck): Promise<Version> {
  const { kind, type, hit, progress = 0 } = input
  const movie = kind === 'movie' || (kind === 'anime' && type === 'movie')
  if (!Number.isSafeInteger(progress) || progress < 0 || progress > (movie ? 1 : 9999999)) throw new Error('请核对初始进度。')
  const title = input.title.trim(), year = input.year.trim()
  if (!title || title.length > 180 || /[:：]\/\/|[\x00-\x1f]/.test(title)) throw new Error('请填写有效的作品标题。')
  if (hit && hit.kind !== kind) throw new Error('来源分类不符，请重新核对。')
  if (!quick && hit?.catalogRevision) await verifyCatalogSelection(hit)
  if (kind === 'anime') {
    return db.transaction('rw', db.works, db.seasons, db.logs, async () => {
      const prior = await db.works.filter(w => !w.deletedAt && key(w.title) === key(title) && w.type === type &&
        (!year || !w.yearSeason || w.yearSeason.slice(0, 4) === year)).first()
      if (prior) throw new Error('库中有同名动画，请先核对已有季，或补充年份、版本以区分。')
      const row = await createWork({ title, type, yearSeason: year || null, status: 'wish', skipAutoLookup: true })
      if (progress) {
        const logged = await applyProgress({ seasonId: row.season.id, source: 'input', toEp: progress })
        if (logged?.to !== progress) throw new Error('进度和作品类型不符，未收藏。')
        if (logged.atEnd) await markDone(row.season.id)
        row.season.watchedEps = logged.to
      }
      return seasonVersion(row)
    })
  }
  const row = { ...draftRecord(kind, title), year, edition: input.edition.trim(), region: input.region.trim(),
    author: kind === 'novel' || kind === 'manga' ? input.author.trim() : '', sourceRef: hit ? mediaRef(hit) : '', links: hitLinks(hit) }
  row.position.number = progress
  row.position.done = movie && progress === 1
  return db.transaction('rw', db.mediaShelf, db.recordEvents, async () => {
    if (quick && hit) {
      const other = await db.mediaShelf.filter(r => sameCatalogBook(hit, r)).first()
      if (other) throw Error('已有同名或同编号记录，请先打开核对。')
      checkActive(quick)
    }
    const prior = await db.mediaShelf.filter(r => matchesShelfDraft(row, r)).first()
    if (prior?.sourceRef && row.sourceRef) throw new Error('此版本已在书架中，请填写不同的版本 / 季度，或先修改现有收藏。')
    if (prior) throw new Error('库中已有相同资料，请先核对，或补充不同的版本 / 季度。')
    const saved = await saveRecord(row)
    if (quick) checkActive(quick)
    return shelfVersion(saved)
  })
}
