import { activeSourceSeasons, createWork, db, uid } from '@/db'
import { isOwned, matchLabel, readLibrary, seriesHost, sourceMetadata } from '@/lib/libraryIdentity'
import { compareEpisodeRange, matchSearchItems } from '@/lib/crossSource'
import { commitImport } from '@/lib/commitImport'
import { searchFallback } from '@/lib/query'
import { normalizeTitle, reZeroEntry, seriesKey, solidChars } from '@/lib/text'
import { groupLibrarySeries, isLibraryCompanion } from '@/lib/librarySeries'

export { seriesKey }
import { readSeasonNo } from '@/lib/guess'
import { setTotalEps } from '@/lib/progress'
import { clearCompletedResume } from '@/lib/resume'
import { nextSourceLinkAt } from '@/lib/sourceLink'
import { isStandaloneItem } from '@/lib/standalone'
import { enrichItem, keepKnownEpisodes } from '@/lib/enrich'
import { refreshLinkedSeason } from '@/lib/seasonDetails'
import { searchItemScope, withoutSearchScope } from '@/lib/searchScope'
import { searchTitleKey, titleMatchGrade } from '../../shared/search-title.mjs'
import {
  detailPath,
  homeSourceOf,
  iqiyiPageUrl,
  primarySourceKey,
  sourceIdOf,
  sourceItemKey,
  sourceOf,
  sameSourceItem,
  slotOf,
  type Source,
  type SourceSlot,
} from '@/lib/source'
import type { BiliItem, Season } from '@/types'

/**
 * 从标题里取季名：「鬼灭之刃 柱训练篇」→「柱训练篇」。
 *
 * 只从标题取，不接受「这是第几条」这种输入。
 * 原来它收一个 index，取不到季名时就按顺序编「第 N 季」——
 * 于是同一批条目被收进不同位置，就会长出「第 4 季」…「第 10 季」。
 * 检索出来是什么就记什么：标题里没有季名，这里就返回空串，
 * 界面上按真实季号显示「第 N 季」，但**不写进库**。
 */
export function seasonLabelOf(title: string): string {
  const entry = reZeroEntry(title)
  if (entry) return entry.label
  const key = seriesKey(title)
  // 先去掉标点再减系列名，否则「【我推的孩子】第二季」会减出「【】第二季」
  const plain = solidChars(title)
  const rest = key ? plain.replace(key, '') : plain
  const cleaned = rest.replace(/^[\s·・:：\-—~～]+/, '').trim()
  if (cleaned) return cleaned
  const n = readSeasonNo(title)
  if (n) return `第 ${n} 季`
  // 标题就是系列名本身：数据源没给季名，不编
  return ''
}

/**
 * 番外/OVA 的季名：从真名里剥掉**主系列名**，剩下就是它自己的名字。
 *
 * 「沧元图 元初山番外篇」+「沧元图」→「元初山番外篇」。
 *
 * 不能直接用 seasonLabelOf：它减的是 seriesKey，而 seriesKey 会把结尾的
 * 「元初山番外篇」整段当成「XX篇」剥掉，减完只剩「番外篇」——名字就丢了。
 *
 * 先按带空格的原文减（「沧元图前传 东宁府的夏天」要留出「前传 东宁府的夏天」
 * 那个空格，否则字会粘成一坨），原文对不上再退回按去标点后的形式减。
 */
export function extraLabelOf(title: string, mainTitle: string): string {
  const raw = normalizeTitle(title)
  const main = normalizeTitle(mainTitle)
  if (main && raw.includes(main)) {
    const rest = raw
      .split(main)
      .join(' ')
      .replace(/^[\s·・:：,，、\-—~～]+|[\s·・:：,，、\-—~～]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (rest) return rest
  }
  const plain = solidChars(title)
  const mainKey = seriesKey(mainTitle) || solidChars(mainTitle)
  const rest = mainKey ? plain.replace(mainKey, '') : plain
  return rest.trim() || title.trim()
}

export interface SeriesGroup {
  key: string
  items: BiliItem[]
}

function seasonNo(it: BiliItem): number {
  return readSeasonNo(it.title) ?? 0
}

/**
 * 按季号排。没有季号的一律当成第 1 季 —— 标题里不写「第二季」的，
 * 基本都是第一季，它必须排在前面，不能排到最后。
 *
 * 番外 / 剧场版 永远排在正片后面：它不占季号，排进正片中间会打乱「第几季」。
 */
export function sortBySeason(items: BiliItem[]): BiliItem[] {
  return [...items]
    .map((it, i) => ({ it, i, no: seasonNo(it) || 1, extra: isStandaloneItem(it) ? 1 : 0 }))
    .sort((a, b) => a.extra - b.extra || a.no - b.no || a.i - b.i)
    .map((x) => x.it)
}

/**
 * 组内排序：正片按季号在前，番外/OVA 按季号在后。
 * 列表、详情、总览都从这里取顺序，三处才会一致。
 */
export function sortSeasons<T extends { order: number; kind?: 'main' | 'extra' }>(
  seasons: T[]
): T[] {
  return [...seasons].sort(
    (a, b) =>
      (a.kind === 'extra' ? 1 : 0) - (b.kind === 'extra' ? 1 : 0) || a.order - b.order
  )
}

/**
 * 把一部作品的季号重排成「正片 1..N，番外 N+1..」。
 *
 * 番外不占季号，但 order 还得有个值来排顺序；让它统一排在正片之后，
 * 显示层的「第 N 季」才不会跟正片错位。
 */
export async function normalizeSeasonOrder(workId: string): Promise<void> {
  const all = await db.seasons.where('workId').equals(workId).toArray()
  if (!all.length) return
  const now = Date.now()
  const sorted = sortSeasons(all)
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].order !== i + 1) {
      await db.seasons.update(sorted[i].id, { order: i + 1, updatedAt: now })
    }
  }
}

export function groupBySeries(items: BiliItem[]): SeriesGroup[] {
  const map = new Map<string, BiliItem[]>()
  for (const it of items) {
    /*
     * 番外 / OVA / 剧场版 归到**同一个系列组**里。
     *
     * 以前它们被单独拎成一组（「元初山番外篇」自己占一行），列表里一个系列
     * 散成三四块。现在放回同一组，组内由 sortBySeason 把它们排在正片后面，
     * 收录时标 kind='extra' —— 在组里，但不占季号。
     */
    const k = it.seriesTitle || seriesKey(it.title) || it.title
    const arr = map.get(k)
    if (arr) arr.push(it)
    else map.set(k, [it])
  }
  return [...map.entries()].map(([key, its]) => ({ key, items: sortBySeason(its) }))
}

/**
 * 外站聚合的「更新至 N 集」不能当集数上限。
 *
 * 爱奇艺那条聚合接口的 totalNumber 严重滞后：《沧元图》它写 60，优酷实际已 105+。
 * 而 `epCeiling` 在「总数未知」时会拿已播数封顶，于是用户记到 60 集就再也加不上去，
 * 界面还会说他「已追平·等更新」——数据源的一句过期话，变成了本地的硬约束。
 *
 * 所以：外站条目总数未知时，聚合搜索的「更新至60集」只用于展示。
 * 优酷和爱奇艺原站详情核对过的已播数可以单独保存。
 */
export function airedOfItem(it: BiliItem): number | null {
  if (it.source === 'iqiyi' && it.totalEps == null && !it.youkuVerified &&
      !(it.externalVerified && iqiyiPageUrl(it.pageUrl))) return null
  return it.airedEps ?? null
}

