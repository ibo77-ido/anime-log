import { db } from '@/db'
import { readSeasonNo } from '@/lib/guess'
import { searchScope } from '@/lib/searchScope'
import { absorbSeason, isUnresolvedEntryTitle, normalizeSeasonOrder, seasonKeyOf } from '@/lib/series'
import { findCompanionHost, isLibraryCompanion } from '@/lib/librarySeries'
import { primarySourceKey, sourceIdOf, sourceOf } from '@/lib/source'
import { isStandaloneItem, STANDALONE_TITLE } from '@/lib/standalone'
import { librarySeriesKey, normalizeTitle, reZeroEntry, solidChars } from '@/lib/text'
import type { Season, Work } from '@/types'

/**
 * 按数据源核对「这一季到底是什么」。
 *
 * 为什么不能只看库里的季名：季名正是要核对的东西。上一轮已经把它改成
 * 「数据源标题里有什么就存什么」，但用户库里那批是**旧数据**——
 * 「第 4 季」是当年按位置编出来的，不是任何一条搜索结果。
 * 拿它当证据等于自证，所以只能去问数据源：这条 id 的真名是什么。
 *
 * 只认两种硬证据，其余一律不动：
 *
 * 1. **真名说它不是季**（番外 / OVA / 剧场版 / 前传 / 院线电影）
 *    → 它跟正片**在同一组**，但标成 extra、不占季号，季名换成它自己的名字。
 *    以前这里是「拆成独立作品」，结果一个系列在列表里散成三四块
 *    （沧元图 / 元初山番外篇 / 东宁府番外篇）——番外是这个系列的一部分。
 *    《沧元图 元初山番外篇》的 Bangumi tags 里连「番外」两个字都没有，
 *    所以判定必须是 tags 或标题任一命中。
 *
 * 2. **数据源片名一致，且没有相反的季号或分篇证据**
 *    → 列为疑似重复，交用户确认是否要合并。
 *
 * 认不出来的（没有 id、外站条目、接口不通）——留着不动，也不报。
 */

export interface SeasonMeta {
  title: string
  standalone: boolean
  /**
   * 这次没问到（超时 / 5xx / 断网）。
   *
   * 和「问到了、但数据源没打番外 tag」是两件事：
   * 前者没有结论，不能当成「它确实是正片」，否则一个真番外会被安静地并进正片。
   */
  failed?: boolean
}

export interface AuditPorts {
  /** 批量查 Bangumi 条目：真名 + 是不是独立作品 */
  bgmMeta(ids: number[], signal?: AbortSignal): Promise<Record<number, SeasonMeta>>
  /** 查 B 站条目真名；查不到返回空串 */
  biliTitle(id: number, signal?: AbortSignal): Promise<string>
}

export interface ExtraHit {
  workId: string
  workTitle: string
  seasonId: string
  label: string
  /** 数据源给的真名：番外就用它当季名 */
  realTitle: string
  targetWorkId?: string
}

interface SeasonMergeMember {
  id: string
  workId: string
  sourceKey: string | null
  label: string
  entryTitle: Season['entryTitle']
  kind: Season['kind']
  totalEps: Season['totalEps']
}

interface SeasonMergeGroup {
  seasonIds: string[]
  members: SeasonMergeMember[]
  keepSeasonId: string
}

/** 保存确认时必须仍成立的证据；观看进度不是身份。 */
function mergeGroup(rows: Season[]): SeasonMergeGroup {
  return {
    seasonIds: rows.map(s => s.id),
    members: rows.map(s => ({
      id: s.id, workId: s.workId, sourceKey: primarySourceKey(s),
      label: s.label, entryTitle: s.entryTitle, kind: s.kind, totalEps: s.totalEps,
    })),
    keepSeasonId: rows[0].id,
  }
}

export interface TwinGroup extends SeasonMergeGroup {
  workId: string
  workTitle: string
  realTitle: string
  labels: string[]
}

/** 同一个条目被拆成了两部作品（跨作品判重） */
export interface CrossGroup extends SeasonMergeGroup {
  sourceKey: string
  workIds: string[]
  keepWorkId: string
  realTitle: string
  labels: string[]
}

