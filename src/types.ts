export type MediaType = 'tv' | 'movie' | 'ova' | 'short' | 'comic' | 'other'

/**
 * 产地。
 *
 * 只按来源明确给出的地区或产地标签判定。缺证据或有冲突就留「未标注」。
 * `other` 是「数据源明确说了是第三国」，和 `null`（不知道）是两件事。
 */
export type Region = 'cn' | 'jp' | 'other'

export const REGION_LABEL: Record<Region, string> = {
  cn: '国产',
  jp: '日本',
  other: '其他',
}

export type Status = 'watching' | 'wish' | 'done' | 'dropped'

export const STATUS_LABEL: Record<Status, string> = {
  watching: '在追',
  wish: '想看',
  done: '看完',
  dropped: '弃番',
}

export const STATUS_ORDER: Status[] = ['watching', 'wish', 'done', 'dropped']

export const TYPE_LABEL: Record<MediaType, string> = {
  tv: 'TV',
  movie: '电影 / 剧场版',
  ova: 'OVA',
  short: '泡面番',
  comic: '漫剧 / 动态漫画',
  other: '其他',
}

export interface Work {
  /** 发现页纯手动收录：不按标题静默认领来源、猜测产地或补图。 */
  skipAutoLookup?: boolean
  id: string
  title: string
  titleOriginal: string | null
  aliases: string[]
  type: MediaType
  coverUrl: string | null
  coverSeed: string
  biliSeasonId: number | null
  bgmId: number | null
  pinned: boolean
  deletedAt: number | null
  /** 手动从回收站恢复的时刻，区别于普通编辑。 */
  restoredAt?: number
  yearSeason: string | null
  /**
   * 产地。老数据没有这个字段（一律 undefined），靠「补全地区」按数据源重查一遍；
   * 查不到就留空，不猜。
   */
  origin?: Region | null
  /** 用户已明确选择产地，包括「未标注」。 */
  originManual?: boolean
  /** 最后一次产地修改；跨设备时独立于作品资料排序。 */
  originAt?: number
  createdAt: number
  updatedAt: number
}

/**
 * 删除留下的记号。
 *
 * 作品本身已经从库里清掉了，但另一台设备可能还留着一份旧副本；
 * 没有这块记号，那台设备下次推全量快照就会把它原样送回来，
 * 表现是「删掉的番过几天自己回来了」。同步合并靠它认账。
 */
export interface Grave {
  /** 被删掉的作品或季的 id */
  id: string
  /** 删除时刻。本地副本的 updatedAt 比它旧，就说明这份副本没见过这次删除 */
  at: number
  /** 删的是作品、单独一季，还是一条进度日志。老数据没有这个字段，按作品算 */
  kind?: 'work' | 'season' | 'log'
}

export interface ResumePoint {
  episode: number
  seconds: number
}

/** 另一来源对应本季的全部内容，或本季中已核对的连续区间（从 1 开始）。 */
export interface SourceLink {
  key: string
  title: string
  start?: number
  end?: number
}

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7