export function dedupeRemote(items: BiliItem[]): BiliItem[] {
  const out: BiliItem[] = []
  const at = new Map<string, number>()
  for (const it of items) {
    const k = it.seasonId > 0 ? sourceItemKey(it) : null
    if (!k) {
      out.push(it)
      continue
    }
    const i = at.get(k)
    if (i == null) {
      at.set(k, out.length)
      out.push(it)
      continue
    }
    if (out[i].fromTypoProbe !== it.fromTypoProbe) {
      if (!it.fromTypoProbe) out[i] = it
      continue
    }
    const kept = out[i]
    const sourceCounts = kept.directSearch && k.startsWith('tencent:')
    out[i] = {
      ...kept,
      cover: kept.cover ?? it.cover,
      totalEps: sourceCounts ? kept.totalEps : kept.totalEps ?? it.totalEps,
      airedEps: sourceCounts ? kept.airedEps : kept.airedEps ?? it.airedEps,
      episodes: keepKnownEpisodes(kept.episodes, it.episodes),
      pageUrl: kept.pageUrl ?? it.pageUrl,
      sourceTypeLabel: kept.sourceTypeLabel ?? it.sourceTypeLabel,
      region: kept.region ?? it.region,
    }
  }
  return out
}

const DUB_RE = /中配版|粤配版|台配版|国语版|日语版|普通话版/

export function seriesCollectionItems(items: BiliItem[]): BiliItem[] {
  const noDub = items.filter((it) => !DUB_RE.test(it.title))
  return noDub.length ? noDub : items
}

/**
 * 把一个系列的多个篇一次收进库：一个 Work，多个 Season。
 * 配音版本（中配/粤配）不算独立季度，会被排除；除非整组只有配音版。
 */
export async function addSeriesToLibrary(
  items: BiliItem[]
): Promise<{ workId: string; count: number }> {
  return collectSeriesItems(await Promise.all(dedupeRemote(items).map((it) => enrichItem(it))))
}

// 一次整组收录/补季中的新条目还不在库内索引里，必须互相核对。
function checkSelectedItems(items: BiliItem[]) {
  for (const [i, item] of items.entries()) {
    for (const prior of items.slice(0, i)) {
      if (slotOf(item) === slotOf(prior)) continue
      if (compareEpisodeRange(prior, item) || compareEpisodeRange(item, prior) ||
          matchSearchItems([prior, item]).has(item)) {
        throw new Error(`「${prior.title}」和「${item.title}」的内容可能重叠，请逐条核对后收录`)
      }
    }
  }
}

/** 用已经预览的资料入库，已收录的条目仍可作为补季时的归组依据。 */
export async function collectSeriesItems(items: BiliItem[]): Promise<{ workId: string; count: number }> {
  const enriched = dedupeRemote(items)
  return db.transaction('rw', db.works, db.seasons, db.logs, db.graves, async () => {
    const { index, works } = await readLibrary()
    const ids = new Set<string>()
    const fresh = enriched.filter(it => {
      const hit = index.match(it)
      if (hit) ids.add(hit.entry.work.id)
      else {
        const host = seriesHost(it, works)
        if (host) ids.add(host.id)
      }
      if (hit && !isOwned(hit)) throw new Error(`${matchLabel(hit)}，请单独预览`)
      return !hit
    })
    const workId = [...ids][0] ?? ''
    if (!fresh.length) return { workId, count: 0 }
    if (ids.size > 1) throw new Error('已选条目分属多部作品，请逐条确认归属')
    if (ids.size === 1) {
      const { added } = await writeAppendSeasons(workId, fresh)
      return { workId, count: added.length }
    }
    checkSelectedItems(fresh)
    return writeCollectedSeries(fresh)
  })
}

/** 单条预览和导入共用写入事务，不能按入口改变条目类型。 */
export async function collectSearchItem(it: BiliItem, separate = false, options?: {
  watchedEps?: number; onCreated?: (id: string) => void
}): Promise<boolean> {
  const watchedEps = options?.watchedEps ?? null
  if (watchedEps != null && (!it.detailsCheckedAt || !Number.isSafeInteger(watchedEps) || watchedEps < 1 || watchedEps > 9999999)) {
    throw new Error('请先核对原条目和已看进度。')
  }
  let created: string | undefined
  const result = await commitImport([{ item: it, watchedEps, separate }], undefined, undefined, id => { created = id })
  if (result.review?.length) throw new Error(result.review[0].reason)
  if (created && result.seasons === 1) options?.onCreated?.(created)
  return result.seasons > 0
}

async function writeCollectedSeries(items2: BiliItem[]): Promise<{ workId: string; count: number }> {
  const base = seriesCollectionItems(items2)
  /*
   * 番外/OVA 跟正片收进**同一部作品**（同一个分组），只是不占季号：
   * sortBySeason 把它们排在正片后面，写入时标 kind='extra'。
   * 拆成独立作品会把列表拆散——一个系列就该在一个组里。
   */
  const sorted = sortBySeason(base)
  const first = sorted[0]
  const title = first.seriesTitle || seriesKey(first.title) || first.title

  const { work, season } = await createWork({
    title,
    titleOriginal: sorted.length === 1 ? first.originalTitle : null,
    aliases: sorted.length === 1 ? first.catalogAliases : undefined,
    type: first.type,
    totalEps: first.totalEps,
    airedEps: airedOfItem(first),
    coverUrl: first.cover,
    source: first.source ?? 'bili',
    // 外站季的 qipuId 不是 B 站 id，只写 sourceId，别污染 biliSeasonId
    biliSeasonId: first.source === 'iqiyi' ? null : first.seasonId,
    sourceId: first.seasonId,
    yearSeason: first.yearSeason,
    episodes: first.episodes ?? null,
    pageUrl: first.pageUrl,
    sourceTypeLabel: first.sourceTypeLabel,
    syncedAt: first.detailsCheckedAt,
    status: 'wish',
    kind: isStandaloneItem(first) ? 'extra' : 'main',
    origin: first.region ?? null,
  })

  // 第一季的标签也要按系列名修一下
  await db.seasons.update(season.id, {
    ...sourceMetadata(first),
    label: isStandaloneItem(first) ? extraLabelOf(first.title, title) : seasonLabelOf(first.title),
    sourceId: first.seasonId,
  })

  const now = Date.now()
  for (let i = 1; i < sorted.length; i += 1) {
    const it = sorted[i]
    const row: Season = {
      id: uid('s_'),
      workId: work.id,
      label: isStandaloneItem(it) ? extraLabelOf(it.title, title) : seasonLabelOf(it.title),
      order: i + 1,
      totalEps: it.totalEps,
      airedEps: airedOfItem(it),
      watchedEps: 0,
      status: 'wish',
      prevStatus: null,
      startedAt: null,
      finishedAt: null,
      lastWatchedAt: null,
      updatedAt: now,
      biliSeasonId: it.source === 'iqiyi' ? null : it.seasonId,
      sourceId: it.seasonId,
      ...sourceMetadata(it),
      coverUrl: it.cover,
      source: it.source ?? 'bili',
      episodes: it.episodes ?? null,
      pageUrl: it.pageUrl,
      sourceTypeLabel: it.sourceTypeLabel,
      syncedAt: it.detailsCheckedAt,
      totalEpsManual: false,
      // 番外/OVA 不占季号，但仍在这个作品组里
      kind: isStandaloneItem(it) ? 'extra' : 'main',
    }
    await db.seasons.add(row)
  }
  await normalizeSeasonOrder(work.id)

  return { workId: work.id, count: sorted.length }
}

/**
 * 手动输入了一个番外名字，但正片系列已经在库里。
 *
 * 原来的重名拦截对「沧元图 元初山番外篇」也一刀切，提示「库里已经有沧元图了」，
 * 结果是番外根本加不进来——用户看到的就是「番外合并不进同一系列」。
 * 这里不新建作品，直接作为 extra 季并回那一组：不占季号、显示自己的名字。
 * 只认标题里明确写着番外 / OVA / 剧场版的名字，拿不准的维持原来的拦截。
 */