export interface AuditResult {
  extras: ExtraHit[]
  twins: TwinGroup[]
  /** 同一季的重复：一份有条目 id、另一份没有，靠「季号 + 集数」认出来 */
  dupes: TwinGroup[]
  /** 同一个条目被拆成了两部作品 */
  cross: CrossGroup[]
  /** 真正问到结果的季数，用来区分「查过没有」和「没查」 */
  checked: number
  /** 有没有因为连不上数据源而少查 */
  partial: boolean
  /** 有多少条是「问过但没问到」——和「没查」分开，界面要说得清 */
  unverified: number
  /** 尚未排到本轮的条目。 */
  remaining: number
}


async function jsonOf(url: string, ms: number, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  // 探一个 id 不该拖住整个体检：4 秒没有就认输，按「这次不知道」处理
  const ac = new AbortController()
  const cancel = () => ac.abort()
  if (signal?.aborted) return null
  signal?.addEventListener('abort', cancel, { once: true })
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const res = await fetch(url, { signal: ac.signal })
    const j = await res.json()
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : null
  } catch {
    return null
  } finally {
    clearTimeout(t)
    signal?.removeEventListener('abort', cancel)
  }
}

/**
 * 查过的结论记在这里。
 *
 * 没有它，每次打开体检都要把全库重查一遍；B 站那条还是逐个查的，
 * 几十季就是几十次网络往返——界面看着就是「卡死」。
 * 一次会话里同一条目问一次就够，它的真名不会变。
 */
const metaCache = new Map<string, SeasonMeta>()
const failedLookups = new Set<string>()

/** 重置核对缓存，用于隔离不同的测试番库。 */
export function clearMetaCache(): void {
  metaCache.clear()
  failedLookups.clear()
}

/** 一次体检最多问多少条：再多就不是体检，是在爬站了 */
const MAX_LOOKUPS = 40
/** B 站条目并行查，最多同时几条 */
const BILI_PARALLEL = 4

export const realPorts: AuditPorts = {
  async bgmMeta(ids, signal) {
    if (!ids.length) return {}
    const j = await jsonOf(`/api/bgm/meta?ids=${ids.join(',')}`, 8000, signal)
    // 整条请求失败（超时/服务没起来）不能返回空对象冒充「问过了、都没有」
    if (!j) throw new Error('Bangumi 详情接口没响应')
    const raw = (j?.items ?? {}) as Record<
      string,
      { title?: string; standalone?: boolean; failed?: boolean }
    >
    const out: Record<number, SeasonMeta> = {}
    for (const [k, v] of Object.entries(raw)) {
      out[Number(k)] = {
        title: String(v?.title ?? ''),
        standalone: !!v?.standalone,
        failed: !!v?.failed,
      }
    }
    return out
  },
  async biliTitle(id, signal) {
    const j = await jsonOf(`/api/bili/season?id=${id}`, 4000, signal)
    return String(j?.title ?? '')
  },
}

/** 判重不能照搬搜索规则：「五等分的新娘∬」的符号就是续作标记。 */
function nameKey(title: string): string {
  return normalizeTitle(title).replace(/\s+/g, '').toLowerCase()
}

