import type { Season, Work } from '@/types'
import { finishTarget, seasonProgressType } from '@/lib/runstate'
import { isUnresolvedEntryTitle, seasonKeyOf } from '@/lib/series'
import { mixedSourcesOf, sourceIdOf } from '@/lib/source'
import { SLOT_LABEL } from '@/lib/sourcePrefs'
import { groupLibrarySeries, isLibraryCompanion } from '@/lib/librarySeries'

/**
 * 数据体检。
 * 这些东西单看都不致命，攒久了会让统计和列表失真：
 * 状态「看完」但进度不满、进度超过总集数、同系列散成多个作品、集数/封面缺失。
 */

export type IssueKind =
  | 'over'
  | 'doneShort'
  | 'dupSeries'
  | 'noTotal'
  | 'noCover'
  | 'badEpNo'
  | 'weakSource'
  | 'dupSeason'
  | 'seasonOrder'
  | 'dupLabel'
  | 'mixedSource'
  | 'noSeasonId'

export interface Issue {
  kind: IssueKind
  /** 给人看的一句话 */
  label: string
  /** 涉及的季 / 作品 */
  seasonIds: string[]
  workIds: string[]
  /** 能不能一键修 */
  fixable: boolean
  /** 举例用的标题，最多三个 */
  sample: string[]
}

export interface DiagnoseResult {
  total: number
  issues: Issue[]
}

const SAMPLE = 3