export async function addManualExtra(
  workId: string,
  mainTitle: string,
  title: string,
  totalEps: number | null
): Promise<Season | null> {
  if (!isStandaloneItem({ title })) return null
  const all = await db.seasons.where('workId').equals(workId).toArray()
  const label = extraLabelOf(title, mainTitle)
  // 同一条番外手工输了两遍，别在组里留下两条一样的
  if (all.some((s) => s.kind === 'extra' && solidChars(s.label ?? '') === solidChars(label))) {
    return null
  }
  const now = Date.now()
  const row: Season = {
    id: uid('s_'),
    workId,
    label,
    order: all.length + 1,
    totalEps,
    airedEps: null,
    watchedEps: 0,
    status: 'wish',
    prevStatus: null,
    startedAt: null,
    finishedAt: null,
    lastWatchedAt: null,
    updatedAt: now,
    biliSeasonId: null,
    sourceId: null,
    source: 'bili',
    episodes: null,
    kind: 'extra',
  }
  await db.seasons.add(row)
  await normalizeSeasonOrder(workId)
  await db.works.update(workId, { updatedAt: now })
  return row
}

/**
 * 把新的季度补进已有的作品下。
 * 已经在库里的（同一个 B 站条目）会被跳过，返回真正新增的那些。
 */
export async function appendSeasons(
  workId: string,
  items: BiliItem[]
): Promise<{ added: BiliItem[]; foreign: BiliItem[] }> {
  const enriched = await Promise.all(dedupeRemote(items).map((it) => enrichItem(it)))
  return db.transaction('rw', db.works, db.seasons, db.logs, db.graves, () => writeAppendSeasons(workId, enriched))
}

async function writeAppendSeasons(workId: string, enriched: BiliItem[]): Promise<{ added: BiliItem[]; foreign: BiliItem[] }> {
  const seasons = await db.seasons.where('workId').equals(workId).toArray()
  // 番外的季名要拿主系列名去剥（「元初山番外篇」→「元初山番外篇」，而不是「番外篇」）
  const work = await db.works.get(workId)
  if (!work || work.deletedAt) return { added: [], foreign: [] }
  const mainTitle = work?.title ?? ''
  const { index } = await readLibrary()
  /*
   * 判重要两道：① 同一个外部条目（来源 + id）
   * ② 算出来会重名的季——老季没有 sourceId（手动添加、外站聚合）时只能按季名认。
   *
   * ②只认「有名字的季名」（第二季、柱训练篇、番外篇）。「第 1 季」这种纯序号不算数：
   * 手动加的作品默认季名就是它，拿它判重会把正常补季挡掉（补进来的外站季就没法落库了）。
   */
  const usedNames = new Set(
    seasons.map((s) => s.label).filter((l): l is string => !!l && !isOrdinalLabel(l))
  )
  const fresh = sortBySeason(
    enriched.filter(
      (it) =>
        !DUB_RE.test(it.title) &&
        !index.match(it) &&
        /*
         * 跨源也要判重：这个系列已经收了「第 1 季」，别家的第 1 季就不是新季。
         * 只按「来源 + id」判的话，换源补季会把同一季再收一遍。
         */
        !matchSeason(seasons, it) &&
        !usedNames.has(seasonLabelOf(it.title))
    )
  )
  if (!fresh.length) return { added: [], foreign: [] }
  checkSelectedItems(fresh)

  /*
   * 同一个系列应该共用一个源：补进来的季如果来自别家，说明这一批是「主源实在没有」
   * 才混的。告诉调用方，让它明说一句——混源本身不是罪，悄悄混才是。
   */
  const home = homeSourceOf(seasons)
  const foreign = home ? fresh.filter((it) => slotOf(it) !== home) : []

  let order = seasons.reduce((m, s) => Math.max(m, s.order), 0)
  const now = Date.now()

  for (const it of fresh) {
    order += 1
    await db.seasons.add({
      id: uid('s_'),
      workId,
      // 番外要按主系列名剥（否则「元初山番外篇」会被算成「番外篇」）
      label: isStandaloneItem(it)
        ? extraLabelOf(it.title, mainTitle)
        : seasonLabelOf(it.title),
      order,
      totalEps: it.totalEps,
      airedEps: airedOfItem(it),
      watchedEps: 0,
      status: 'wish',
      prevStatus: null,
      startedAt: null,
      finishedAt: null,
      lastWatchedAt: null,
      updatedAt: now,
      biliSeasonId: it.source === 'iqiyi' ? null : it.seasonId,
      sourceId: it.seasonId,
      ...sourceMetadata(it),
      coverUrl: it.cover,
      source: it.source ?? 'bili',
      episodes: it.episodes ?? null,
      pageUrl: it.pageUrl,
      sourceTypeLabel: it.sourceTypeLabel,
      syncedAt: it.detailsCheckedAt,
      totalEpsManual: false,
      // 番外/OVA 跟正片在同一组里，但不占季号
      kind: isStandaloneItem(it) ? 'extra' : 'main',
    })
  }

  await db.works.update(workId, { updatedAt: now })
  // 兜底：万一还是钻进来一条重复（比如季名算得不一样），当场并掉，别等体检
  await dedupeSeasons(workId)
  // 并完可能把番外排到了正片中间，重新摆回「正片 1..N，番外 N+1..」
  await normalizeSeasonOrder(workId)
  return { added: fresh, foreign }
}

/**
 * 拿系列名去**指定的那个源**搜，只要同系列的条目。
 *
 * 原来是写死 B 站的：于是 Bangumi 来源的作品一补季就混进 B 站条目，
 * 同一部作品里一半 bgm 一半 bili。同一个系列就该在同一个源里找齐。
 */
async function searchSeriesOutcome(
  title: string,
  source: SourceSlot
): Promise<{ items: BiliItem[]; error: string | null }> {
  const key = seriesKey(title) || title
  // 聚合接口里的其他平台不能终止原平台的换词回退。
  const out = await searchFallback(seriesSearchEndpoint(source), key, undefined, {
    acceptItem: (it) => slotOf(it) === source && ((seriesKey(it.title) || it.title) === key ||
      it.seriesTitle === key || !!it.catalogAliases?.some(alias => alias.endsWith('篇章') && searchItemScope({ ...it, title: alias }).base === searchTitleKey(key))),
  })
  return { items: dedupeRemote(out.items), error: out.error }
}

export async function searchSeries(title: string, source: SourceSlot = 'bili'): Promise<BiliItem[]> {
  return (await searchSeriesOutcome(title, source)).items
}

const seriesSearchEndpoint = (source: SourceSlot) => `/api/${source === 'youku' ? 'iqiyi' : source}/search`

function seriesSearchOrder(home: SourceSlot): SourceSlot[] {
  if (home === 'bili') return ['bili', 'bgm']
  if (home === 'bgm') return ['bgm', 'bili']
  return [home, 'bili', 'bgm']
}

/**
 * 搜索结果这一条在系列里是**第几季**。
 *
 * 和 `readSeasonNo` 的区别：它只认名字里写着的「第 N 季」；
 * 这里再多认一种——**名字就是系列名本身**（「葬送的芙莉莲」）就是第一季。
 * 「鬼灭之刃 刀匠村篇」这种带篇名又没编号的认不出，返回 null，
 * 交给「来源 + id」去对，绝不硬猜。
 */
export function itemSeasonNo(it: BiliItem): number | null {
  const n = readSeasonNo(it.title)
  if (n != null) return n
  const chapter = it.catalogAliases?.find(alias => alias.endsWith('篇章'))
  if (chapter) return searchItemScope({ ...it, title: chapter }).season
  if (isStandaloneItem(it)) return null
  const bare = solidChars(it.title)
  const key = seriesKey(it.title) || it.title
  return bare === key ? 1 : null
}

/**
 * 库里这一季是**第几季**。
 *
 * 季名里写着「第 2 季」「第二季」就是 2；季名是空的（数据源标题里就没有季名）
 * 就按它现在的季号算——那正是界面上显示的「第 N 季」。
 * 季名是「柱训练篇」这种篇名的话，季号无从得知，返回 null。
 */