export interface Season {
  sourceTitle?: string
  sourceSeriesTitle?: string
  sourceAliases?: string[]
  sourceYear?: string | null
  sourceLinks?: SourceLink[]
  /** 逐键最后一次确认或解除；键有时间但不在 sourceLinks 即为解除。旧关联没有时间。 */
  sourceLinkAt?: Record<string, number>
  mediaType?: MediaType
  id: string
  workId: string
  label: string
  /** 原先单独收录时的作品名；归组后保留显示，不拿来替代季度身份。 */
  entryTitle?: string
  order: number
  totalEps: number | null
  /** false 表示由数据源维护；旧记录无此字段，已有的总集数保留。 */
  totalEpsManual?: boolean
  sourceTotalEps?: number | null
  airedEps: number | null
  watchedEps: number
  status: Status
  /** 进入「看完」之前的状态。进度退回去时用它复原，避免无脑变「在追」 */
  prevStatus: Status | null
  startedAt: number | null
  finishedAt: number | null
  lastWatchedAt: number | null
  updatedAt: number
  restoredAt?: number
  /**
   * 进度这一条时间轴的最后一次变动时间。
   *
   * 同步时整条记录只比 updatedAt 会出事：手机记了 10 集，电脑只是改了个季名，
   * 电脑的时间更晚 → 整条记录以电脑为准 → 进度被退回改名前的那一版。
   * 进度字段（watchedEps / status / prevStatus / 三个时间）单独用这条轴比较，
   * 元数据（季名 / 顺序 / 集数）仍用 updatedAt。老数据没有它时按 0 处理。
   */
  progressAt?: number | null
  /** 每季一个续看点；null 表示主动清除，续看修改不改变已看集数或观看日期。 */
  resume?: ResumePoint | null
  resumeAt?: number
  /** 手动更新日（周一为 1）；null 表示恢复自动。 */
  airingWeekday?: Weekday | null
  airingWeekdayAt?: number
  /** 这一季对应的 B 站条目 id，用来判断「这个季度有没有收录过」 */
  biliSeasonId?: number | null
  /**
   * 这一季在自己数据源里的条目 id（B 站 season / Bangumi subject / 爱奇艺 qipuId）。
   * 判断「是不是同一条」一律用它；biliSeasonId 只留给 B 站详情查询用，外站为 null。
   * 老数据没有这个字段，读取时回退到 biliSeasonId。
   */
  sourceId?: number | null
  /** 这一季自己的封面；没有就退回作品的封面 */
  coverUrl?: string | null
  /** 这一季来自哪个数据源 */
  source?: 'bili' | 'bgm' | 'iqiyi'
  /** 原来源给出的分类文字。 */
  sourceTypeLabel?: string | null
  /** 外站条目在原平台的详情链接。 */
  pageUrl?: string | null
  /** 原条目提供的分集标题。 */
  episodes?: EpisodeMeta[] | null
  /**
   * 数据源给的编号本来就不从 1 开始（B 站《鬼灭之刃 刀匠村篇》就是从第 2 集起，
   * 它缺第 1 集）。这不是错数据，体检不该报、更不该替它重编——
   * 记一下，以后不再当问题。
   */
  epNoNative?: boolean
  /**
   * 正片的一季，还是番外 / OVA / 剧场版。
   *
   * 番外**留在同一个作品组里**（它是这个系列的一部分，拆成独立作品会把列表拆散），
   * 但它不占季号：显示自己的名字，不叫「第 4 季」。
   * 老数据没有这个字段，一律当正片。
   */
  kind?: 'main' | 'extra'
  /** 上次从数据源同步资料的时间，用来判断要不要在打开详情时刷一次 */
  syncedAt?: number | null
}

export type LogSource = 'tap' | 'hold' | 'input' | 'undo' | 'import' | 'reset' | 'fix' | 'backfill'

/** 观看日期可以只记到月或年；ts 一律取该 Period 的本地起点 */
export type DatePrecision = 'day' | 'month' | 'year'

export interface ProgressLog {
  id: string
  seasonId: string
  fromEp: number
  toEp: number
  /** 操作发生的时间，审计用；旧日志没有 watchedAt 时它也充当观看日期 */
  at: number
  source: LogSource
  /** 观看日期；缺省时按 at 处理 */
  watchedAt?: number | null
  datePrecision?: DatePrecision
  /** 日志也会被改日期，同步时按它决定谁 newer */
  updatedAt?: number
}

/**
 * 回收站里的一条「单季删除」快照。
 *
 * 季本身是硬删（从 seasons 表移走，列表、统计、同步都立刻看不到它），
 * 但删之前把整条季和它的进度日志原样存这里，7 天内可原样恢复。
 * 不用「给 Season 加 deletedAt」做软删：季的查询点有十几处，
 * 漏掉任何一处都会让删掉的季在列表、统计或同步里冒出来。
 */
export interface SeasonTrash {
  /** 就是原来那季的 id——恢复时原样写回，进度日志的归属才不会断 */
  id: string
  workId: string
  /** 回收站里显示用：「作品名 · 季名」。作品之后改名或删掉都不影响它 */
  title: string
  season: Season
  logs: ProgressLog[]
  deletedAt: number
}

