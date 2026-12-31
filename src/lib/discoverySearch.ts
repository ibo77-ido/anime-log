import { mediaVersionConflict, type MediaSource } from '../../shared/media-discovery.mjs'
import { fetchBgmSearch, type BgmCard } from './bgmDiscover'
import { type Kind } from './discovery'
import { mediaQuery, publicQueryIssue } from './mediaQuery'
import { availableBookBase, availableSources, biliSelected, canRetrySource, mirrorSelected, retryMediaSource,
  searchBookBase, searchMedia, selectedSources, type SourceUpdate } from './mediaSearch'

export const sourceNames = {
  bgm: 'Bangumi', iqiyi: '爱奇艺聚合', wikidata: '维基数据', wikipedia: '中文维基百科', tvmaze: 'TVmaze',
  openlibrary: 'Open Library', weread: '微信读书 · 书目', wereadNovel: '微信读书 · 网文',
}
export const stateNames = {
  ok: '已返回', empty: '无匹配', network: '网络不可用', timeout: '超时', blocked: '限流或访问受限',
  http: '服务异常', invalid: '响应异常', unconfigured: '未配置本机授权',
}
export interface Lookup {
  kind: Kind; source: MediaSource; mirror: boolean; bili: boolean; extra?: boolean
  update?: SourceUpdate; cards?: BgmCard[]; pending?: boolean; interrupted?: boolean
}
export function lookupPlan(kind: Kind, selected?: MediaSource[], extra = false): Lookup[] {
  if (kind === 'anime') return !selected || selected.includes('bgm') ? [{ kind, source: 'bgm', mirror: false, bili: false }] : []
  const enabled = selected ?? selectedSources(kind)
  return availableSources(kind).filter(s => enabled.includes(s)).map(source => ({ kind, source, extra,
    mirror: source === 'bgm' && mirrorSelected(kind), bili: !extra && source === 'wikidata' && biliSelected(kind) }))
}
export const lookupKey = (task: Lookup) => task.kind + ':' + task.source
export const lookupName = (task: Lookup) => sourceNames[task.source] + (task.mirror ? '（镜像）' : task.bili ? ' + B 站核对' : '')

function failed(task: Lookup, state: SourceUpdate['state']): SourceUpdate {
  return { state, source: task.source, partial: true, items: task.update?.items ?? [], aliases: [],
    firstState: task.update?.firstState ?? task.update?.state, bookBase: task.update?.bookBase }
}

// 每次任务只处理指定的一个来源，使用提交时的线路，不因返回页面或重试而扩大外发范围。
export async function lookupSource(task: Lookup, term: string, signal: AbortSignal): Promise<Lookup | undefined> {
  const { kind, source, update, mirror } = task
  const criteria = mediaQuery('novel', term)
  if (signal.aborted || publicQueryIssue(kind, term)) return
  const done = (next: SourceUpdate, cards = task.cards) => signal.aborted ? undefined
    : { ...task, update: next, cards, pending: false, interrupted: false }
  if (kind === 'anime') {
    if (source !== 'bgm') return
    const timeout = AbortSignal.timeout(5000)
    try {
      const page = await fetchBgmSearch(criteria.title, AbortSignal.any([signal, timeout]))
      const cards = new Map<number, BgmCard>()
      for (const item of page.items) {
        if (!Number.isSafeInteger(item.id) || item.id <= 0 || !criteria.matches({ year: item.date?.slice(0, 4) })) continue
        if (mediaVersionConflict(item, criteria.title)) continue
        if (!cards.has(item.id)) cards.set(item.id, item)
      }
      return done({ ...failed(task, cards.size ? 'ok' : 'empty'), partial: false }, [...cards.values()])
    } catch (e) {
      const reason = String(e)
      return done(failed(task, timeout.aborted || /超时|timeout/i.test(reason) ? 'timeout'
        : /403|429|限流|受限/.test(reason) ? 'blocked' : e instanceof TypeError ? 'network' : 'http'))
    }
  }
  if (!availableSources(kind).includes(source)) return
  let result: SourceUpdate | undefined
  const publish = (u: SourceUpdate) => { result = u }
  try {
    if (!update) await searchMedia(kind, term, [source], signal, publish, undefined, mirror, task.bili)
    else if (availableBookBase(kind, term, update)) await searchBookBase(kind, term, update, signal, publish, mirror)
    else if (canRetrySource(update)) await retryMediaSource(kind, term, update, signal, publish, mirror)
    else return
    return done(result ?? failed(task, 'invalid'))
  } catch {
    return done(failed(task, 'invalid'))
  }
}

// 父层只负责切换到专区。一次性移交原卡，不用标题重搜，也不落盘。
let pendingCard: BgmCard | undefined
export function previewBangumi(card?: BgmCard) { pendingCard = card }
export function currentPreview() { return pendingCard }