export function seasonNoOf(s: Pick<Season, 'label' | 'entryTitle' | 'order'>): number | null {
  if (s.entryTitle && isUnresolvedEntryTitle(s.label)) return readSeasonNo(normalizeTitle(s.entryTitle))
  const n = readSeasonNo(s.label ?? '')
  if (n != null) return n
  return (s.label ?? '').trim() ? null : s.order
}

/**
 * 搜索结果里的某一条，对应库里哪一季。
 *
 * 这正是「重新检索找不到《葬送的芙莉莲 第二季》」的根：
 * 旧代码靠 `s.label.includes('第2季')` 判，而源给的名字是「第二季」（中文数字），
 * 一条都对不上。季号是同一件事的两种写法，不能拿字符串比。
 *
 * 三道，从严到松：
 *   ① 同一个外部条目（来源 + id）—— 硬证据
 *   ② 同一个系列的第 N 季 —— 「第 2 季」和「第二季」是同一季，跨源也是同一季
 *   ③ 番外按名字 —— 番外不占季号，只能认名字
 */
export function matchSeason(seasons: Season[], it: BiliItem): Season | null {
  const byId = seasons.find((s) => sameSourceItem(s, it) || s.sourceLinks?.some(link => link.key === sourceItemKey(it)))
  if (byId) return byId

  if (isStandaloneItem(it)) {
    const name = solidChars(seasonLabelOf(it.title) || extraLabelOf(it.title, ''))
    if (!name) return null
    return (
      seasons.find(
        (s) => s.kind === 'extra' && solidChars(s.label ?? '') === name
      ) ?? null
    )
  }

  const no = itemSeasonNo(it)
  if (no == null) return null
  const same = seasons.filter((s) => s.kind !== 'extra' && seasonNoOf(s) === no)
  if (same.length === 1) return same[0]
  /*
   * 库里同号季不止一条（就是之前那个 bug 造出来的），
   * 那就挑集数对得上的——集数是硬指标，季号是它自己的说法。
   */
  if (same.length > 1 && it.totalEps != null) {
    return same.find((s) => s.totalEps === it.totalEps) ?? null
  }
  return null
}

function numberedSeriesSeason(base: string, item: BiliItem): number | null {
  const name = item.title.normalize('NFKC').trim()
  if (item.type !== 'tv' || item.fromTypoProbe || !/第\s*[一二三四五六七八九十\d]+\s*季$/u.test(name)) return null
  const { season, part } = searchItemScope(item)
  return season && !part && titleMatchGrade(base, { title: withoutSearchScope(name) }) >= 2 ? season : null
}

/** 这个作品下还没收录的季度 */
export async function findMissingSeasons(
  workId: string,
  title: string
): Promise<{ items: BiliItem[]; error: string | null; mixed: boolean }> {
  const seasons = await db.seasons.where('workId').equals(workId).toArray()
  const home = homeSourceOf(seasons) ?? 'bili'
  /** 缺的季：库里的判定一律走 matchSeason，不再只是「来源 + id」 */
  const missingOf = (items: BiliItem[]) =>
    items.filter(
      (it) =>
        !matchSeason(seasons, it) &&
        !DUB_RE.test(it.title) &&
        // 番外不算「缺的季度」：补季只补正片，番外要收就整组收录或单独收
        !isStandaloneItem(it)
    )

  /*
   * 同源优先：这个系列一开始是哪家收的，就先去哪家找齐。
   *
   * 但「主源有结果」≠「主源找得齐」。《葬送的芙莉莲》在 B 站只买了两季，
   * 第三季（黄金乡篇）和 2026 年的第二季只挂在 Bangumi 上——旧逻辑只要 B 站
   * 返回了东西就再也不问别家，结果「补齐缺的季度」永远说「都收齐了」。
   * 现在改成：主源**没有可补的季**时才去问另一家，补进来的会标明是别家的。
   */
  let error: string | null = null
  let verifyAtHome = false
  for (const src of seriesSearchOrder(home)) {
    const out = await searchSeriesOutcome(title, src)
    error ??= out.error
    let missing = missingOf(out.items)
    if (src === home) verifyAtHome = !out.error && home !== 'bili' && home !== 'bgm'
    if (!missing.length) continue

    if (src !== home && verifyAtHome) {
      const base = normalizeTitle(withoutSearchScope(title.normalize('NFKC')))
      const clues = sortBySeason(missing).map((item) => ({ item, number: numberedSeriesSeason(base, item) }))
      const chosen = clues.find((hit) => hit.number != null && !clues.some((other) => other !== hit && other.number === hit.number))
      if (chosen?.number != null) {
        const { item: clue, number } = chosen
        const year = clue.yearSeason?.match(/^\d{4}/)?.[0]
        // 只用另一个来源明确给出的季号补查一次，失败时不丢弃兜底候选。
        const checked = await searchFallback(seriesSearchEndpoint(home), `${base} 第${number}季`, AbortSignal.timeout(3500), {
          singleRequest: true,
          acceptItem: (it) => {
            const released = it.yearSeason?.match(/^\d{4}/)?.[0]
            return slotOf(it) === home && numberedSeriesSeason(base, it) === number && (!year || !released || year === released)
          },
        })
        const verified = missingOf(dedupeRemote(checked.items))
        if (verified.length === 1) missing = missing.map((it) => it === clue ? verified[0] : it)
      }
    }
    return { items: sortBySeason(missing), error: null, mixed: missing.some((it) => slotOf(it) !== home) }
  }
  return { items: [], error, mixed: false }
}

/**
 * 季名是不是「纯序号」——「第 1 季」「第 12 季」这种自动生成的。
 *
 * 只有这种季名才可以按当前季号重写：它本来就是对序号的复述，
 * 序号变了它就该跟着变。「柱训练篇」「第二季」是人给的名字，一律不碰。
 */
export function isOrdinalLabel(label: string | null | undefined): boolean {
  return /^\s*第\s*\d+\s*季\s*$/.test(label ?? '')
}

export function isUnresolvedEntryTitle(label: string): boolean {
  return !label?.trim() || isOrdinalLabel(label) || /^(剧场版|劇場版|电影|番外|OVA|OAD)$/i.test(label.trim())
}

/**
 * 显示用的季名。
 *
 * 库里存的永远是数据源的原话（可能是「柱训练篇」，也可能是空——标题里就没有季名）。
 * 空名和纯序号在这里按**当前**季号现算，所以季号重排之后显示自动跟着对，
 * 不用回头改库里的数据。显示归显示，数据归数据。
 */
export function displayLabel(s: Pick<Season, 'label' | 'entryTitle' | 'order' | 'kind'>): string {
  const raw = (s.label ?? '').trim()
  if (s.entryTitle && isUnresolvedEntryTitle(raw)) return s.entryTitle
  /*
   * 番外/OVA 不占季号，永远显示它自己的名字。
   * 它跟正片在同一个组里，但「第 4 季」这种叫法只属于正片。
   */
  if (s.kind === 'extra') return raw || '番外'
  if (!raw || isOrdinalLabel(raw)) return `第 ${s.order} 季`
  return raw
}

/**
 * 一季在外部世界里的身份。
 *
 * 有数据源 id 就用 `来源:id`；老数据没有 id（手动添加、外站聚合）才退到季名。
 *
 * 只有「有名字的季名」才算身份证据。「第 1 季」「第 2 季」是序号不是名字：
 * 上一轮这里拿它判重，结果把同一部作品下两个不同的季（都恰好叫「第 1 季」）
 * 当成重复并掉了。没证据就不判重——返回只跟自己相等的 key，宁可少并一次。
 */
export function seasonKeyOf(s: Season): string {
  const key = primarySourceKey(s)
  if (key) return key
  const name = isUnresolvedEntryTitle(s.label) ? '' : searchTitleKey(s.label)
  return name ? `label:${name}` : `self:${s.id}`
}