export function diagnose(works: Work[], seasons: Season[]): DiagnoseResult {
  const live = works.filter((w) => !w.deletedAt)
  const workById = new Map(live.map((w) => [w.id, w]))
  const mine = seasons.filter((s) => workById.has(s.workId))

  const issues: Issue[] = []
  const titleOf = (s: Season) => workById.get(s.workId)?.title ?? s.label
  const typeOf = (s: Season) => workById.get(s.workId)!.type
  const isMovie = (s: Season) => seasonProgressType(typeOf(s), s) === 'movie'

  // 1. 进度超过总集数
  const over = mine.filter((s) => s.watchedEps > (isMovie(s) ? 1 : s.totalEps ?? Infinity))
  if (over.length) {
    issues.push({
      kind: 'over',
      label: `进度超过总集数 · ${over.length} 条`,
      seasonIds: over.map((s) => s.id),
      workIds: [...new Set(over.map((s) => s.workId))],
      fixable: true,
      sample: over.slice(0, SAMPLE).map(titleOf),
    })
  }

  // 2. 状态「看完」但进度没满（最多补到已播，电影按一部）
  const doneShort = mine.filter(
    (s) => s.status === 'done' && s.watchedEps < (finishTarget(s, typeOf(s)) ?? 0)
  )
  if (doneShort.length) {
    issues.push({
      kind: 'doneShort',
      label: `标了看完但进度没满 · ${doneShort.length} 条`,
      seasonIds: doneShort.map((s) => s.id),
      workIds: [...new Set(doneShort.map((s) => s.workId))],
      fixable: true,
      sample: doneShort.slice(0, SAMPLE).map(titleOf),
    })
  }

  // 3. 同系列散成多个作品
  const dup = groupLibrarySeries(live)
  if (dup.length) {
    issues.push({
      kind: 'dupSeries',
      label: `同系列散成多个作品 · ${dup.length} 组`,
      seasonIds: [],
      workIds: dup.flatMap((ws) => ws.map((w) => w.id)),
      fixable: true,
      sample: dup.slice(0, SAMPLE).map((ws) => `${(ws.find((w) => !isLibraryCompanion(w)) ?? ws[0]).title}（${ws.length} 部）`),
    })
  }

  // 4. 总集数未知（没法算进度，也没法判断看完）
  const noTotal = mine.filter((s) => s.totalEps == null && s.status !== 'done' && !isMovie(s))
  if (noTotal.length) {
    issues.push({
      kind: 'noTotal',
      label: `总集数未知 · ${noTotal.length} 条`,
      seasonIds: noTotal.map((s) => s.id),
      workIds: [...new Set(noTotal.map((s) => s.workId))],
      fixable: false,
      sample: noTotal.slice(0, SAMPLE).map(titleOf),
    })
  }

  // 5. 没有封面（不影响数据，但列表会显示首字色块）
  const withCover = new Set(mine.filter((s) => s.coverUrl).map((s) => s.workId))
  const noCover = live.filter((w) => !w.coverUrl && !withCover.has(w.id))
  if (noCover.length) {
    issues.push({
      kind: 'noCover',
      label: `没有封面 · ${noCover.length} 部`,
      seasonIds: [],
      workIds: noCover.map((w) => w.id),
      fixable: false,
      sample: noCover.slice(0, SAMPLE).map((w) => w.title),
    })
  }

  /*
   * 6. 分集号不是从 1 开始的。
   *
   * Bangumi 早期的抓取把「系列累计编号」当成了季内集号：《沧元图 第二季》
   * 从 31 开始、第三季从 70 开始。这种数据在详情页会显示「第 31 集」，
   * 而用户根本没看到那里。修法是重新拉一次分集（数据源现在给的是 1..N）。
   *
   * 但**不是所有「不从 1 开始」都是错的**：B 站《鬼灭之刃 刀匠村篇》本来就缺第 1 集，
   * 数据源给的就是 2..10。那种季在修的时候会被标记 epNoNative，这里跳过——
   * 数据源原样给的编号，不该判成用户的错。
   */
  const badEpNo = mine.filter((s) => {
    if (s.epNoNative) return false
    const eps = s.episodes
    if (!eps || eps.length === 0) return false
    const min = Math.min(...eps.map((e) => e.no))
    return min !== 1
  })
  if (badEpNo.length) {
    issues.push({
      kind: 'badEpNo',
      label: `分集号不从 1 开始 · ${badEpNo.length} 条`,
      seasonIds: badEpNo.map((s) => s.id),
      workIds: [...new Set(badEpNo.map((s) => s.workId))],
      fixable: true,
      sample: badEpNo.slice(0, SAMPLE).map(titleOf),
    })
  }

  /*
   * 7. 外站条目缺总集数。
   *
   * 优酷/腾讯的聚合接口经常只给「更新至 N 集」，总集数是空的，
   * 有的干脆是动态漫画而不是正片（《沧元图 动画版》total=null、aired=60）。
   * 这种条目算不了百分比、判不了看完，八成应该换成直连源的正片。
   */
  const weakSource = mine.filter((s) => s.source === 'iqiyi' && s.totalEps == null)
  if (weakSource.length) {
    issues.push({
      kind: 'weakSource',
      label: `外站条目缺总集数 · ${weakSource.length} 条`,
      seasonIds: weakSource.map((s) => s.id),
      workIds: [...new Set(weakSource.map((s) => s.workId))],
      fixable: true,
      sample: weakSource.slice(0, SAMPLE).map(titleOf),
    })
  }

  /*
   * 8. 同一季被收了两遍。
   *
   * 一部作品下出现两个「同一个外部条目」的季——最多的场景是同一个系列被收过
   * 两次、再用「合并同系列」并成一部，于是《沧元图》长出「第 4 季」…「第 10 季」，
   * 每一季都是第一季的重复。季度总览里看到的就是这些根本不存在的季。
   * 判定用不在库里乱猜的身份键：有数据源 id 就比 id，没有就比季名。
   */
  const byKey = new Map<string, Season[]>()
  for (const s of mine) {
    const k = `${s.workId}|${seasonKeyOf(s)}`
    const arr = byKey.get(k)
    if (arr) arr.push(s)
    else byKey.set(k, [s])
  }
  const dupGroups = [...byKey.values()].filter((arr) => arr.length > 1)
  if (dupGroups.length) {
    const all = dupGroups.flat()
    issues.push({
      kind: 'dupSeason',
      label: `同一季被收了两次 · ${all.length} 条`,
      seasonIds: all.map((s) => s.id),
      workIds: [...new Set(all.map((s) => s.workId))],
      fixable: true,
      sample: [...new Set(all.map(titleOf))].slice(0, SAMPLE),
    })
  }

  /*
   * 9. 季号不是 1..N（有空洞、有重号）。
   *
   * 合并、拆番外、删季之后留下的痕迹：1、3、5 或者两个 order=2。
   * 季号是列表和总览唯一的排序依据，乱了以后「第 3 季」可能排在「第二季」前面。
   */
  const byWork = new Map<string, Season[]>()
  for (const s of mine) {
    const arr = byWork.get(s.workId)
    if (arr) arr.push(s)
    else byWork.set(s.workId, [s])
  }
  const badOrder = [...byWork.values()].filter((arr) => {
    if (arr.length < 2) return false
    const orders = arr.map((s) => s.order).sort((a, b) => a - b)
    return orders.some((o, i) => o !== i + 1)
  })
  if (badOrder.length) {
    const all = badOrder.flat()
    issues.push({
      kind: 'seasonOrder',
      label: `季号不是 1 到 N · ${badOrder.length} 部`,
      seasonIds: all.map((s) => s.id),
      workIds: [...new Set(all.map((s) => s.workId))],
      fixable: true,
      sample: [...new Set(all.map(titleOf))].slice(0, SAMPLE),
    })
  }

  /*
   * 10. 同一部作品里两季同名。
   *
   * 身份不同却同名，说明「这季到底是哪一个」已经分不清了：
   * 常见于同一部作品从两个源各收了一份（B 站 + 外站），或者两季番外都没有正式篇名。
   * 修不了——硬合并会把两部不同的番外并掉，硬改名又是编序号（那样又回到「第 N 季」）。
   * 所以只报出来，让人自己去详情页看一眼。判重（同一个条目）那条是 dupSeason，会自动修。
   */
  const sameName = [...byWork.entries()].flatMap(([, arr]) => {
    if (arr.length < 2) return []
    const byLabel = new Map<string, Season[]>()
    for (const s of arr) {
      const k = (s.entryTitle && isUnresolvedEntryTitle(s.label) ? s.entryTitle : s.label)?.trim()
      if (!k) continue
      const list = byLabel.get(k)
      if (list) list.push(s)
      else byLabel.set(k, [s])
    }
    return [...byLabel.values()].filter((list) => list.length > 1)
  })
  if (sameName.length) {
    const all = sameName.flat()
    issues.push({
      kind: 'dupLabel',
      label: `同一部作品里两季同名 · ${all.length} 条`,
      seasonIds: all.map((s) => s.id),
      workIds: [...new Set(all.map((s) => s.workId))],
      fixable: false,
      sample: [...new Set(all.map(titleOf))].slice(0, SAMPLE),
    })
  }

  /*
   * 10. 同一部作品混了数据源。
   *
   * 一个系列正常应该在同一家找齐（补季会先按作品自己的源去搜）。混源说明
   * 「那家确实没有这一季，才从别家拿的」——不是错误，是记录，但必须让人看见，
   * 否则过一阵自己也说不清哪一季是从哪来的，越补越乱。
   *
   * 不自动修：丢掉别家那季会连进度一起丢，硬按主源重收又不一定搜得到。
   */
  const mixed = [...byWork.entries()].flatMap(([workId, arr]) => {
    const srcs = mixedSourcesOf(arr)
    return srcs.length > 1 ? [{ workId, srcs }] : []
  })
  if (mixed.length) {
    issues.push({
      kind: 'mixedSource',
      label: `同一部作品混了数据源 · ${mixed.length} 部`,
      seasonIds: [],
      workIds: mixed.map((m) => m.workId),
      fixable: false,
      sample: mixed
        .slice(0, SAMPLE)
        .map(
          (m) =>
            `${workById.get(m.workId)?.title ?? '?'}（${m.srcs.map((src) => SLOT_LABEL[src]).join(' + ')}）`
        ),
    })
  }

  /*
   * 同一部作品里，有的季认得出数据源条目、有的季一条 id 都没有。
   *
   * 那些季从来没跟数据源对上过，它们手里的分集就**没有出处**——
   * 用户看到的「第 2 季挂着第一季那 28 条分集」就是这么来的：
   * 当年级联时按季名子串找，找不到就把旧的留着。
   *
   * 这类必须报出来，而且能一键修：按作品搜一遍，用「这是第几季」把它认领回自己的条目。
   * 只挑「同作品里别的季有 id」的，纯手动添加的作品不动（那种本来就对不上，修也没用）。
   */
  const noIdSeasons = [...byWork.entries()].flatMap(([workId, arr]) =>
    arr.some((s) => sourceIdOf(s) != null)
      ? arr.filter((s) => sourceIdOf(s) == null).map((s) => ({ workId, s }))
      : []
  )
  if (noIdSeasons.length) {
    issues.push({
      kind: 'noSeasonId',
      label: `对不上数据源的季度 · ${noIdSeasons.length} 条`,
      seasonIds: noIdSeasons.map((x) => x.s.id),
      workIds: [...new Set(noIdSeasons.map((x) => x.workId))],
      fixable: true,
      sample: noIdSeasons
        .slice(0, SAMPLE)
        .map((x) => `${workById.get(x.workId)?.title ?? '?'}（${x.s.label?.trim() || '无名季'}）`),
    })
  }

  return { total: issues.reduce((n, i) => n + i.workIds.length + i.seasonIds.length, 0), issues }
}
