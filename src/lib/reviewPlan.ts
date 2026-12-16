import { db } from '@/db'
import type { RegionSuggestion } from '@/lib/backfillRegion'
import { REGION_LABEL } from '@/types'
import { applyProgress } from '@/lib/progress'
import { rescueWork } from '@/lib/rescue'
import {
  appendSeasons,
  claimSeason,
  dedupeSeasons,
  displayLabel,
  groupSameSeason,
  mergeSeasonDupes,
  mergeWorksInto,
  refreshSeasonEpisodes,
  relinkSeries,
  type RelinkSeasonPreview,
} from '@/lib/series'
import {
  absorbExtras,
  mergeCrossWork,
  mergeTwins,
  type CrossGroup,
  type ExtraHit,
  type TwinGroup,
} from '@/lib/seasonAudit'
import { slotOf, sourceIdOf } from '@/lib/source'
import { SLOT_LABEL } from '@/lib/sourcePrefs'
import { finishTarget, seasonProgressType } from '@/lib/runstate'
import { groupLibrarySeries, isLibraryCompanion } from '@/lib/librarySeries'
import type { BiliItem, Season, Work } from '@/types'

/**
 * 「系统是猜的」这件事的收口处。
 *
 * 合并季度、番外并回、判重、补季、认领条目——这一类操作的共同点是：
 * **能不能做，取决于一条规则；该不该做，只有用户知道。**
 * 规则认错了（把两部不相干的番当成同一个系列），或者规则没认出来
 * （一个系列散成五部、它只看到两部），都不报错，只会安静地把库改歪。
 *
 * 所以这里不直接改数据：每个操作先产出一份**清单**（要动哪些、证据是什么、
 * 会变成什么样），用户逐条勾选，勾完才由 `apply` 执行。
 * 系统的选择只是默认勾上，可以取消；系统漏掉的，从同一张清单里补上。
 *
 * 一份清单 = 若干 section，每个 section 有自己的 `apply(picked)`，
 * 只拿自己被勾上的 id。所以一个面板能同时装好几类问题（「全部修好」），
 * 每一类互不干扰，某一类失败也不影响其他类。
 */

export interface ReviewOption {
  value: string
  label: string
}

export interface ReviewItem {
  id: string
  /** 主语：哪一季 / 哪一部 / 哪一组 */
  label: string
  /** 证据或后果，一行小字 */
  meta?: string
  /** 默认是否勾上 */
  checked?: boolean
  disabled?: boolean
  /**
   * 有多条候选时给一个下拉框。
   *
   * 这是「系统漏选的用户自己选上」那一半：光能取消勾选只能拒绝系统的判断，
   * 选不中它没考虑到的另一条。候选是数据源的真实条目，不是现编的名字。
   */
  options?: ReviewOption[]
  /** 下拉框默认选哪个（必须是 options 里的 value） */
  defaultOption?: string
}

export interface ReviewSection {
  id: string
  title: string
  hint?: string
  items: ReviewItem[]
  /** 至少选几个才算一次有效操作；没选够就拦着 */
  min?: number
}

export interface ReviewAction {
  section: ReviewSection
  /**
   * 只执行勾上的那些；返回一句给用户看的结论，null = 其实没做事。
   * `choices` 是下拉框的选择（item.id → option.value），没选就是默认值。
   */
  apply: (picked: string[], choices: Record<string, string>) => Promise<string | null>
}

export interface ReviewPlan {
  title: string
  hint: string
  confirmLabel: string
  actions: ReviewAction[]
}

/** 逐节执行，一节失败不影响别的节 —— 和「全部修好」原来的容错口径一致 */
export async function runPlan(
  plan: ReviewPlan,
  picked: Record<string, string[]>,
  choices: Record<string, string> = {}
): Promise<string[]> {
  const notes: string[] = []
  for (const a of plan.actions) {
    const ids = picked[a.section.id] ?? []
    if (!ids.length) continue
    try {
      const note = await a.apply(ids, choices)
      if (note) notes.push(`${shortTitle(a.section.title)}：${note}`)
    } catch (e: any) {
      notes.push(`${shortTitle(a.section.title)}：没成（${String(e?.message || e)}）`)
    }
  }
  return notes
}

/** 节标题里「 · 3 条」这种尾巴不进汇总句 */
function shortTitle(title: string): string {
  return title.replace(/\s*·\s*.*$/, '')
}