/**
 * 把 lose 这季并进 keep：进度取大、缺的字段补上、日志挂到 keep 上，然后删掉 lose。
 *
 * 为什么进度取大而不是相加：两季其实是同一季的两次收录，10 + 10 不是「看了 20 集」。
 * 日志要跟着走——那是观看记录，不是这一季的私有财产，删季不该顺手删掉历史。
 * 最后写一块墓碑：只在自己库里消失，别的设备一次同步又会把它送回来。
 */
export async function absorbSeason(keep: Season, lose: Season, now: number): Promise<void> {
  const keepId = sourceIdOf(keep)
  const loseId = sourceIdOf(lose)
  /*
   * 分集是**条目的属性**，不是这一季的私有财产：
   * 留下来的那条如果没有条目 id，它手里的分集就没有出处（多半是从别季抄来的），
   * 这时候要连身份一起采用有 id 的那份，分集也得跟着用那份的。
   * 否则「第 2 季」并完之后仍然挂着第一季的 28 个标题——集数名不对的根源之一。
   */
  const adoptLose = keepId == null && loseId != null
  const sourcePatch = {
    sourceId: keepId ?? loseId,
    pageUrl: adoptLose || (keepId === loseId && sourceOf(keep) === sourceOf(lose)) ? keep.pageUrl ?? lose.pageUrl : keep.pageUrl,
    source: adoptLose ? (lose.source ?? keep.source) : keep.source,
    biliSeasonId: keep.biliSeasonId ?? lose.biliSeasonId,
  }
  const keptKey = primarySourceKey(sourcePatch)
  let sourceLinkAt = keep.sourceLinkAt
  const links = new Map((keep.sourceLinks ?? []).map(link => [link.key, link]))
  for (const link of lose.sourceLinks ?? []) {
    // 另一季的旧副本不是对本季已解除来源的重新确认。
    if (link.key === keptKey || (keep.sourceLinkAt?.[link.key] && !links.has(link.key))) continue
    const previous = links.get(link.key)
    if (previous && (previous.start !== link.start || previous.end !== link.end)) throw new Error('两条记录的分篇范围不同，请先核对来源')
    if (!keep.sourceLinkAt?.[link.key]) {
      links.set(link.key, link)
      const at = !previous && lose.sourceLinkAt?.[link.key]
      if (at) sourceLinkAt = { ...sourceLinkAt, [link.key]: at }
    }
  }
  if (keptKey && links.delete(keptKey)) {
    sourceLinkAt = { ...sourceLinkAt, [keptKey]: nextSourceLinkAt(keep, now, keptKey) }
  }
  const totalEps = adoptLose ? (lose.totalEps ?? keep.totalEps) : (keep.totalEps ?? lose.totalEps)
  if (totalEps != null && [...links.values()].some(link => (link.end ?? 0) > totalEps)) {
    throw new Error('合并后总集数小于已关联的分篇范围，请先核对来源')
  }
  const watchedEps = Math.max(keep.watchedEps, lose.watchedEps)
  // 其中一份标了「看完」就按看完算，别因为留下了进度相等的那份把状态丢了
  const status = lose.status === 'done' || keep.status === 'done' ? 'done'
    : keep.watchedEps === 0 ? lose.status : keep.status
  const lastWatchedAt = Math.max(keep.lastWatchedAt ?? 0, lose.lastWatchedAt ?? 0) || null
  const startedAt = keep.startedAt ?? lose.startedAt
  const finishedAt = keep.finishedAt ?? lose.finishedAt
  const progressChanged = watchedEps !== keep.watchedEps || status !== keep.status ||
    lastWatchedAt !== keep.lastWatchedAt || startedAt !== keep.startedAt || finishedAt !== keep.finishedAt
  const resume = (lose.resumeAt ?? 0) > (keep.resumeAt ?? 0) ? lose : keep
  const logs = await db.logs.where('seasonId').equals(lose.id).toArray()
  // 归并是一次新操作；进度、改挂日志和季墓碑应在同一个增量窗口里同步。
  const previousAt = Math.max(keep.updatedAt, lose.updatedAt, keep.progressAt ?? 0, lose.progressAt ?? 0, resume.resumeAt ?? 0)
  const at = Math.max(now, logs.reduce((latest, log) => Math.max(latest, log.updatedAt ?? 0, log.at), previousAt) + 1)
  if (logs.length) await db.logs.bulkPut(logs.map(log => ({ ...log, seasonId: keep.id, updatedAt: at })))
  await db.seasons.update(keep.id, {
    watchedEps,
    status,
    ...(resume === lose ? { resume: lose.resume, resumeAt: lose.resumeAt } : {}),
    ...clearCompletedResume(resume, watchedEps, status, at),
    ...(progressChanged && { progressAt: at }),
    totalEps,
    airedEps: adoptLose ? (lose.airedEps ?? keep.airedEps) : (keep.airedEps ?? lose.airedEps),
    episodes: adoptLose
      ? lose.episodes?.length
        ? lose.episodes
        : keep.episodes
      : keep.episodes?.length
        ? keep.episodes
        : lose.episodes,
    coverUrl: keep.coverUrl ?? lose.coverUrl,
    ...sourcePatch,
    ...((keep.sourceLinks || lose.sourceLinks) && { sourceLinks: [...links.values()] }),
    ...(sourceLinkAt && { sourceLinkAt }),
    ...(adoptLose && { sourceTitle: lose.sourceTitle, sourceSeriesTitle: lose.sourceSeriesTitle, sourceAliases: lose.sourceAliases, mediaType: lose.mediaType, sourceYear: lose.sourceYear }),
    sourceTypeLabel: adoptLose ? lose.sourceTypeLabel : keep.sourceTypeLabel,
    lastWatchedAt,
    startedAt,
    finishedAt,
    updatedAt: at,
  })
  await db.seasons.delete(lose.id)
  await db.graves.put({ id: lose.id, at, kind: 'season' })
}

/**
 * 清掉一个作品里重复收录的季。
 *
 * 场景就是用户遇到的：《沧元图》被收过两次、又用「合并同系列」并成一部，
 * 于是同一部作品下有 10 季——其中 7 季是同样的三个条目，只是季名被按序号
 * 改成了「第 4 季」…「第 10 季」。季度总览里看到的就是这些根本不存在的季。
 *
 * 留哪一季：进度最多的（观众真正用过的那份），并列时留分集更全、季号更靠前的。
 * 然后重排季号 1..N，不留空洞。
 */
export interface SeasonDupGroup {
  /** 留下的那一份 */
  keep: Season
  /** 会被并掉的那几份 */
  lose: Season[]
}

/**
 * 按身份键把「同一季」分组，并定出留哪一份。
 *
 * 这是判重的**唯一**判定处：体检（只报告）和确认面板（逐条修）都从这里拿结论，
 * 免得「面板说会并这两条、真跑的时候并的是另外两条」。
 */
export function groupSameSeason(seasons: Season[]): SeasonDupGroup[] {
  const groups = new Map<string, Season[]>()
  for (const s of seasons) {
    const k = seasonKeyOf(s)
    const arr = groups.get(k)
    if (arr) arr.push(s)
    else groups.set(k, [s])
  }
  const out: SeasonDupGroup[] = []
  for (const arr of groups.values()) {
    if (arr.length < 2) continue
    const [keep, ...lose] = [...arr].sort(
      // 先留季号最靠前的那份：季名是它带来的（「第 1 季」而不是「第 4 季」），
      // 进度不靠它保——absorbSeason 会取大。季号相同才比进度。
      (a, b) => a.order - b.order || b.watchedEps - a.watchedEps
    )
    out.push({ keep, lose })
  }
  return out
}