/**
 * 主屏一行 = 一个季度。系列只是把这些行「收」在同一部作品下。
 *
 * 行上不再带 percent：它曾经是一个算好放这儿的百分比，后来排序改成按
 * 作品级百分比、列表行改成按当前手势预览的值算，这个字段就没人读了。
 * 留着比删掉更危险——下一个人会以为它是权威值，又把口径分出去一份。
 * 要百分比请直接调 runstate 的 percentOf / workPercent。
 */
export interface SeasonRow {
  work: Work
  season: Season
  /** 这部作品有多个季时为 true，用来决定要不要显示季名 */
  multi: boolean
}

/** 分集信息，来自 B 站。只有集号，没有进度语义 */
export interface EpisodeMeta {
  no: number
  title: string
  /** 仅记录来源明确给出的正片发布日期或时间。 */
  airDate?: string
  publishedAt?: number
}

/** B 站搜索返回的单条结果（后端已归一化） */
export interface BiliItem {
  /** 来源明确给出的上级系列名。 */
  seriesTitle?: string
  seasonId: number
  searchAliases?: string[]
  /** 来源提供的原名，用于核对分段，不来自自动改写。 */
  originalTitle?: string
  /** 源站登记的别名，只用于检索和人工确认。 */
  catalogAliases?: string[]
  /** 按本次关键词核对的续季候选，只供排序和人工确认。 */
  relatedSeasonQuery?: string
  /** 只通过错字回退找到，不能自动收录。 */
  fromTypoProbe?: true
  /** 三字候选通过同音核验时的查询，证据只对这一条查询有效。 */
  shortTypoQuery?: string
  /** 源站确认尚未上线的专辑，仅供人工选择。 */
  upcoming?: true
  /** 数据来自哪：B 站、Bangumi，还是爱奇艺聚合（能搜到优酷/腾讯的外站条目） */
  source?: 'bili' | 'bgm' | 'iqiyi'
  /** Bangumi 结果来自国内直连镜像或本地检索。 */
  directSearch?: boolean
  /** 外站条目来自哪个平台：优酷 / 腾讯 / 爱奇艺。B 站条目没有这个字段 */
  site?: string
  title: string
  cover: string | null
  indexShow: string
  totalEps: number | null
  airedEps: number | null
  type: MediaType
  sourceTypeLabel?: string | null
  styles: string
  yearSeason: string | null
  episodes?: EpisodeMeta[]
  /** 数据源给的原始标签（目前 Bangumi 返回），用来判断是不是独立作品 */
  tags?: string[]
  /**
   * 数据源明确标记为独立作品（番外 / OVA / 剧场版）。
   * 由后端按真实 tags 判定，前端不靠标题猜——避免把「柱训练篇」误当番外。
   */
  standalone?: boolean
  /**
   * 这次没问到数据源的 tags（超时 / 5xx）。
   *
   * 和「问了、但数据源说它不是番外」不是一回事：这时 `standalone` 只能靠标题兜底，
   * 结论不可靠。补季清单会据此标「番外未核对」，而不是安静地当正片收进来。
   */
  tagsUnknown?: boolean
  /**
   * 外站条目的详情页地址（目前只有优酷给）。
   *
   * 聚合搜索的集数严重滞后（《沧元图》写 60、优酷实际 129），
   * 收录时拿这个地址去 `/api/youku/show` 取一次真实集数。
   */
  pageUrl?: string | null
  youkuVerified?: boolean
  /** 聚合条目已经向优酷/腾讯/爱奇艺详情核对过，别重复请求 */
  externalVerified?: boolean
  /** 详情接口成功返回的时间。 */
  detailsCheckedAt?: number
  /**
   * 产地，按数据源明示的地区或地区标签判定。
   * 详情接口可能返回 null（Bangumi 旧接口没有 tags），合并时别把已有的值冲掉。
   */
  region?: Region | null
}