function seasonMeta(s: Season): string {
  return `进度 ${s.watchedEps}/${s.totalEps == null ? '?' : s.totalEps}`
}

function liveMaps(works: Work[], seasons: Season[]) {
  const workById = new Map(works.filter((w) => !w.deletedAt).map((w) => [w.id, w]))
  const byWork = new Map<string, Season[]>()
  for (const s of seasons) {
    if (!workById.has(s.workId)) continue
    const arr = byWork.get(s.workId) ?? []
    arr.push(s)
    byWork.set(s.workId, arr)
  }
  return { workById, byWork }
}

/** 不同作品的网络修复可一起做，同一作品仍按顺序写入。 */
async function repairInParallel<T>(jobs: T[], run: (job: T) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, async () => {
    while (next < jobs.length) await run(jobs[next++])
  }))
}

/* ------------------------------------------------------------------ */
/* 1. 合并季度：同一个系列散成了好几部作品                              */
/* ------------------------------------------------------------------ */

export function planMergeSeries(
  works: Work[],
  seasons: Season[],
  opts: { onlyWorkId?: string; skip?: Set<string> } = {}
): ReviewAction[] {
  const counts = new Map<string, number>()
  for (const s of seasons) counts.set(s.workId, (counts.get(s.workId) ?? 0) + 1)
  const count = (id: string) => counts.get(id) ?? 0

  const out: ReviewAction[] = []
  let i = 0
  for (const ws of groupLibrarySeries(works.filter((w) => !opts.skip?.has(w.id)))) {
    if (opts.onlyWorkId && !ws.some((w) => w.id === opts.onlyWorkId)) continue
    const byId = new Map(ws.map((w) => [w.id, w]))
    /** 默认并到哪一部：季度最多的（内容最全），并列时最早建的（用户真正在用的那部） */
    const rank = (a: Work, b: Work) => Number(isLibraryCompanion(a)) - Number(isLibraryCompanion(b)) ||
      count(b.id) - count(a.id) || a.createdAt - b.createdAt
    const head = [...ws].sort(rank)[0]
    out.push({
      section: {
        id: `series:${i++}`,
        title: `「${head.title}」有 ${ws.length} 部`,
        hint: '勾上的并进同一组，保留条目原名和进度；剧场版和番外不占正片季号。',
        min: 2,
        items: ws.map((w) => ({
          id: w.id,
          label: w.title,
          meta: `${isLibraryCompanion(w) ? '剧场版/番外' : `${count(w.id)} 个季度`}${w.id === head.id ? ' · 默认并到这里' : ''}`,
          checked: true,
        })),
      },
      apply: async (picked) => {
        const pool = picked.map((id) => byId.get(id)).filter((w): w is Work => !!w)
        const into = [...pool].sort(rank)[0]
        if (!into) return null
        const rest = pool.filter((w) => w.id !== into.id).map((w) => w.id)
        if (!rest.length) return null
        const moved = await mergeWorksInto(into.id, rest)
        return `并进了「${into.title}」：处理了 ${moved} 条记录`
      },
    })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 2. 同一季被收了两遍（同一个条目 / 同一个身份）                        */
/* ------------------------------------------------------------------ */

export function planDupSeasons(works: Work[], seasons: Season[]): ReviewAction[] {
  const { workById, byWork } = liveMaps(works, seasons)
  const out: ReviewAction[] = []
  let i = 0
  for (const [workId, ss] of byWork) {
    const groups = groupSameSeason(ss)
    if (!groups.length) continue
    const w = workById.get(workId)!
    const lose = groups.reduce((n, g) => n + g.lose.length, 0)
    out.push({
      section: {
        id: `dup:${i++}`,
        title: `${w.title} · ${lose} 条重复`,
        hint: '认的是身份（来源 + id），不是名字。勾上的并进保留的那一季：进度取大的，观看记录跟着走，多余的季删掉并留墓碑。',
        items: groups.flatMap((g) =>
          g.lose.map((s) => ({
            id: s.id,
            label: `${displayLabel(s)} → 并进 ${displayLabel(g.keep)}`,
            meta: `${seasonMeta(s)}；留一份 ${seasonMeta(g.keep)}`,
            checked: true,
          }))
        ),
      },
      apply: async (picked) => {
        const n = await mergeSeasonDupes(picked)
        return n ? `并掉 ${n} 条重复的季，季号已重排` : '没有可并的（可能已经并掉了）'
      },
    })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 3. 数据源说「这两季真名一样」「这一季的真名不是季」                    */
/* ------------------------------------------------------------------ */

export function planTwins(groups: TwinGroup[], kind: 'twins' | 'dupes'): ReviewAction[] {
  if (!groups.length) return []
  const byId = new Map(groups.map((g, i) => [`${kind}${i}`, g]))
  const title =
    kind === 'twins'
      ? `两季在数据源上真名一样 · ${groups.length} 组`
      : `一季没条目 id，但季号和集数都对得上 · ${groups.length} 组`
  const hint =
    kind === 'twins'
      ? '不同条目、真名却一模一样，多半是同一个季从两个源各收了一份。《沧元图》那种「第 4 季…第 10 季」就是它。勾上的并成一季，进度取大。'
      : '没 id 的那季只能靠「季名里的季号 + 集数」去和有 id 的那季对，两条都对上才认。认错了就取消勾选。'
  return [
    {
      section: {
        id: kind,
        title,
        hint,
        items: [...byId].map(([id, g]) => ({
          id,
          label: `${g.workTitle} · ${g.labels.filter(Boolean).join(' ↔ ') || '无季名'}`,
          meta: g.realTitle ? `数据源真名「${g.realTitle}」` : undefined,
          checked: true,
        })),
      },
      apply: async (picked) => {
        const chosen = picked.map((id) => byId.get(id)).filter((g): g is TwinGroup => !!g)
        const n = await mergeTwins(chosen)
        return n ? `并掉 ${n} 条重复的季，进度取大` : '没并成：季已经不在了，刷新一下再试'
      },
    },
  ]
}

export function planExtras(hits: ExtraHit[]): ReviewAction[] {
  if (!hits.length) return []
  const byId = new Map(hits.map((h, i) => [`x${i}`, h]))
  return [
    {
      section: {
        id: 'extras',
        title: `待归组或更正显示的番外/剧场版 · ${hits.length} 条`,
        hint: '按原名、别名和数据源资料核对。勾选后归组或更正显示，不改原有名称和进度。',
        items: [...byId].map(([id, h]) => ({
          id,
          label: h.realTitle || h.label || h.workTitle,
          meta: `${h.workTitle}${h.label ? ` · 原「${h.label}」` : ''}`,
          checked: true,
        })),
      },
      apply: async (picked) => {
        const chosen = picked.map((id) => byId.get(id)).filter((h): h is ExtraHit => !!h)
        const r = await absorbExtras(chosen)
        const parts: string[] = []
        if (r.moved) parts.push(`并回 ${r.moved} 条进正片那一组`)
        if (r.marked) parts.push(`${r.marked} 条已更正番外显示`)
        return parts.length ? `${parts.join('，')}，不再占季号` : '没动：季已经不在了，刷新一下再试'
      },
    },
  ]
}

export function planCross(groups: CrossGroup[], works: Work[]): ReviewAction[] {
  if (!groups.length) return []
  const titleOf = new Map(works.map((w) => [w.id, w.title]))
  const byId = new Map(groups.map((g, i) => [`c${i}`, g]))
  return [
    {
      section: {
        id: 'cross',
        title: `同一个条目被拆成了两部作品 · ${groups.length} 组`,
        hint: '季的「来源 + id」完全相同就是同一个东西。勾上的并成一部，空出来的那部进回收站。',
        items: [...byId].map(([id, g]) => ({
          id,
          label: g.labels.filter(Boolean).join(' ↔ ') || `组 ${id}`,
          meta: `留「${titleOf.get(g.keepWorkId) ?? '?'}」；并掉 ${g.workIds.length - 1} 部`,
          checked: true,
        })),
      },
      apply: async (picked) => {
        const chosen = picked.map((id) => byId.get(id)).filter((g): g is CrossGroup => !!g)
        const r = await mergeCrossWork(chosen)
        return r.removed
          ? `并掉 ${r.merged} 条重复，${r.removed} 部重复作品进了回收站`
          : `并掉 ${r.merged} 条重复`
      },
    },
  ]
}

/* ------------------------------------------------------------------ */
/* 4. 对不上数据源的季度：按「这是第几季」认领条目                       */
/* ------------------------------------------------------------------ */

export function planRelink(works: Work[], seasons: Season[]): ReviewAction[] {
  const { workById, byWork } = liveMaps(works, seasons)
  const items: ReviewItem[] = []
  const workOf = new Map<string, string>()
  for (const [workId, ss] of byWork) {
    if (!ss.some((s) => sourceIdOf(s) != null)) continue
    const w = workById.get(workId)!
    for (const s of ss) {
      if (sourceIdOf(s) != null) continue
      items.push({
        id: s.id,
        label: `${w.title} · ${displayLabel(s)}`,
        meta: `${seasonMeta(s)} · 没有条目 id，分集没有出处`,
        checked: true,
      })
      workOf.set(s.id, workId)
    }
  }
  if (!items.length) return []
  return [
    {
      section: {
        id: 'relink',
        title: `对不上数据源的季度 · ${items.length} 条`,
        hint: '按作品去数据源搜一遍，用「这是第几季」认领它自己的条目，分集换成那一条的。认不上的会如实说，不会乱填。',
        items,
      },
      apply: async (picked) => {
        const perWork = new Map<string, string[]>()
        for (const id of picked) {
          const workId = workOf.get(id)
          if (!workId) continue
          const arr = perWork.get(workId) ?? []
          arr.push(id)
          perWork.set(workId, arr)
        }
        let linked = 0
        let unmatched = 0
        let failed = 0
        await repairInParallel([...perWork], async ([workId, ids]) => {
          try {
            const r = await relinkSeries(workId, ids)
            linked += r.linked
            unmatched += r.unmatched
            failed += r.failed
          } catch {
            failed += ids.length
          }
        })
        const parts: string[] = []
        if (linked) parts.push(`${linked} 季认领回了自己的条目，分集也换了`)
        if (unmatched) parts.push(`${unmatched} 季在数据源上没找到，保持原样`)
        if (failed) parts.push(`${failed} 季没拉到（检查网络或梯子）`)
        return parts.length ? parts.join('；') : '没有需要改的'
      },
    },
  ]
}

/* ------------------------------------------------------------------ */
/* 4b. 单个作品的「对不上数据源的季度」：先看清楚要认给谁               */
/* ------------------------------------------------------------------ */

/**
 * 「刷新所有季的资料」不再是点一下就改。
 *
 * 这条以前直接调 relinkSeries：哪里对不上、会认成哪一条，全靠系统在后台猜，
 * 猜错了用户只能事后发现分集变成别人的。现在先用 previewRelink 搜一遍、
 * 把每一季的候选摆出来——没有 id 的季可以在下拉里换一条，不想动的取消勾选，
 * 确认之后才写库。
 */
export function planRelinkWork(
  work: Work,
  preview: { seasons: RelinkSeasonPreview[]; error: string | null }
): ReviewAction[] {
  const actions: ReviewAction[] = []
  const withId = preview.seasons.filter((p) => p.haveId)
  const noId = preview.seasons.filter((p) => !p.haveId)

  if (withId.length) {
    actions.push({
      section: {
        id: 'refreshEp',
        title: `按条目 id 重拉分集 · ${withId.length} 季`,
        hint: '这些季已经有条目 id，直接问详情把分集换成数据源现在给的那份。不想动的取消勾选。',
        items: withId.map((p) => ({
          id: p.seasonId,
          label: `${work.title} · ${p.label}`,
          meta: '有条目 id · 分集以数据源为准',
        })),
      },
      apply: async (picked) => {
        let fixed = 0
        let native = 0
        let failed = 0
        for (const id of picked) {
          const r = await refreshSeasonEpisodes(id)
          if (r === 'fixed') fixed += 1
          else if (r === 'native') native += 1
          else if (r === 'failed') failed += 1
        }
        const parts: string[] = []
        if (fixed) parts.push(`${fixed} 季分集已对齐`)
        if (native) parts.push(`${native} 季按数据源原样保留（首集不从 1 起）`)
        if (failed) parts.push(`${failed} 季没拉到`)
        return parts.length ? parts.join('；') : '没有需要改的'
      },
    })
  }

  if (noId.length) {
    const candOf = new Map<string, RelinkSeasonPreview['candidates']>()
    for (const p of noId) candOf.set(p.seasonId, p.candidates)

    actions.push({
      section: {
        id: 'claim',
        title: `对不上数据源的季度 · ${noId.length} 条`,
        hint:
          '这些季没有条目 id。右边是从数据源搜到的候选，默认选最贴合的一条，认错了就换；' +
          '数据源上压根没有对得上的，就取消勾选保持原样。',
        items: noId.map((p) => {
          const opts = p.candidates.map((c) => ({
            value: c.value,
            label: `${c.title} · ${SLOT_LABEL[slotOf(c.item)]}${c.totalEps ? ` · 全 ${c.totalEps} 话` : ''}`,
          }))
          return {
            id: p.seasonId,
            label: `${work.title} · ${p.label}`,
            meta: p.candidates.length
              ? `候选 ${p.candidates.length} 条 · 首选 ${SLOT_LABEL[slotOf(p.candidates[0].item)]}`
              : '数据源上没有对得上的条目，保持原样',
            checked: p.candidates.length > 0,
            disabled: p.candidates.length === 0,
            options: opts,
            defaultOption: opts[0]?.value,
          }
        }),
      },
      apply: async (picked, choices) => {
        let linked = 0
        let failed = 0
        for (const seasonId of picked) {
          const cands = candOf.get(seasonId) ?? []
          const want = choices[seasonId] ?? cands[0]?.value
          const hit = cands.find((c) => c.value === want) ?? cands[0]
          if (!hit) continue
          const r = await claimSeason(seasonId, hit.item)
          if (r.ok) linked += 1
          else failed += 1
        }
        const parts: string[] = []
        if (linked) parts.push(`${linked} 季认领了条目，分集也换了`)
        if (failed) parts.push(`${failed} 季没认成，保持原样`)
        return parts.length ? parts.join('；') : '没有需要改的'
      },
    })
  }

  return actions
}

/* ------------------------------------------------------------------ */
/* 5. 分集号不从 1 开始：重拉一次分集                                    */
/* ------------------------------------------------------------------ */

export function planBadEpNo(works: Work[], seasons: Season[]): ReviewAction[] {
  const { workById, byWork } = liveMaps(works, seasons)
  const items: ReviewItem[] = []
  const workOf = new Map<string, string>()
  for (const [workId, ss] of byWork) {
    const w = workById.get(workId)!
    for (const s of ss) {
      if (s.epNoNative) continue
      const eps = s.episodes
      if (!eps || eps.length === 0) continue
      const min = Math.min(...eps.map((e) => e.no))
      if (min === 1) continue
      items.push({
        id: s.id,
        label: `${w.title} · ${displayLabel(s)}`,
        meta: `现在从第 ${min} 集起，会按条目 id 重拉一次分集`,
        checked: true,
      })
      workOf.set(s.id, workId)
    }
  }
  if (!items.length) return []
  return [
    {
      section: {
        id: 'badEp',
        title: `分集号不从 1 开始 · ${items.length} 条`,
        hint: '多半是早年把「系列累计编号」当成了季内集号。勾上的会按条目 id 重新问一次详情，数据源给什么就存什么——本来就从第 2 集起的，会记下来不再报。',
        items,
      },
      apply: async (picked) => {
        let fixed = 0
        let native = 0
        let noId = 0
        let gone = 0
        let failed = 0
        const tally = (r: Awaited<ReturnType<typeof refreshSeasonEpisodes>>) => {
          if (r === 'fixed') fixed += 1
          else if (r === 'native') native += 1
          else if (r === 'no-id') noId += 1
          else if (r === 'gone') gone += 1
          else failed += 1
        }
        const byWork = new Map<string | undefined, string[]>()
        for (const sid of picked) {
          const workId = workOf.get(sid)
          const ids = byWork.get(workId) ?? []
          ids.push(sid)
          byWork.set(workId, ids)
        }
        const refresh = (sid: string) => refreshSeasonEpisodes(sid).catch(() => 'failed' as const)
        await repairInParallel([...byWork], async ([workId, ids]) => {
          const missing: string[] = []
          for (const sid of ids) {
            const r = await refresh(sid)
            if (r === 'no-id' && workId) missing.push(sid)
            else tally(r)
          }
          if (workId && missing.length) {
            try {
              await relinkSeries(workId, missing)
            } catch {
              failed += missing.length
              return
            }
            for (const sid of missing) tally(await refresh(sid))
          }
        })
        const parts: string[] = []
        if (fixed) parts.push(`${fixed} 季集号已按数据源归位`)
        if (native) parts.push(`${native} 季数据源本身就不从第 1 集起，已记下不再报`)
        if (noId) parts.push(`${noId} 季没有条目 id，对不上数据源，没动`)
        if (gone) parts.push(`${gone} 季在上面并掉了，跳过`)
        if (failed) parts.push(`${failed} 季没拉到（检查网络或梯子）`)
        return parts.length ? parts.join('；') : '没有需要改的'
      },
    },
  ]
}

/* ------------------------------------------------------------------ */
/* 6. 进度和状态自相矛盾                                                */
/* ------------------------------------------------------------------ */

export function planProgress(
  works: Work[],
  seasons: Season[],
  which: 'over' | 'short'
): ReviewAction[] {
  const { workById, byWork } = liveMaps(works, seasons)
  const items: ReviewItem[] = []
  for (const [workId, ss] of byWork) {
    const w = workById.get(workId)!
    for (const s of ss) {
      if (which === 'over') {
        const total = seasonProgressType(w.type, s) === 'movie' ? 1 : s.totalEps
        if (total == null || s.watchedEps <= total) continue
        items.push({
          id: s.id,
          label: `${w.title} · ${displayLabel(s)}`,
          meta: `记到 ${s.watchedEps}，超过上限 ${total}，会改成 ${total}`,
          checked: true,
        })
      } else {
        const target = finishTarget(s, w.type)
        if (s.status !== 'done' || target == null || s.watchedEps >= target) continue
        items.push({
          id: s.id,
          label: `${w.title} · ${displayLabel(s)}`,
          meta: `标了看完，但只记到 ${s.watchedEps}/${target}，会按看完补满`,
          checked: true,
        })
      }
    }
  }
  if (!items.length) return []
  return [
    {
      section: {
        id: `progress:${which}`,
        title:
          which === 'over'
            ? `进度超过总集数 · ${items.length} 条`
            : `标了看完但进度没满 · ${items.length} 条`,
        hint:
          which === 'over'
            ? '超过总集数的那几集在数据源上不存在。默认压回总集数，改完会留一条「修正」日志，不会虚增「本月看了几集」。如果你其实是把下一季的集数记进来了，取消勾选，自己去改。'
            : '状态说看完了，进度却差几集。这里默认「以看完为准」把进度补满；如果你其实没看完，取消勾选，自己去详情页把状态改回「在追」——系统不知道你看到哪了。',
        items,
      },
      apply: async (picked) => {
        let n = 0
        for (const id of picked) {
          const s = await db.seasons.get(id)
          if (!s) continue
          const work = await db.works.get(s.workId)
          if (!work || work.deletedAt) continue
          const target = which === 'short' ? finishTarget(s, work.type)
            : seasonProgressType(work.type, s) === 'movie' ? 1 : s.totalEps
          if (target == null || (which === 'short' ? s.status !== 'done' || s.watchedEps >= target : s.watchedEps <= target)) continue
          // 走唯一写入口：修正也留一条 fix 日志，能在观看记录里查到；
          // monthEpisodes 会跳过 fix，所以不会虚增「本月看了几集」
          const res = await applyProgress({
            seasonId: id,
            toEp: target,
            source: 'fix',
            keepTime: true,
          })
          if (res) n += 1
        }
        return n ? `修正了 ${n} 条的进度` : '没有需要改的'
      },
    },
  ]
}

/* ------------------------------------------------------------------ */
/* 7. 季号不是 1..N                                                     */
/* ------------------------------------------------------------------ */

export function planSeasonOrder(works: Work[], seasons: Season[]): ReviewAction[] {
  const { workById, byWork } = liveMaps(works, seasons)
  const items: ReviewItem[] = []
  for (const [workId, ss] of byWork) {
    if (ss.length < 2) continue
    const orders = ss.map((s) => s.order).sort((a, b) => a - b)
    if (!orders.some((o, i) => o !== i + 1)) continue
    const w = workById.get(workId)!
    items.push({
      id: workId,
      label: w.title,
      meta: `现在是 ${orders.join('、')}，会重排成 1 到 ${orders.length}（季名不动）`,
      checked: true,
    })
  }
  if (!items.length) return []
  return [
    {
      section: {
        id: 'order',
        title: `季号不是 1 到 N · ${items.length} 部`,
        hint: '并季、拆番外之后留下的空洞或重号。只重排季号，季名一个字都不改——「第 3 季」按位置改成「第 2 季」就是编数据。',
        items,
      },
      apply: async (picked) => {
        let n = 0
        for (const id of picked) {
          await dedupeSeasons(id)
          n += 1
        }
        return n ? `重排了 ${n} 部作品的季号` : '没有需要重排的'
      },
    },
  ]
}

/* ------------------------------------------------------------------ */
/* 8. 外站残缺条目：换源重收                                            */
/* ------------------------------------------------------------------ */

export function planRescue(works: Work[], seasons: Season[]): ReviewAction[] {
  const { byWork } = liveMaps(works, seasons)
  const items: ReviewItem[] = []
  for (const w of works) {
    if (w.deletedAt) continue
    const ss = byWork.get(w.id) ?? []
    const weak = ss.filter((s) => s.source === 'iqiyi' && s.totalEps == null)
    if (!weak.length) continue
    items.push({
      id: w.id,
      label: w.title,
      meta: `${weak.length} 季缺总集数，会按系列名重收到直连源；旧条目进回收站，7 天内可恢复`,
      checked: true,
    })
  }
  if (!items.length) return []
  return [
    {
      section: {
        id: 'rescue',
        title: `外站条目缺总集数 · ${items.length} 部`,
        hint: '优酷/腾讯的聚合接口经常只给「更新至 N 集」，算不了百分比、判不了看完。换源重收会建一部新作品、尽量把进度搬到第一季，旧的在回收站里。',
        items,
      },
      apply: async (picked) => {
        let done = 0
        const fails: string[] = []
        for (const id of picked) {
          const r = await rescueWork(id)
          if (r.ok) done += 1
          else fails.push(r.message)
        }
        return done
          ? `换源重收了 ${done} 部${fails.length ? `，${fails.length} 部没换成功` : ''}`
          : `没换成：${fails[0] ?? '没找到直连条目'}`
      },
    },
  ]
}

/* ------------------------------------------------------------------ */
/* 9. 补齐缺的季度                                                      */
/* ------------------------------------------------------------------ */

/**
 * 补季的候选是「搜出来的」，不是「确定的」：
 * 同一部作品在数据源上可能有中配版、总集篇、PV 混在结果里，
 * 判重挡掉一部分，剩下的该不该收只有用户知道。
 */
export function planAppend(work: Work, items: BiliItem[], mixed: boolean): ReviewAction[] {
  if (!items.length) return []
  const byId = new Map(items.map((it, i) => [`a${i}`, it]))
  return [
    {
      section: {
        id: 'append',
        title: `「${work.title}」还缺 ${items.length} 个季度`,
        hint: mixed
          ? '这个系列在原源没找齐，下面混了别家的条目。不想要哪一条就取消勾选——混源会记在体检里，不会悄悄混。'
          : '勾上的会补进这个系列，排在最后。不想要的取消勾选。',
        items: [...byId].map(([id, it]) => ({
          id,
          label: it.title,
          meta: `${it.totalEps != null ? `${it.totalEps} 集` : '集数未知'} · ${SLOT_LABEL[slotOf(it)]}`,
          checked: true,
        })),
      },
      apply: async (picked) => {
        const chosen = picked.map((id) => byId.get(id)).filter((it): it is BiliItem => !!it)
        if (!chosen.length) return null
        const { added, foreign } = await appendSeasons(work.id, chosen)
        if (!added.length) return '没有新增（都收过了）'
        return foreign.length
          ? `补进了 ${added.length} 个季度，其中 ${foreign.length} 个是别的源（原源没找到）`
          : `补进了 ${added.length} 个季度`
      },
    },
  ]
}

/* ------------------------------------------------------------------ */
/* 把这一切拼成面板                                                     */
/* ------------------------------------------------------------------ */

const HINT =
  '这些都是系统按规则猜的。不对的取消勾选，漏掉的想一想能不能在下面补上；确认之前一条都不会写进库。'

export function planOf(title: string, actions: ReviewAction[], hint = HINT): ReviewPlan | null {
  const real = actions.filter((a) => a.section.items.length > 0)
  if (!real.length) return null
  return { title, hint, confirmLabel: '确认执行', actions: real }
}

export function planRegionReview(suggestions: RegionSuggestion[]): ReviewPlan | null {
  const byId = new Map(suggestions.map((s) => [s.work.id, s]))
  return planOf('复核产地', [{
    section: {
      id: 'region',
      title: `建议修改 · ${suggestions.length} 部`,
      items: suggestions.map(({ work, region, evidence }) => ({
        id: work.id,
        label: work.title,
        meta: `${work.origin ? REGION_LABEL[work.origin] : '未标注'} → ${REGION_LABEL[region]} · ${evidence}`,
      })),
    },
    apply: async (picked) => db.transaction('rw', db.works, async () => {
      let changed = 0
      let skipped = 0
      for (const id of new Set(picked)) {
        const suggestion = byId.get(id)
        if (!suggestion) continue
        const current = await db.works.get(id)
        if (!current || current.deletedAt || current.originManual || current.origin !== suggestion.work.origin ||
            current.originAt !== suggestion.work.originAt || current.updatedAt !== suggestion.work.updatedAt) {
          skipped += 1
          continue
        }
        await db.works.update(id, {
          origin: suggestion.region,
          originAt: Math.max(Date.now(), (current.originAt ?? 0) + 1),
        })
        changed += 1
      }
      return `已调整 ${changed} 部${skipped ? `，跳过 ${skipped} 部已变动的作品` : ''}`
    }),
  }], '只修改勾选项的产地；不会更换来源或改动进度。证据不足、来源冲突及手动标注不列为建议。')
}

export interface PlanExtra {
  extras: ExtraHit[]
  twins: TwinGroup[]
  dupes: TwinGroup[]
  cross: CrossGroup[]
}

/** 「全部修好」：所有能自动修的都摆出来，一次确认，但一条都不许悄悄动 */
export function planFixAll(
  works: Work[],
  seasons: Season[],
  extra: PlanExtra
): ReviewPlan | null {
  // 番外会被并走，它的原作品就别再出现在「合并同系列」里——同一件事两个入口会打架
  const skip = new Set(extra.extras.map((h) => h.workId))
  return planOf('修掉这些', [
    ...planCross(extra.cross, works),
    ...planExtras(extra.extras),
    ...planMergeSeries(works, seasons, { skip }),
    ...planDupSeasons(works, seasons),
    ...planTwins(extra.twins, 'twins'),
    ...planTwins(extra.dupes, 'dupes'),
    ...planRelink(works, seasons),
    ...planBadEpNo(works, seasons),
    ...planProgress(works, seasons, 'over'),
    ...planProgress(works, seasons, 'short'),
    ...planSeasonOrder(works, seasons),
    ...planRescue(works, seasons),
  ])
}

export type PlanKind =
  | 'merge'
  | 'dupSeason'
  | 'twins'
  | 'dupes'
  | 'extras'
  | 'cross'
  | 'relink'
  | 'badEpNo'
  | 'over'
  | 'doneShort'
  | 'seasonOrder'
  | 'rescue'

/** 体检里的一条工单 → 它自己的那张清单（范围就是这条工单报的那些） */
export function planFor(
  kind: PlanKind,
  works: Work[],
  seasons: Season[],
  extra: PlanExtra
): ReviewPlan | null {
  switch (kind) {
    case 'merge':
      return planOf('合并同系列的作品', planMergeSeries(works, seasons))
    case 'dupSeason':
      return planOf('并掉重复的季', planDupSeasons(works, seasons))
    case 'twins':
      return planOf('并掉真名相同的两季', planTwins(extra.twins, 'twins'))
    case 'dupes':
      return planOf('并掉对得上号的那一季', planTwins(extra.dupes, 'dupes'))
    case 'extras':
      return planOf('把番外并回正片那一组', planExtras(extra.extras))
    case 'cross':
      return planOf('并掉重复的作品', planCross(extra.cross, works))
    case 'relink':
      return planOf('让这些季度对回数据源', planRelink(works, seasons))
    case 'badEpNo':
      return planOf('按数据源重拉分集', planBadEpNo(works, seasons))
    case 'over':
      return planOf('把超出的进度压回总集数', planProgress(works, seasons, 'over'))
    case 'doneShort':
      return planOf('把标了看完的进度补满', planProgress(works, seasons, 'short'))
    case 'seasonOrder':
      return planOf('重排季号', planSeasonOrder(works, seasons))
    case 'rescue':
      return planOf('换源重收', planRescue(works, seasons))
  }
}