/**
 * 季号重排成 1..N。
 *
 * 并掉几季之后会留下 1、3、5 这样的空洞，季号是排序的唯一依据。
 * 季名**不动**——看着像「过期」的「第 7 季」不一定过期，缺了中间几季时
 * 第 1、第 3 季都在库里，把「第 3 季」按位置改成「第 2 季」就是编数据了。
 */
async function resequenceSeasons(workId: string, now: number): Promise<void> {
  const left = (await db.seasons.where('workId').equals(workId).toArray()).sort(
    (a, b) => a.order - b.order
  )
  for (let i = 0; i < left.length; i += 1) {
    if (left[i].order !== i + 1) {
      await db.seasons.update(left[i].id, { order: i + 1, updatedAt: now })
    }
  }
}

/**
 * 按点名要并掉的季执行判重。
 *
 * 和 `dedupeSeasons` 的区别只在**输入**：那边是「把这个作品里所有重复的都并掉」，
 * 这边是「只并这几条」——确认面板上用户取消勾选的那些必须真的不动。
 * 每一条都重新读库、重新分组，所以列表上的旧快照过期了也不会并错。
 */
export async function mergeSeasonDupes(loseIds: string[]): Promise<number> {
  if (!loseIds.length) return 0
  const now = Date.now()
  const touched = new Set<string>()
  let dropped = 0
  for (const id of loseIds) {
    const lose = await db.seasons.get(id)
    if (!lose) continue
    const sibs = await db.seasons.where('workId').equals(lose.workId).toArray()
    const group = groupSameSeason(sibs).find((g) => g.lose.some((s) => s.id === id))
    // 已经不重复了（别的路径先并掉了）就跳过，别把留下的那份也并掉
    if (!group) continue
    await absorbSeason(group.keep, lose, now)
    touched.add(lose.workId)
    dropped += 1
  }
  for (const workId of touched) {
    await resequenceSeasons(workId, now)
    await db.works.update(workId, { updatedAt: now })
  }
  return dropped
}

export async function dedupeSeasons(workId: string): Promise<{ dropped: number; kept: number }> {
  const seasons = await db.seasons.where('workId').equals(workId).toArray()
  if (seasons.length < 2) return { dropped: 0, kept: seasons.length }

  const lose = groupSameSeason(seasons).flatMap((g) => g.lose.map((s) => s.id))
  const dropped = await mergeSeasonDupes(lose)
  const kept = await db.seasons.where('workId').equals(workId).count()
  return { dropped, kept }
}

/**
 * 把库里同系列但被拆成多个作品的情况合并到一个作品下。
 * 多余的作品进回收站，它们的季度挪到主作品名下。
 */
export async function mergeSameSeries(workId: string): Promise<number> {
  const work = await db.works.get(workId)
  if (!work) return 0

  const all = await db.works.filter((w) => !w.deletedAt).toArray()
  const siblings = (groupLibrarySeries(all).find((group) => group.some((w) => w.id === workId)) ?? [])
    .filter((w) => w.id !== workId)
  if (!siblings.length) return 0
  return mergeWorksInto(
    workId,
    siblings.map((w) => w.id)
  )
}

/**
 * 把点名的几部作品并进 `workId` 名下。
 *
 * 和 `mergeSameSeries` 的分工：那个按系列名自己找兄弟（一键、不看人），
 * 这个只搬你点过名的那几部——确认面板上取消勾选的作品必须真的留在原地。
 * 搬完各自为空的那些作品软删除（留墓碑，别让同步送回来）。
 */
export async function mergeWorksInto(workId: string, siblingIds: string[]): Promise<number> {
  return db.transaction('rw', db.works, db.seasons, db.logs, db.graves, () => mergeWorksInTransaction(workId, siblingIds))
}

async function mergeWorksInTransaction(workId: string, siblingIds: string[]): Promise<number> {
  const work = await db.works.get(workId)
  if (!work || work.deletedAt || !siblingIds.length) return 0
  const sibs = siblingIds.includes(workId) ? siblingIds.filter((id) => id !== workId) : siblingIds
  if (!sibs.length) return 0

  const ownSeasons = await db.seasons.where('workId').equals(workId).toArray()
  let order = ownSeasons.reduce((m, s) => Math.max(m, s.order), 0)
  const now = Date.now()
  let moved = 0
  const bySourceTitle = (original: typeof work, s: Season, count: number): Partial<Season> => count === 1 ? {
    entryTitle: s.entryTitle || original.title,
    ...(isLibraryCompanion(original) ? { kind: 'extra' } : {}),
    ...(original.type === 'movie' && !s.sourceTypeLabel ? { sourceTypeLabel: '电影' } : {}),
    ...(!s.coverUrl && original.coverUrl ? { coverUrl: original.coverUrl } : {}),
  } : {}
  const workNameForMain = ownSeasons.length === 1 ? bySourceTitle(work, ownSeasons[0], 1) : null
  /*
   * 搬之前先记下主作品已经有哪些季：同一个条目已经在里面的，不能再搬进来。
   *
   * 原来是无条件搬 + 按新序号重命名（seasonLabelOf 在标题就是一串纯系列名时
   * 会退到「第 N 季」），所以同一季被收过两次、再用这里合并，就会凭空长出
   * 「第 7 季」「第 10 季」——用户看到的《沧元图》10 季就是这么来的。
   */
  const byKey = new Map(ownSeasons.map((s) => [seasonKeyOf(s), s]))

  for (const sid of sibs) {
    const sib = await db.works.get(sid)
    if (!sib || sib.deletedAt) continue
    const ss = await db.seasons.where('workId').equals(sib.id).toArray()
    ss.sort((a, b) => a.order - b.order)
    for (const s of ss) {
      const k = seasonKeyOf(s)
      const known = byKey.get(k)
      if (known) {
        // 同一季已经在了：进度并过去，这一季本身不再搬
        await absorbSeason(known, s, now)
        byKey.set(k, (await db.seasons.get(known.id)) ?? known)
        moved += 1
        continue
      }
      order += 1
      const movedSeason = { ...bySourceTitle(sib, s, ss.length), workId, order, updatedAt: now }
      await db.seasons.update(s.id, movedSeason)
      byKey.set(k, { ...s, ...movedSeason })
      moved += 1
    }
    await db.works.update(sib.id, { deletedAt: now, updatedAt: now })
  }

  if (moved && workNameForMain && order > 1) {
    await db.seasons.update(ownSeasons[0].id, { ...workNameForMain, updatedAt: now })
  }
  if (moved) await normalizeSeasonOrder(workId)
  await db.works.update(workId, { updatedAt: now })
  return moved
}


/**
 * 把混在正片作品里的独立作品季拆出去，各自成为一部作品。
 *
 * 场景：早期归组规则把《沧元图 元初山番外篇》的「番外篇」剥掉，
 * 于是它和正片同名、被当成「一季」收进了《沧元图》——5 季里有 2 季其实是番外。
 * 判定依据是 Bangumi 数据源的真实 tags（番外 / OVA / 剧场版），不靠标题猜。
 *
 * 拆的时候：
 * - season 的 id 不变 → 进度日志按 seasonId 归属，自动跟着走，统计不会丢
 * - 保留 watchedEps / status / 起止时间 / 集数 / 封面 / 分集 / 来源 id
 * - 原作品里剩下的季重新排 1..N；新作品只有一季，label 用「番外篇」之类
 *
 * @param plans 季 id →  dataSource 返回的真实标题
 * @returns 拆出去的季数
 */