export interface AuditOptions {
  /** 每查完一条报一次，界面用来显示「正在核对 12/40」而不是干等 */
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

export async function auditSeasons(
  works: Work[],
  seasons: Season[],
  ports: AuditPorts = realPorts,
  opts: AuditOptions = {}
): Promise<AuditResult> {
  const live = new Map(works.filter((w) => !w.deletedAt).map((w) => [w.id, w]))
  const byWork = new Map<string, Season[]>()
  for (const s of seasons) {
    if (!live.has(s.workId)) continue
    const arr = byWork.get(s.workId) ?? []
    arr.push(s)
    byWork.set(s.workId, arr)
  }

  // 单季作品不存在「混进来」和「收了两遍」，一条都不查
  const multi = [...byWork.entries()].filter(([, ss]) => ss.length >= 2)
  /*
   * 但「已经散成独立作品的番外」恰恰都是单季作品（老版本拆出去的）。
   * 先按本地证据挑出候选，真名跟下面一起问数据源。
   */
  const cand = planScatterCand(works, byWork, live)
  if (!multi.length && !cand.length) {
    const cross = planCrossWork(works, seasons)
    return { extras: [], twins: [], dupes: [], cross, checked: 0, partial: false, unverified: 0, remaining: 0 }
  }

  /*
   * 按「来源:id」存，不按裸 id —— B 站 season 号和 Bangumi subject 号是两个编号空间，
   * 撞号了会把两个站不相干的条目当成同一条。
   */
  const meta = new Map<string, SeasonMeta>()
  const queued = new Set<string>()
  const need: { key: string; source: 'bgm' | 'bili'; id: number }[] = []
  const askAbout = (s: Season) => {
    const src = sourceOf(s)
    if (src === 'iqiyi') return // 外站没有按 id 查详情的接口
    const id = sourceIdOf(s)
    const key = primarySourceKey(s)
    if (id == null || !key) return
    if (queued.has(key)) return
    queued.add(key)
    // 这一轮已经问过的直接拿结论
    const hit = metaCache.get(key)
    if (hit) meta.set(key, hit)
    else need.push({ key, source: src, id })
  }
  for (const [, ss] of multi) for (const s of ss) askAbout(s)
  for (const c of cand) {
    const s = byWork.get(c.workId)?.[0]
    if (s) askAbout(s)
  }
  // 没轮到的先查；上一次失败的放在后面，不让前 40 条超时挡住其余条目。
  const todo = need.sort((a, b) => Number(failedLookups.has(a.key)) - Number(failedLookups.has(b.key)))
    .slice(0, MAX_LOOKUPS)
  const remaining = need.length - todo.length

  /** 「问过但没问到」的条数：和「没查」分开计数，界面要说得清 */
  let unverified = 0
  const total = todo.length
  let done = 0
  const signal = opts.signal
  const save = (key: string, result?: SeasonMeta) => {
    if (signal?.aborted) return
    if (result?.title && !result.failed) {
      const hit = { ...result, standalone: isStandaloneItem(result) }
      meta.set(key, hit)
      metaCache.set(key, hit)
      failedLookups.delete(key)
    } else {
      unverified += 1
      failedLookups.add(key)
    }
    done += 1
    opts.onProgress?.(done, total)
  }
  opts.onProgress?.(0, total)

  // Bangumi 的批量和 B 站的队列互不阻塞。
  const bgmTodo = todo.filter((x) => x.source === 'bgm')
  const fetchBgm = async () => {
    if (!bgmTodo.length || signal?.aborted) return
    try {
      const got = await ports.bgmMeta(bgmTodo.map((x) => x.id), signal)
      for (const x of bgmTodo) save(x.key, got[x.id])
    } catch {
      for (const x of bgmTodo) save(x.key)
    }
  }

  const biliTodo = todo.filter((x) => x.source === 'bili')
  let next = 0
  const fetchBili = async () => {
    while (next < biliTodo.length && !signal?.aborted) {
      const x = biliTodo[next++]
      try {
        save(x.key, { title: await ports.biliTitle(x.id, signal), standalone: false })
      } catch {
        save(x.key)
      }
    }
  }
  await Promise.all([fetchBgm(), ...Array.from({ length: Math.min(BILI_PARALLEL, biliTodo.length) }, fetchBili)])

  const extras: ExtraHit[] = []
  const twins: TwinGroup[] = []
  const dupes: TwinGroup[] = []
  let checked = 0
  const seriesOf = (title: string) => solidChars(normalizeTitle(librarySeriesKey(title)))

  /*
   * 散出去的单季番外：拿真名算出它属于哪个系列，库里得有那部正片才认。
   * 真名拿不到就退回它自己的作品名/季名——宁可这条不报，也不瞎并。
   */
  if (cand.length) {
    const hosts = works.filter(
      (w) => live.has(w.id) && !isLibraryCompanion(w) && (byWork.get(w.id) ?? []).some((s) => s.kind !== 'extra')
    )
    for (const c of cand) {
      const s = byWork.get(c.workId)?.[0]
      if (!s) continue
      const key = primarySourceKey(s)
      const m = key ? meta.get(key) : undefined
      const original = live.get(c.workId)!
      const title = m?.title || c.workTitle
      const host = findCompanionHost(
        [title, c.workTitle, original.titleOriginal ?? '', ...original.aliases, c.label],
        hosts.filter((h) => h.id !== c.workId)
      )
      if (!host) continue
      if (m?.title) checked += 1
      extras.push({ ...c, realTitle: title, targetWorkId: host.id })
    }
  }

  for (const [workId, ss] of multi) {
    const work = live.get(workId)
    if (!work) continue
    const reZero = reZeroEntry(work.title)
    const seen = new Map<string, Season[]>()
    /** 有条目 id 的季：真名 → 它是第几季（真名里没季号、又正好等于系列名，就是第 1 季） */
    const byNo = new Map<number, { s: Season; title: string }>()

    for (const s of ss) {
      const key = primarySourceKey(s)
      const m = key ? meta.get(key) : undefined
      if (!m || !m.title) continue
      checked += 1

      const knownExtra = reZero && reZeroEntry(`${reZero.title} ${m.title}`)?.extra
      if (m.standalone || knownExtra || s.kind === 'extra') {
        /*
         * 已经标成 extra 的就不再报了——不然点了「并回」，下次打开还是这几条，
         * 用户会以为没修好。番外留在组里是对的，只是不该再当季号用。
         */
        const restoreName = (m.standalone || knownExtra) && !s.entryTitle && isUnresolvedEntryTitle(s.label) && !isUnresolvedEntryTitle(m.title)
        if (s.kind !== 'extra' || restoreName) {
          extras.push({
            workId,
            workTitle: work.title,
            seasonId: s.id,
            label: s.label,
            realTitle: m.title,
          })
        }
        continue
      }

      const no = readSeasonNo(m.title) ?? (solidChars(normalizeTitle(m.title)) === seriesOf(work.title) ? 1 : 0)
      if (no > 0 && !byNo.has(no)) byNo.set(no, { s, title: m.title })

      const k = nameKey(m.title)
      if (!k) continue
      const arr = seen.get(k) ?? []
      arr.push(s)
      seen.set(k, arr)
    }

    for (const [k, arr] of seen) {
      if (arr.length < 2) continue
      /*
       * 同一个条目收了两遍（来源 + id 都一样）归体检里那条「同一季被收了两次」管，
       * 它已经有「修」按钮了。这里只管**不同 id、真名却相同**的——
       * 也就是从两个源各收了一份，那种没别的路能并。
       */
      if (new Set(arr.map((s) => seasonKeyOf(s))).size < 2) continue
      const title = meta.get(primarySourceKey(arr[0]) ?? '')?.title ?? k
      const fromSource = searchScope(title)
      const labels = arr.map((s) => searchScope(s.entryTitle || s.label))
      const distinctParts = new Set(labels.map((scope) => scope.part))
      const distinctSeasons = new Set(labels.map((scope) => scope.season).filter((n) => n != null))
      // 没有明确季号的来源标题可能是整部作品的总标题，不能覆盖互相冲突的季号。
      if (distinctParts.size > 1 || (fromSource.season == null && distinctSeasons.size > 1)) continue
      // 留进度最多的那份；一样多就留季号靠前的
      const sorted = [...arr].sort((a, b) => b.watchedEps - a.watchedEps || a.order - b.order)
      twins.push({
        workId,
        workTitle: work.title,
        ...mergeGroup(sorted),
        realTitle: title,
        labels: sorted.map((s) => s.label),
      })
    }

    /*
     * 没有条目 id 的季，只能靠「季名里的季号 + 集数」去和有条目 id 的那一季对。
     * 两条都对上才并：季号是它自己的说法，集数是硬指标，一起对上几乎不可能是两季。
     *
     * 用户库里就是这样：《鬼灭之刃》有个「第 6 季」其实是 B 站的第一季（26 集），
     * 而真正的「第 1 季」是早年手动加的、没有 id；《葬送的芙莉莲》同理。
     * 旧体检对这两条一点办法都没有——一条没 id，跨作品判重也够不着。
     */
    for (const s of ss) {
      if (sourceIdOf(s) != null) continue
      const no = readSeasonNo(s.label)
      if (!no) continue
      const target = byNo.get(no)
      if (!target) continue
      if (s.totalEps != null && target.s.totalEps != null && s.totalEps !== target.s.totalEps) continue
      dupes.push({
        workId,
        workTitle: work.title,
        // 留有条目 id 的那份：它有证据，也是能被别的设备对上的那份
        ...mergeGroup([target.s, s]),
        realTitle: target.title,
        labels: [target.s.label, s.label],
      })
    }
  }

  const cross = planCrossWork(works, seasons, meta)
  return { extras, twins, dupes, cross, checked, partial: remaining > 0 || unverified > 0, unverified, remaining }
}

/**
 * 「已经散成独立作品的番外」的候选（老版本「拆出」留下的）。
 *
 * 这些作品名下只有一季，`multi` 里根本没有它们，所以得单独挑：
 * 作品名或季名本身像番外/OVA/剧场版，就是候选。
 *
 * 这里**不下结论**：拆出去的作品名常常只剩「元初山番外篇」，
 * 靠它算不出系列名（seriesKey 会把「元初山番外篇」剥成「元初山」），
 * 必须问数据源拿真名「沧元图 元初山番外篇」才认得出它属于谁。
 */
function planScatterCand(
  works: Work[],
  byWork: Map<string, Season[]>,
  live: Map<string, Work>
): ExtraHit[] {
  const out: ExtraHit[] = []
  for (const w of works) {
    if (!live.has(w.id)) continue
    const ss = byWork.get(w.id) ?? []
    if (ss.length !== 1) continue
    const s = ss[0]
    const looksExtra = isLibraryCompanion(w) || s.kind === 'extra' || STANDALONE_TITLE.test(s.label ?? '')
    if (!looksExtra) continue
    out.push({ workId: w.id, workTitle: w.title, seasonId: s.id, label: s.label, realTitle: '' })
  }
  return out
}

/**
 * 把认出来的番外并回正片那一组，标成 extra。
 *
 * 以前这里是「拆出去各自成部」，结果一个系列在列表里散成三四块：
 * 沧元图 / 元初山番外篇 / 东宁府番外篇。番外是这个系列的一部分，
 * 应该留在同一个组里，只是**不占季号**——显示它自己的名字，不叫「第 4 季」。
 */
export async function absorbExtras(
  hits: ExtraHit[]
): Promise<{ moved: number; marked: number }> {
  if (!hits.length) return { moved: 0, marked: 0 }
  const now = Date.now()
  const works = (await db.works.toArray()).filter((w) => !w.deletedAt)
  const all = await db.seasons.toArray()
  const byWork = new Map<string, Season[]>()
  for (const s of all) {
    const arr = byWork.get(s.workId) ?? []
    arr.push(s)
    byWork.set(s.workId, arr)
  }
  /** 能当「主作品」的：名下还有正片季的那几部 */
  const hosts = works.filter((w) =>
    !isLibraryCompanion(w) && (byWork.get(w.id) ?? []).some((s) => s.kind !== 'extra')
  )
  const touched = new Set<string>()
  let moved = 0
  let marked = 0

  for (const h of hits) {
    const s = await db.seasons.get(h.seasonId)
    if (!s || s.workId !== h.workId) continue
    const original = works.find((w) => w.id === s.workId)
    const host = hosts.find((w) => w.id === h.targetWorkId)
    if (h.targetWorkId && (!host || !original)) continue
    const displayTitle = host && original && !isUnresolvedEntryTitle(original.title) ? original.title : h.realTitle
    const patch: Partial<Season> = { kind: 'extra', updatedAt: now }
    if (!s.entryTitle && !isUnresolvedEntryTitle(displayTitle)) patch.entryTitle = displayTitle
    if (host && original?.type === 'movie' && !s.sourceTypeLabel) patch.sourceTypeLabel = '电影'
    if (host && !s.coverUrl && original?.coverUrl) patch.coverUrl = original.coverUrl
    if (host) {
      await db.seasons.update(s.id, { ...patch, workId: host.id })
      touched.add(host.id)
      touched.add(s.workId)
      moved += 1
      // 原来那部作品空了就软删（留墓碑，别让同步把它送回来）
      const left = await db.seasons.where('workId').equals(s.workId).count()
      if (!left) {
        const w = await db.works.get(s.workId)
        if (w && !w.deletedAt) {
          await db.works.update(w.id, { deletedAt: now, updatedAt: now })
          await db.graves.put({ id: w.id, at: now, kind: 'work' })
        }
      }
    } else {
      // 没有能并回去的主作品：就地标成 extra，它本来就是某个组里的番外
      await db.seasons.update(s.id, patch)
      touched.add(s.workId)
      if (s.kind !== 'extra' || patch.entryTitle) marked += 1
    }
  }

  for (const id of touched) await normalizeSeasonOrder(id)
  return { moved, marked }
}

/** 在写事务内重读全部成员；任意一季的证据过期，整组都不能执行。 */
async function readMergeGroup(group: SeasonMergeGroup) {
  const ids = group.members.map(s => s.id)
  if (ids.length < 2 || new Set(ids).size !== ids.length) return
  const rows = (await db.seasons.bulkGet(ids)).filter((s): s is Season => !!s)
  if (rows.length !== ids.length || rows.some((s, i) => {
    const expected = group.members[i]
    return s.workId !== expected.workId || primarySourceKey(s) !== expected.sourceKey ||
      s.label !== expected.label || s.entryTitle !== expected.entryTitle ||
      s.kind !== expected.kind || s.totalEps !== expected.totalEps
  })) return
  const keep = rows.find(s => s.id === group.keepSeasonId)
  if (keep) return { keep, rows }
}

/** 同一季收了两遍：并成一季，进度取大，日志跟着走，旧季留墓碑 */
export async function mergeTwins(groups: TwinGroup[]): Promise<number> {
  if (!groups.length) return 0
  const now = Date.now()
  let merged = 0
  for (const g of groups) {
    merged += await db.transaction('rw', db.works, db.seasons, db.logs, db.graves, async () => {
      const current = await readMergeGroup(g)
      if (!current || current.rows.some(s => s.workId !== g.workId)) return 0
      const work = await db.works.get(g.workId)
      if (!work || work.deletedAt) return 0

      const { rows } = current
      let keep = current.keep
      // 原定保留季占组里最靠前的季号，不能按当前进度重选。
      const minOrder = Math.min(...rows.map(s => s.order))
      if (keep.order !== minOrder) {
        await db.seasons.update(keep.id, { order: minOrder, updatedAt: now })
        keep = { ...keep, order: minOrder, updatedAt: now }
      }
      for (const lose of rows) {
        if (lose.id === keep.id) continue
        await absorbSeason(keep, lose, now)
        keep = (await db.seasons.get(keep.id)) ?? keep
      }

      // 只有实际合并才补齐季号（只动 order，不动季名）。
      const left = (await db.seasons.where('workId').equals(g.workId).toArray()).sort(
        (a, b) => a.order - b.order
      )
      for (let i = 0; i < left.length; i += 1) {
        if (left[i].order !== i + 1) {
          await db.seasons.update(left[i].id, { order: i + 1, updatedAt: now })
        }
      }
      return rows.length - 1
    })
  }
  return merged
}

/* ------------------------------------------------------------------ */
/* 跨作品判重：同一个条目被拆成了两部作品                                */
/* ------------------------------------------------------------------ */

/**
 * 同一个条目出现在两部作品下。
 *
 * 这不是理论问题：用户库里「元初山番外篇」和「第 7 季」就是同一个 id（516413，7 集），
 * 「东宁府番外篇」和「第 8 季」同理。上一次「拆出」点了两遍，第二遍没拿到真名，
 * 就用季名当作品名建了两部新作品——于是同一个番外在库里出现了两次。
 *
 * 同一部作品内判重（dupSeason）只认 workId 相同的季，跨作品完全够不着，
 * 所以这两条垃圾作品一直留在库里，体检也说「正常」。
 */
export function planCrossWork(
  works: Work[],
  seasons: Season[],
  meta: Map<string, SeasonMeta> = new Map()
): CrossGroup[] {
  const live = new Map(works.filter((w) => !w.deletedAt).map((w) => [w.id, w]))
  const byKey = new Map<string, Season[]>()
  for (const s of seasons) {
    if (!live.has(s.workId)) continue
    const k = primarySourceKey(s)
    if (!k) continue
    const arr = byKey.get(k) ?? []
    arr.push(s)
    byKey.set(k, arr)
  }

  const ordinal = (t: string) => /^\s*第\s*\d+\s*季\s*$/.test(t)
  const out: CrossGroup[] = []

  for (const [k, arr] of byKey) {
    const workIds = [...new Set(arr.map((s) => s.workId))]
    if (workIds.length < 2) continue

    // 留下名字像样的那部：纯序号的作品名（「第 7 季」）是当年编出来的
    const ranked = workIds
      .map((id) => {
        const w = live.get(id)!
        const own = arr.filter((s) => s.workId === id)
        return { id, w, own }
      })
      .sort((a, b) => {
        const ao = ordinal(a.w.title) ? 1 : 0
        const bo = ordinal(b.w.title) ? 1 : 0
        return ao - bo || b.own.length - a.own.length || (a.w.createdAt ?? 0) - (b.w.createdAt ?? 0)
      })
    const keep = ranked[0]
    const others = arr.filter((s) => s.workId !== keep.id)

    out.push({
      sourceKey: k,
      ...mergeGroup([...keep.own, ...others]),
      workIds: workIds,
      keepWorkId: keep.id,
      realTitle:
        meta.get(k)?.title ?? keep.own[0]?.label?.trim() ?? keep.w.title,
      labels: [keep.own[0]?.label ?? keep.w.title, ...others.map((s) => s.label)],
    })
  }

  return out
}

/**
 * 把重复的那几季并到留下的作品下；并空了的那部软删除（留墓碑，别让同步送回来）。
 */
export async function mergeCrossWork(groups: CrossGroup[]): Promise<{ merged: number; removed: number }> {
  if (!groups.length) return { merged: 0, removed: 0 }
  const now = Date.now()
  let merged = 0
  let removed = 0

  for (const g of groups) {
    const result = await db.transaction('rw', db.works, db.seasons, db.logs, db.graves, async () => {
      const current = await readMergeGroup(g)
      if (!current || current.keep.workId !== g.keepWorkId) return
      const { rows } = current
      if (!g.sourceKey || rows.some(s => primarySourceKey(s) !== g.sourceKey)) return
      const workIds = new Set(rows.map(s => s.workId))
      if (workIds.size < 2 || workIds.size !== g.workIds.length ||
          g.workIds.some(id => !workIds.has(id))) return
      const works = await db.works.bulkGet([...workIds])
      if (works.some(w => !w || w.deletedAt)) return

      let keep = current.keep
      for (const lose of rows) {
        if (lose.id === keep.id) continue
        await absorbSeason(keep, lose, now)
        keep = (await db.seasons.get(keep.id)) ?? keep
      }

      // 并空了的那几部：软删除 + 墓碑
      let removed = 0
      for (const workId of workIds) {
        if (workId === g.keepWorkId) continue
        if (await db.seasons.where('workId').equals(workId).count()) continue
        await db.works.update(workId, { deletedAt: now, updatedAt: now })
        await db.graves.put({ id: workId, at: now, kind: 'work' })
        removed += 1
      }
      await db.works.update(g.keepWorkId, { updatedAt: now })
      return { merged: rows.length - 1, removed }
    })
    if (!result) continue
    merged += result.merged
    removed += result.removed
  }
  return { merged, removed }
}
