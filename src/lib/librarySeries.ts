import type { Work } from '@/types'
import { literalTitle, titleMatchGrade } from '../../shared/search-title.mjs'
import { isStandaloneItem } from '@/lib/standalone'
import { librarySeriesKey, reZeroEntry } from '@/lib/text'

const MOVIE_MARKER = /剧场版|劇場版|电影版|電影版|院线电影|映画|\bthe movie\b/iu
const TITLE_BOUNDARY = /[\s:：·・/|｜–—「『《【]+/gu

export function isLibraryCompanion(work: Work): boolean {
  return work.type === 'movie' || work.type === 'ova' || [work.title, work.titleOriginal ?? '']
    .some((title) => MOVIE_MARKER.test(title) || isStandaloneItem({ title }))
}

function workNames(work: Work): string[] {
  return [work.title, work.titleOriginal ?? '', ...(work.aliases ?? [])].filter(Boolean)
}

/** 只用完整片名/别名和有边界的主体名，不拿相似字串证明作品关系。 */
export function findCompanionHost(names: string[], hosts: Work[]): Work | undefined {
  const candidates = names.flatMap((name) => {
    const stripped = name.normalize('NFKC').replace(MOVIE_MARKER, ' ').trim()
    const roots = new Set([name, stripped])
    const quoted = stripped.match(/^[「『《【]([^」』》】]+)[」』》】]/u)
    if (quoted) roots.add(quoted[1])
    for (const match of stripped.matchAll(TITLE_BOUNDARY)) {
      const head = stripped.slice(0, match.index).trim()
      if (literalTitle(head).length >= 3) roots.add(head)
    }
    return [...roots].filter(Boolean)
  })
  const matches = new Map<string, { work: Work; score: number }>()
  for (const work of hosts) {
    const key = librarySeriesKey(work.title)
    let score = 0
    for (const title of workNames(work)) {
      for (const candidate of candidates) {
        score = Math.max(score, titleMatchGrade(candidate, { title }))
      }
    }
    // 兼容已经能识别的本地篇名和登记过的特殊写法。
    if (!score && names.some((name) => librarySeriesKey(name) === key)) score = 1
    if (!score) continue
    const previous = matches.get(key)
    if (!previous || score > previous.score) matches.set(key, { work, score })
  }
  const [first, second] = [...matches.values()].sort((a, b) => b.score - a.score)
  return first && (!second || first.score > second.score) ? first.work : undefined
}

export function groupLibrarySeries(works: Work[]): Work[][] {
  const live = works.filter((w) => !w.deletedAt)
  const hosts = live.filter((w) => !isLibraryCompanion(w))
  const groups = new Map<string, Work[]>()
  for (const work of live) {
    const companion = isLibraryCompanion(work)
    const host = companion ? findCompanionHost(workNames(work), hosts) : undefined
    const key = host ? librarySeriesKey(host.title) : companion
      ? `extra:${reZeroEntry(work.title) ? librarySeriesKey(work.title) : literalTitle(work.title)}`
      : librarySeriesKey(work.title)
    const group = groups.get(key) ?? []
    group.push(work)
    groups.set(key, group)
  }
  return [...groups.values()].filter((group) => group.length > 1)
}