export async function splitStandaloneSeasons(
  plans: { seasonId: string; title: string }[]
): Promise<number> {
  if (!plans.length) return 0
  const now = Date.now()
  let moved = 0

  await db.transaction('rw', db.works, db.seasons, async () => {
    // 先按原作品分组，拆完一组重排一次该组的季号
    const byWork = new Map<string, typeof plans>()
    for (const p of plans) {
      const s = await db.seasons.get(p.seasonId)
      if (!s) continue
      const arr = byWork.get(s.workId) ?? []
      arr.push(p)
      byWork.set(s.workId, arr)
    }

    for (const [workId, group] of byWork) {
      const work = await db.works.get(workId)
      if (!work) continue

      for (const p of group) {
        const s = await db.seasons.get(p.seasonId)
        if (!s) continue

        /*
         * 新作品用数据源给的真实标题，不要从旧标题推导。
         *
         * 这里的兜底**不能**是季名：季名可能就是「第 7 季」，那会建出一部叫
         * 「第 7 季」的作品——用户库里那两部垃圾作品就是这么来的（点「拆出」没拿到
         * 真名，用季名当了作品名）。拿不到真名就干脆别拆，让它继续留在原作品里，
         * 比造一个假名字更诚实。
         */
        const title = p.title.trim()
        if (!title || /^\s*第\s*\d+\s*季\s*$/.test(title)) continue
        const newWorkId = uid('w_')
        await db.works.add({
          id: newWorkId,
          title,
          titleOriginal: null,
          aliases: [],
          type: work.type,
          coverUrl: s.coverUrl ?? work.coverUrl,
          coverSeed: title,
          biliSeasonId: s.source === 'bili' ? s.sourceId ?? s.biliSeasonId ?? null : null,
          bgmId: s.source === 'bgm' ? s.sourceId ?? null : null,
          pinned: false,
          deletedAt: null,
          yearSeason: work.yearSeason,
          createdAt: now,
          updatedAt: now,
        })

        // 只改 workId / label / order，其余原样——尤其 seasonId 不能变，
        // 进度日志是按 seasonId 挂的，换了 id 就等于把观看记录全丢了。
        await db.seasons.update(s.id, {
          workId: newWorkId,
          label: seriesKey(title) === seriesKey(work.title) && title !== work.title
            ? title.replace(work.title, '').trim() || title
            : title,
          order: 1,
          updatedAt: now,
        })
        moved += 1
      }

      // 原作品剩下的季重新排号，别留 1、3、5 这种空洞
      const rest = await db.seasons.where('workId').equals(workId).toArray()
      rest.sort((a, b) => a.order - b.order)
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i].order !== i + 1) {
          await db.seasons.update(rest[i].id, { order: i + 1, updatedAt: now })
        }
      }
      await db.works.update(workId, { updatedAt: now })
    }
  })

  return moved
}

export interface RelinkResult {
  /** 写回了资料的季数 */
  updated: number
  /** 其中原来没有条目 id、这次认领上的 */
  linked: number
  /** 在哪个源都没对上的季数（保持原样，不乱改） */
  unmatched: number
  /** 有 id 但详情没拉到的季数（网络/条目失效） */
  failed: number
  /** 认领到的是别家的条目 */
  foreign: number
  /** 连不上数据源时的错误；有它就别信上面的数字 */
  error: string | null
}

/**
 * 整个系列一次刷新：搜一遍，给每一季找回它自己的条目。
 *
 * 旧实现有两个致命问题，正是「重新检索不到《葬送的芙莉莲 第二季》」的根：
 *
 * 1. **只搜 B 站**（`searchSeries` 默认源）。而这个系列的「第二季」只挂在 Bangumi 上，
 *    B 站只有第一季和一条中配版——搜一百遍也不会出现。
 * 2. **靠季名子串认季**（`it.title.includes('第2季')`）。源给的名字是「第二季」（中文数字），
 *    库里的季名是「第 2 季」（阿拉伯数字），一条都对不上。
 *
 * 现在：
 * - 先问主源（这个系列一开始是哪家收的），一条都没有才问另一家
 * - **有 id 的季走详情直查**（`refreshSeasonEpisodes`），拿到的分集才是这一条的
 * - **没 id 的季按「第几季」认领**（`matchSeason`），认领到就把 id、分集一起写进去
 * - 分集只写数据源给的：旧数据可能是从别季抄来的（「第 2 季」挂着第一季的 28 个标题），
 *   拿不到新分集就留空，不拿旧的顶
 */
/**
 * 把一季认给数据源里的某一条：写条目 id、集数、封面、分集、季名。
 *
 * 从 relinkSeries 里抽出来的，因为「先给用户看清单、确认后再认」这条路
 * 也要用同一套写法——两处各写一遍，迟早会出现「预览说认这条、执行却按另一条」。
 */
export async function claimSeason(
  seasonId: string,
  item: BiliItem
): Promise<{ ok: boolean; foreign: boolean; label?: string }> {
  const rich = await enrichItem(item)
  const skip = { ok: false, foreign: false }
  if (!rich.seasonId) return skip
  return db.transaction('rw', db.works, db.seasons, async () => {
    const s = await db.seasons.get(seasonId)
    if (!s || (primarySourceKey(s) && !sameSourceItem(s, rich))) return skip
    const work = await db.works.get(s.workId)
    if (!work || work.deletedAt) return skip
    const key = sourceItemKey(rich)
    const owner = (await activeSourceSeasons()).get(key)
    if (owner && owner.id !== s.id) return skip
    const linked = s.sourceLinks?.find(link => link.key === key)
    if (linked && (linked.start != null || linked.end != null)) return skip
    const linkAt = linked ? nextSourceLinkAt(s, Date.now(), key) : undefined
    const src = rich.source ?? 'bili'
    const home = homeSourceOf(await db.seasons.where('workId').equals(s.workId).toArray()) ?? 'bili'
    const standalone = isStandaloneItem(rich)
    const label = standalone ? extraLabelOf(rich.title, work.title) : seasonLabelOf(rich.title)

    const same = sameSourceItem(s, rich)
    const adoptTotal = s.totalEpsManual !== true && rich.totalEps != null && rich.totalEps >= s.watchedEps
    await setTotalEps(s.id, adoptTotal ? rich.totalEps : s.totalEps, {
      biliSeasonId: src === 'iqiyi' ? null : rich.seasonId,
      sourceId: rich.seasonId,
      ...sourceMetadata(rich),
      kind: standalone ? 'extra' : 'main',
      coverUrl: rich.cover ?? s.coverUrl,
      // 外站条目总数未知时，那句「更新至 N 集」不能当上限（见 airedOfItem）
      airedEps: airedOfItem(rich) ?? (same ? s.airedEps : null),
      source: src,
      pageUrl: rich.pageUrl ?? (same ? s.pageUrl : null),
      sourceTypeLabel: rich.sourceTypeLabel ?? (same ? s.sourceTypeLabel : null),
      syncedAt: rich.detailsCheckedAt ?? (same ? s.syncedAt : null),
      totalEpsManual: adoptTotal ? false : s.totalEpsManual,
      sourceTotalEps: rich.totalEps ?? (same ? s.sourceTotalEps : null),
      episodes: keepKnownEpisodes(same ? s.episodes : null, rich.episodes),
      // 季名换成数据源原话（「第 2 季」→「第二季」）；番外仍用自己的名字
      label,
      ...(linkAt !== undefined && {
        sourceLinks: s.sourceLinks?.filter(link => link.key !== key),
        sourceLinkAt: { ...s.sourceLinkAt, [key]: linkAt },
      }),
    })
    if (linkAt !== undefined) {
      await db.seasons.update(s.id, saved => {
        saved.updatedAt = Math.max(saved.updatedAt, linkAt)
        if (saved.watchedEps !== s.watchedEps || saved.status !== s.status) {
          saved.progressAt = Math.max(saved.updatedAt, (s.progressAt ?? 0) + 1)
        } else saved.progressAt ??= s.updatedAt
      })
    }
    return { ok: true, foreign: slotOf(rich) !== home, label }
  })
}

/** 一条候选：数据源里的某个条目，可能就是这一季 */
export interface RelinkCandidate {
  /** `来源:条目id`——面板下拉框里就是它 */
  value: string
  title: string
  source: Source
  totalEps: number | null
  /** 原始条目，确认后直接拿去认领，不再重搜一遍（重搜可能换结果） */
  item: BiliItem
}

