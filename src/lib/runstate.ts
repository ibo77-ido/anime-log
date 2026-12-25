import type { MediaType, Status } from '@/types'

/** 状态标签的语气：连载中用主色，完结用主色，未知用灰 */
export type RunTone = 'live' | 'done' | 'plain'

export interface RunState {
  text: string
  tone: RunTone
}

/**
 * 进度分母：用数据源给的「已更新到第几集」。
 *
 * 《光阴之外》源里 totalEps=78、airedEps=50：分母就是 50。
 * 78 是源给的总集数，原样保留，不另造字段，也不拿它去拉长当前进度。
 * 等源把 aired 追到 78，分母自然变成 78；两样都没有才真的无从算起。
 */
export function progressDenom(s: {
  totalEps: number | null
  airedEps: number | null
}): number | null {
  const total = s.totalEps != null && s.totalEps > 0 ? s.totalEps : null
  const aired = s.airedEps != null && s.airedEps > 0 ? s.airedEps : null
  if (total != null && aired != null) return Math.min(total, aired)
  return total ?? aired
}

/** 同一系列里的剧场版也按一部计算。 */
export function seasonProgressType(type: MediaType, season: {
  kind?: 'main' | 'extra'; label?: string; sourceTypeLabel?: string | null
}): MediaType {
  if (type === 'movie') return type
  const explicitMovie = /^(?:电影|電影|(?:动画|動畫)?(?:剧场版|劇場版)|映画|movie)$/i.test(season.sourceTypeLabel?.trim() ?? '')
  return explicitMovie || (season.kind === 'extra' && /剧场版|劇場版/.test(season.label ?? '')) ? 'movie' : type
}

export interface ProgressBits {
  totalEps: number | null
  airedEps: number | null
  watchedEps: number
  status?: Status
}

/**
 * 能记到第几集：已播优先，其次总集数。
 *
 * 连载番 total 写着 24、实际只播到 10，记到 24 等于记了根本不存在的集。
 * 这个上限原来在三个地方各写了一遍（列表行的连加上限、详情页的拖动上限、
 * 写库时的钳制），任何一处改口径就会互相打架——统一到这里。
 */
export function epCeiling(s: {
  totalEps: number | null
  airedEps: number | null
}): number | null {
  const { totalEps: total, airedEps: aired } = s
  return aired != null ? (total != null ? Math.min(total, aired) : aired) : total
}

/** 点「看完」能补到哪儿；没有可信集数就只改状态。 */
export function finishTarget(season: Parameters<typeof seasonProgressType>[1] & Parameters<typeof epCeiling>[0], type: MediaType): number | null {
  return seasonProgressType(type, season) === 'movie' ? 1 : epCeiling(season)
}

/**
 * 已经全部播完了吗。
 *
 * 已播未知时退回总集数，兼容手动添加和老数据。
 */
export function fullyAired(s: {
  totalEps: number | null
  airedEps: number | null
}): boolean {
  const total = s.totalEps
  if (total == null) return false
  return epCeiling(s) === total
}

/**
 * 还差几集才追平更新。
 *
 * 只在「还在播」时有意义：已完结的季该说的是「还剩几集没看」，
 * 拿「落后」去套一部完结番会让人以为错过了更新。
 * 所以已完结（或已播未知）一律返回 0，由调用方决定要不要显示。
 * 上限同样走 epCeiling——连载番 total 写 24、实际才播到 10 时不能算落后 14 集。
 */
export function behindEps(s: {
  totalEps: number | null
  airedEps: number | null
  watchedEps: number
}): number {
  if (fullyAired(s)) return 0
  const ceil = epCeiling(s)
  if (ceil == null) return 0
  return Math.max(0, ceil - s.watchedEps)
}

export interface WorkProgress {
  /** 这个系列看过的总集数 */
  watched: number
  /** 各季分母相加。每季各自按「总集数 → 已播」取，连载番也有分母；一季都算不出才是 null */
  denom: number | null
  /** 只有每一季都知道总集数时才有值，用来判断「完结」和分母后要不要加 + */
  totalKnown: number | null
  percent: number | null
  done: boolean
}
/**
 * 一个作品（可能多季）的整体进度。
 *
 * 封面墙原先自己写了一套：`every(totalEps != null) ? 总和 : null`，
 * 于是只要有一季没有总集数（长期连载、只给了「更新至第 N 话」），
 * 整块格子的进度条直接消失——而列表行用 progressDenom 是正常的。
 * 进度条应该在「算不出来」时留一条空轨道，不该整个不渲染。
 * 所以这里统一成：分母按季累加、能算多少算多少，全都没数才算 null。
 */