export interface RelinkSeasonPreview {
  seasonId: string
  label: string
  /** 已经有条目 id：走「重拉分集」，不用挑 */
  haveId: boolean
  /** 没 id：这些是数据源里可能对得上的条目，可能为空 */
  candidates: RelinkCandidate[]
}

/**
 * 「对不上数据源的季度」先看清楚：每一季能认给谁。
 *
 * 只为未绑定的季度搜索候选，**不写库**。结果拿去做确认清单：
 * 用户看到的是「第 2 季 → 葬送的芙莉莲 第二季 · 全 10 话」，
 * 系统猜错就取消，系统漏了就从候选里换一条。
 */
export async function previewRelink(
  workId: string
): Promise<{ seasons: RelinkSeasonPreview[]; error: string | null }> {
  const work = await db.works.get(workId)
  if (!work) return { seasons: [], error: '这部作品已经不在了' }
  const seasons = (await db.seasons.where('workId').equals(workId).toArray()).sort(
    (a, b) => a.order - b.order
  )
  if (!seasons.length) return { seasons: [], error: null }

  const home = homeSourceOf(seasons) ?? 'bili'
  const pages = seasons.some((s) => sourceIdOf(s) == null)
    ? await Promise.all(seriesSearchOrder(home).map((src) => searchSeriesOutcome(work.title, src)))
    : []
  const pool = dedupeRemote(pages.flatMap((page) => page.items))

  const list = seasons.map((s): RelinkSeasonPreview => {
    const base = { seasonId: s.id, label: displayLabel(s), haveId: sourceIdOf(s) != null }
    if (base.haveId) return { ...base, candidates: [] }
    return {
      ...base,
      candidates: pool.filter((it) => matchSeason(seasons, it)?.id === s.id).map((it) => ({
        value: sourceItemKey(it),
        title: it.title,
        source: (it.source ?? 'bili') as Source,
        totalEps: it.totalEps,
        item: it,
      })),
    }
  })

  return { seasons: list, error: pool.length ? null : pages.find((page) => page.error)?.error ?? null }
}

export async function relinkSeries(workId: string, only?: string[]): Promise<RelinkResult> {
  const empty: RelinkResult = { updated: 0, linked: 0, unmatched: 0, failed: 0, foreign: 0, error: null }
  const work = await db.works.get(workId)
  if (!work) return empty

  const seasons = await db.seasons.where('workId').equals(workId).toArray()
  if (!seasons.length) return empty
  /*
   * only：只动点名的这几季。
   *
   * 确认面板上用户可能取消了某几季的勾选——那几季必须真的保持原样。
   * 但**认领仍然拿整个列表算**：判断「这一季到底是哪个条目」靠的是同组其他季
   * 占掉了哪几个号，少看一季就可能把「第 2 季」认成第一季。
   */
  const targets = only ? new Set(only) : null
  const job = targets ? seasons.filter((s) => targets.has(s.id)) : seasons
  if (!job.length) return { ...empty, error: null }

  const home = homeSourceOf(seasons) ?? 'bili'
  const pending = new Set(job.filter((s) => sourceIdOf(s) == null).map((s) => s.id))
  let found = false
  let error: string | null = null
  const claimed = new Map<string, BiliItem>()
  for (const src of seriesSearchOrder(home)) {
    if (!pending.size) break
    const page = await searchSeriesOutcome(work.title, src)
    found ||= page.items.length > 0
    error ??= page.error
    for (const it of page.items) {
      const target = matchSeason(seasons, it)
      if (target && pending.delete(target.id)) claimed.set(target.id, it)
    }
  }

  const now = Date.now()
  let updated = 0
  let linked = 0
  let unmatched = 0
  let failed = 0
  let foreign = 0

  for (const s of job) {
    // ① 有 id：直接问详情，拿到的是这一条的真值（也顺手修正集号基准）
    if (sourceIdOf(s) != null) {
      const r = await refreshSeasonEpisodes(s.id)
      if (r === 'gone') continue
      if (r === 'failed') failed += 1
      else updated += 1
      continue
    }

    // ② 没 id：认领搜索结果里的那一条（写法和确认清单共用一个函数）
    const hit = claimed.get(s.id)
    if (!hit) {
      unmatched += 1
      continue
    }
    const res = await claimSeason(s.id, hit)
    if (!res.ok) {
      unmatched += 1
      continue
    }
    if (res.foreign) foreign += 1
    updated += 1
    linked += 1
  }

  // 一季都没对上就别动 updatedAt：它喂给「最近」排序，白点一下不该让作品跳到最前
  if (updated > 0) await db.works.update(workId, { updatedAt: now })
  return { updated, linked, unmatched, failed, foreign, error: found ? null : error }
}

/**
 * 按条目 id 直接问一次详情，把分集换成数据源现在给的那份。
 *
 * 用它的原因：光靠「搜作品名」再去结果里撞 id 是不准的——搜索结果里是 B 站的
 * season 号，跟 Bangumi 的 subject 号不在一个编号空间，撞不上就永远停在旧分集上
 * （《沧元图 第二季》的集号一直停在 31）。有 id 就直接打详情接口，拿到的就是这一条的真值。
 *
 * 返回：
 *   'fixed'  数据源给的是 1..N，已写回
 *   'native' 数据源给的就是从第 N 集起（B 站有些条目缺第 1 集），原样保留并打标
 *   'no-id'  这一季没有条目 id，问不了
 *   'gone'   这一季已经不在了（刚被并到别处），跳过
 *   'failed' 接口没给出分集（网络/条目失效）
 */
export async function refreshSeasonEpisodes(
  seasonId: string
): Promise<'fixed' | 'native' | 'no-id' | 'gone' | 'failed'> {
  const s = await db.seasons.get(seasonId)
  // 和「网络没拉到」不是一回事：这季刚被合并掉了，不该让用户去查梯子
  if (!s) return 'gone'
  if (s.source === 'iqiyi') {
    const work = await db.works.get(s.workId)
    const result = await refreshLinkedSeason(s, work?.title)
    return result?.hasEpisodes ? 'fixed' : 'failed'
  }
  const path = detailPath(s)
  if (!path) return 'no-id'
  let eps: { no: number; title?: string }[] | null = null
  try {
    const res = await fetch(path, { signal: AbortSignal.timeout(18000) })
    const j = (await res.json()) as { episodes?: { no: number; title?: string }[] }
    eps = Array.isArray(j?.episodes) && j.episodes.length ? j.episodes : null
  } catch {
    return 'failed'
  }
  if (!eps) return 'failed'
  const min = Math.min(...eps.map((e) => e.no))
  /*
   * 集号换了基准，观看记录也得跟着换：本地原来从 31 起、数据源从 1 起，
   * 那条「看到第 35 集」指的是第 5 集。不平移的话，用户点历史记录里的
   * 「第 35 集」会发现这一季根本没有第 35 集。
   */
  const oldEpisodes = s.episodes ?? []
  const shift = oldEpisodes.length ? Math.min(...oldEpisodes.map((e) => e.no)) - min : 0
  const now = Date.now()
  await db.transaction('rw', db.seasons, db.logs, async () => {
    await db.seasons.update(seasonId, {
      episodes: keepKnownEpisodes(shift === 0 ? oldEpisodes : null, eps.map((e) => ({ no: e.no, title: String(e.title ?? '') }))),
      epNoNative: min !== 1,
      updatedAt: now,
    })
    if (shift !== 0) {
      const logs = await db.logs.where('seasonId').equals(seasonId).toArray()
      for (const l of logs) {
        await db.logs.update(l.id, {
          fromEp: Math.max(0, l.fromEp - shift),
          toEp: Math.max(0, l.toEp - shift),
        })
      }
    }
  })
  return min === 1 ? 'fixed' : 'native'
}