export function workProgress(seasons: ProgressBits[]): WorkProgress {
  // 番外剧场版由调用方先按一部折算，普通季保持来源集数。
  const watched = seasons.reduce((n, s) => n + (s.watchedEps || 0), 0)

  const denoms = seasons.map(progressDenom).filter((d): d is number => d != null)
  const denom = denoms.length ? denoms.reduce((a, b) => a + b, 0) : null

  const totals = seasons.map((s) => s.totalEps)
  const totalKnown =
    totals.length > 0 && totals.every((t) => t != null && t > 0)
      ? totals.reduce<number>((a, b) => a + (b ?? 0), 0)
      : null

  const done = seasons.length > 0 && seasons.every((s) => progressDone(s, 'tv', s.watchedEps))
  const percent = denom != null ? Math.min(100, (watched / denom) * 100) : done ? 100 : null

  return { watched, denom, totalKnown, percent, done }
}

/**
 * 单季进度百分比。
 *
 * 剧场版的进度是「看没看」，不按集数算——这一条在列表行、详情页、
 * 排序三处各写了一遍，且写着写着就会漏掉一处（漏了的那处会把
 * 一部没填集数的剧场版算成「进度未知」排到最后）。统一到这里。
 *
 * `watched` 允许传拖动或长按时预览的集数。
 */
export function percentOf(
  s: Omit<ProgressBits, 'watchedEps'>,
  type: MediaType,
  watched: number
): number | null {
  if (type === 'movie') return movieProgress(s, watched) * 100
  const denom = progressDenom(s)
  return denom != null ? Math.min(100, (watched / denom) * 100) : s.status === 'done' ? 100 : null
}

/** 兼容早期没有集数、但已经标「看完」的电影记录。 */
export function movieProgress(s: { status?: Status }, watched: number): number {
  return s.status === 'done' || watched >= 1 ? 1 : 0
}

export function progressDone(s: Omit<ProgressBits, 'watchedEps'>, type: MediaType, watched: number): boolean {
  if (type === 'movie') return movieProgress(s, watched) === 1
  const denom = progressDenom(s)
  return s.status === 'done' ? denom == null || watched >= denom : s.totalEps != null && watched >= s.totalEps
}

export function progressBitsForSeason(season: ProgressBits & Parameters<typeof seasonProgressType>[1], type: MediaType): ProgressBits {
  if (seasonProgressType(type, season) !== 'movie') return season
  return { totalEps: 1, airedEps: 1, watchedEps: movieProgress(season, season.watchedEps), status: season.status }
}

/** 一个作品（可能多季）的整体百分比，剧场版同样按「看没看」算 */
export function workPercent(w: WorkProgress, type: MediaType): number | null {
  if (type === 'movie') return w.watched >= 1 || w.done ? 100 : 0
  return w.percent
}

/**
 * 一句话回答「这部到哪儿了」——追番时最常问的就是这个。
 * 列表行、封面墙、详情页共用同一套文案，避免三处说法不一致。
 *
 * 「连载中 · 5/50」说的是**你的观看进度 / 源给的已更新集数**。
 * 源给的总集数（比如《光阴之外》的 78）原样保留，不混进这个标签：
 * 它还没播出来，混进分母只会让人觉得「怎么永远看不完」。
 * 详情页把总集数单独标出来，已完结时才说「共 78 集」。
 */
export function runStateOf(s: {
  type: MediaType
  totalEps: number | null
  airedEps: number | null
  watchedEps: number
}): RunState {
  if (s.type === 'movie') {
    return s.watchedEps >= 1
      ? { text: '已看', tone: 'done' }
      : { text: '未看', tone: 'plain' }
  }

  const total = s.totalEps
  const aired = s.airedEps
  if (total == null) {
    // 连播到哪都不知道（手动添加、没填资料）只能老实说未知；
    // 知道已播进度的（凡人修仙传这种长篇）分母就是已播数
    if (aired == null || aired <= 0) return { text: '集数未知', tone: 'plain' }
    return { text: `连载中 · ${s.watchedEps}/${aired}`, tone: 'live' }
  }

  if (aired == null) return { text: `共 ${total} 集`, tone: 'plain' }
  if (aired >= total) return { text: `已完结 · 共 ${total} 集`, tone: 'done' }
  // 已播的每一集都看过了：这时候的重点不是「看到第几集」，而是「没得看了，等更新」
  if (s.watchedEps >= aired) return { text: '已追平 · 等更新', tone: 'done' }
  return { text: `连载中 · ${s.watchedEps}/${aired}`, tone: 'live' }
}
