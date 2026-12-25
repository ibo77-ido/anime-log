import { readAssistantSwitches, subscribeAssistantBudget } from '@/lib/assistantBudget'
import { AssistantSubscriptionsMonitor } from '@/components/AssistantSubscriptionsMonitor'
import { AskContext, assistantLayout, inPublicScope, type AssistantEntry, type PageScope } from '@/lib/assistantContext'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  createWork,
  db,
  purgeExpiredTrash,
  repairIqiyiAired,
  repairSeasonLabels,
  deleteSeason,
  softDeleteWork,
  updateWorkInfo,
  setWorkPinned,
  type WorkInfoPatch,
} from '@/db'
import { applyProgress, completeProgress, setResumePoint, setSeasonStatus, setTotalEps, undoLog, type ApplyResult, type ProgressCompletion } from '@/lib/progress'
import { guessMeta } from '@/lib/guess'
import { coverSrc, hueOf, initialOf } from '@/lib/cover'
import { progressBitsForSeason, workPercent, workProgress } from '@/lib/runstate'
import { planBangumiRetry, recoverBangumiRetry, searchFallback, rankByRelevance } from '@/lib/query'
import { parseSearchEdition, scopeRelation, searchEditionGrade, searchItemScope, searchScope } from '@/lib/searchScope'
import {
  SORT_LABEL,
  SORT_ORDER,
  TYPE_ORDER,
  filterByRegion,
  filterByType,
  putLibraryFirst,
  sortRows,
  type RegionFilter,
  type SortKey,
  type TypeFilter,
} from '@/lib/sort'
import { useBiliSearch } from '@/lib/useBiliSearch'
import { mergeWorks, relinkWork } from '@/lib/relink'
import { enrichExternalItem, enrichItem, previewSearchItem } from '@/lib/enrich'
import { adoptSourceTotal, canRefreshLinkedSeason, needsSeasonDetails, refreshLinkedSeason, shouldPollSeasonDetails } from '@/lib/seasonDetails'
import { isStandaloneItem } from '@/lib/standalone'
import { externalPage, sourceIdOf, sourceItemKey, sourceName, sourceOf, tencentCidOf, youkuDetailPath } from '@/lib/source'
import { backfillRegion } from '@/lib/backfillRegion'
import { backfillSourceId } from '@/lib/backfillSourceId'
import { crossSourceDetails, matchSearchItems, prioritizeSeasonCoverage, seasonCoverage } from '@/lib/crossSource'
import { normalizeTitle, solidChars } from '@/lib/text'
import { canSwitchVerifiedSource, readLibrary, libraryIndex, searchableNames, isOwned, matchLabel, changeSourceLink } from '@/lib/libraryIdentity'
import { literalTitle } from '../shared/search-title.mjs'
import { groupLibrarySeries } from '@/lib/librarySeries'
import {
  addManualExtra,
  collectSeriesItems,
  collectSearchItem,
  dedupeRemote,
  displayLabel,
  findMissingSeasons,
  groupBySeries,
  previewRelink,
  seriesKey,
  seriesCollectionItems,
} from '@/lib/series'
import type { SeriesGroup } from '@/lib/series'
import { clearLiveError, useLive, useLiveError } from '@/lib/useLive'
import { readList, readPref, writeList, writePref } from '@/lib/prefs'
import { addSelectionRange } from '@/lib/selection'
import { bindingKeys, findShortcut, formatShortcut, readShortcuts, SHORTCUT_PREF, shortcutKey } from '@/lib/shortcuts'
import type { ShortcutId, ShortcutMap } from '@/lib/shortcuts'
import { useSwipePick } from '@/lib/useSwipePick'
import { clearHistory, readHistory, rememberQuery } from '@/lib/history'
import { THEME_ICON, THEME_LABEL, useTheme } from '@/lib/useTheme'
import type { BiliItem, MediaType, Region, Season, SeasonRow, Status, Work } from '@/types'
import { REGION_LABEL, STATUS_LABEL, TYPE_LABEL } from '@/types'
import Row from '@/components/Row'
import CandidateCover from '@/components/CandidateCover'
import EntryTabs from '@/components/EntryTabs'
import AssistantPanel from '@/components/AssistantPanel'
import type { AuditFlow, BatchValue, DataFlow, QueueOp, ShortcutControl } from '../shared/assistant-app-actions.mjs'
import { DEFAULT_ORDER, getSourceOrder, setSourceOrder } from '@/lib/sourcePrefs'
import type { AssistantDestination } from '@/lib/assistantRegistry'
import { pendingAssistantReceipts, type AssistantReceipt } from '@/lib/assistantReceipt'
import BangumiPage from '@/pages/BangumiPage'
import WeeklyCalendar from '@/pages/WeeklyCalendar'
import TabBar, { TAB_ORDER, type TabKey } from '@/components/TabBar'
import Toast, { type ToastState } from '@/components/Toast'
import DetailSheet from '@/components/DetailSheet'
import SettingsSheet, { type SettingsTab } from '@/components/SettingsSheet'
import MoveWizard, { type MoveStart } from '@/components/MoveWizard'
import ImportJobPill from '@/components/ImportJobPill'
import DoctorSheet from '@/components/DoctorSheet'
import { readPeerCode } from '@/lib/peer'
import BatchSheet, { type BatchMode } from '@/components/BatchSheet'
import TrashSheet from '@/components/TrashSheet'
import HistorySheet from '@/components/HistorySheet'
import EditSheet from '@/components/EditSheet'
import SeasonSheet from '@/components/SeasonSheet'
import SeasonOverview from '@/components/SeasonOverview'
import CollectionPreview from '@/components/CollectionPreview'
import Presence from '@/components/Presence'
import ReviewSheet from '@/components/ReviewSheet'
import { planAppend, planMergeSeries, planOf, planRegionReview, planRelinkWork, runPlan, type ReviewPlan } from '@/lib/reviewPlan'
import { batchSetProgress, batchSetRegion, batchSetStatus, batchSetTotalEps, batchSetType } from '@/lib/batch'
import { startAutoSync, stopAutoSync } from '@/lib/sync'
import { startBackgroundImport, getImportJob, type ImportJobSummary } from '@/lib/importJob'
import { useImportJob } from '@/lib/useImportJob'
import { readImportFile } from '@/lib/importFile'
import type { ParsedRow } from '@/lib/importer'

/** 启动检查只在一次会话里跑一次；放模块作用域是因为 StrictMode 会把 effect 跑两遍 */
let startupChecked = false

/**
 * 「已更新 N 集」不是静态资料，连载中它自己会往前走。
 * 详情页开着时 3 分钟问一次；后台所有在追的季 15 分钟轮一批（每次 12 部）。
 * 两个轮询共用一把锁，避免同一个源同一时刻被问两遍。
 */
const ACTIVE_AIRED_POLL_MS = 3 * 60_000
const ALL_AIRED_POLL_MS = 15 * 60_000
const AIRED_POLL_BATCH = 12

/**
 * 补封面的开关。
 * B 站搜索时好时坏（风控直接回 csrf 失败），搜不到就只能手动添加，
 * 而手动添加没有封面；早期版本也有丢了封面地址的记录。
 * 每次打开静默补一小批，不阻塞任何操作。
 */
let coverPatched = false

/**
 * 一条检索结果的唯一键。
 * 不同源的季 id 是各平台自己的号，B 站和 Bangumi 完全可能撞号，
 * 拼进 key 里必须带来源前缀，否则勾选框会连动到另一条。
 */
function itemKey(it: BiliItem): string {
  return sourceItemKey(it)
}

const WIDE_LAYOUT = '(min-width: 940px)'

export default function App() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE_LAYOUT).matches)
  const [fullscreen, setFullscreen] = useState(false)
  const libraryScrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const media = window.matchMedia(WIDE_LAYOUT)
    const layoutChanged = () => setWide(media.matches)
    const fullscreenChanged = () => setFullscreen(document.fullscreenElement === document.documentElement)
    layoutChanged()
    fullscreenChanged()
    media.addEventListener('change', layoutChanged)
    document.addEventListener('fullscreenchange', fullscreenChanged)
    return () => {
      media.removeEventListener('change', layoutChanged)
      document.removeEventListener('fullscreenchange', fullscreenChanged)
    }
  }, [])
  const [tab, setTab] = useState<TabKey>('watching')
  /** 最上方的站内入口 */
  const [entryView, setEntryView] = useState<'home' | 'weekly' | 'bangumi'>('home')
  const weekly = entryView === 'weekly'
  const [switches,setSwitches]=useState(readAssistantSwitches)
  useEffect(()=>subscribeAssistantBudget(()=>setSwitches(readAssistantSwitches())),[])
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [assistantEntry, setAssistantEntry] = useState<AssistantEntry>()
  const [pickReturn, setPickReturn] = useState<{selected:Set<string>; mode:boolean; view:typeof view} | null>(null)
  const [assistantWidth, setAssistantWidth] = useState(() => document.documentElement.clientWidth)
  const returnFromSettings = useRef(false)
  useLayoutEffect(() => {
    const size = new ResizeObserver(() => setAssistantWidth(document.documentElement.clientWidth))
    size.observe(document.documentElement)
    return () => size.disconnect()
  }, [])
  const [assistantCalendarDate, setAssistantCalendarDate] = useState<{ date?: string; request: number }>()
  const [assistantWeeklyTarget, setAssistantWeeklyTarget] = useState<{ page: 'month_plan' | 'draw' | 'draw_one' | 'popular' | 'picker'; seasonId?: string; operation?: QueueOp; seed: number }>()
  const [assistantDetailTarget, setAssistantDetailTarget] = useState<{ editor: 'source' | 'refresh' | 'delete' | 'related'; seasonId: string; seed: number }>()
  const [assistantHistoryTarget, setAssistantHistoryTarget] = useState<{ seasonId?: string; review?: boolean }>()
  const [assistantShortcut, setAssistantShortcut] = useState<ShortcutControl>()
  const [assistantDataOperation, setAssistantDataOperation] = useState<DataFlow>()
  const [assistantManualTitle, setAssistantManualTitle] = useState<string>()
  const [assistantManualBusy, setAssistantManualBusy] = useState(false)
  const assistantManualDialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = assistantManualDialog.current
    if (!assistantManualTitle || !dialog) return
    const previous = document.activeElement as HTMLElement | null
    dialog.showModal()
    return () => { dialog.close(); previous?.focus({ preventScroll: true }) }
  }, [assistantManualTitle])
  const [assistantAudit, setAssistantAudit] = useState<AuditFlow>()
  const [assistantTrash, setAssistantTrash] = useState<Extract<AssistantDestination, { kind: 'trash' }>>()
  const [assistantSeasonTarget, setAssistantSeasonTarget] = useState<{ seasonId: string; split: boolean }>()
  const [assistantDataTarget, setAssistantDataTarget] = useState<'backup' | 'sync' | 'refresh' | 'import'>()
  const themeButton = useRef<HTMLButtonElement>(null)
  /** 切 tab 时列表从哪边滑进来：往右切就往右，往左切就往左 */
  const [slideDir, setSlideDir] = useState(1)

  /**
   * 行位置动画（FLIP）。
   * +1 之后「在追」按最近观看重排，那行会跳到最前——不处理就是瞬移。
   * 这里记住上一次每行的文档坐标，变化了就用 Web Animations 从旧位置滑到新位置。
   */
  const listRef = useRef<HTMLDivElement | null>(null)
  const flipPrev = useRef(new Map<string, number>())
  const flipTab = useRef<TabKey | null>(null)
  const [q, setQ] = useState('')
  const [toast, setToast] = useState<(ToastState & { completion?: ProgressCompletion }) | null>(null)
  /** 全库里「没有季度的作品」那一栏的二次确认 */
  const [confirmEmptyId, setConfirmEmptyId] = useState<string | null>(null)
  /**
   * 待确认的「清单」：合并季度、补季这类系统按规则猜的操作都先进这里，
   * 用户逐条勾选后才由 `runPlan` 真正动库。
   */
  const [review, setReview] = useState<ReviewPlan | null>(null)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [openWorkId, setOpenWorkId] = useState<string | null>(null)
  const [openSeasonId, setOpenSeasonId] = useState<string | null>(null)

  /**
   * 打开详情。把「开哪部作品、落在哪一季」这两件事收在一处，
   * 免得每个入口都各写一遍 setState 漏掉一个。
   */
  const openWork = useCallback((workId: string, seasonId?: string) => {
    setOpenWorkId(workId)
    setOpenSeasonId(seasonId ?? null)
  }, [])
  const [menuWorkId, setMenuWorkId] = useState<string | null>(null)
  /** 组头菜单的「删除这个系列」要点两次：第一次只是亮起确认，避免一步删掉整个系列 */
  const [confirmGroupDelete, setConfirmGroupDelete] = useState<string | null>(null)
  /** 季度总览：点组头标题打开，看这部作品全部季的全部分集 */
  const [ovWorkId, setOvWorkId] = useState<string | null>(null)
  /*
   * 组头「⋯」菜单原来只能再点一次 ⋯、或选中其中一项才关。
   * 点列表别处、点搜索框都不收，它就那么挂在屏幕上；进了详情再出来还在。
   * 点外面等于放弃，按这个直觉收掉。
   */
  useEffect(() => {
    if (!menuWorkId) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null
      if (t?.closest('.sgroup-menu') || t?.closest('.sgroup-btn')) return
      setMenuWorkId(null)
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [menuWorkId])
  const [selectMode, setSelectMode] = useState(false)
  const [pickedRows, setPickedRows] = useState<Set<string>>(new Set())
  const pickAnchor = useRef<string | null>(null)
  const pickbarRef = useRef<HTMLDivElement>(null)
  const [libPrimaryChoice, setLibPrimaryChoice] = useState<string | null>(null)
  /**
   * 排序默认「名称」：全库按首字母（中文按拼音）排，浏览查找最顺手。
   * 「最近」会让刚记过一集的番跳到最前，适合在追但不适合当默认。
   */
  const [sortByTab, setSortByTab] = useState(() => Object.fromEntries(TAB_ORDER.map((t) => [
    t, readPref<SortKey>(`anime-log-sort:${t}`, t === 'library' ? readPref('anime-log-sort', 'title', SORT_ORDER) : 'title', SORT_ORDER),
  ])) as Record<TabKey, SortKey>)
  const [typeByTab, setTypeByTab] = useState(() => Object.fromEntries(TAB_ORDER.map((t) => [
    t, readPref<TypeFilter>(`anime-log-type:${t}`, t === 'library' ? readPref('anime-log-type', 'all', ['all', ...TYPE_ORDER]) : 'all', ['all', ...TYPE_ORDER]),
  ])) as Record<TabKey, TypeFilter>)
  const sortKey = sortByTab[tab]
  const typeFilter = typeByTab[tab]
  const setSortKey = (key: SortKey) => {
    setSortByTab((prev) => ({ ...prev, [tab]: key }))
    writePref(`anime-log-sort:${tab}`, key)
  }
  const setTypeFilter = (filter: TypeFilter) => {
    setTypeByTab((prev) => ({ ...prev, [tab]: filter }))
    writePref(`anime-log-type:${tab}`, filter)
  }
  /*
   * 产地筛选。
   *
   * 默认 'all'——库里大部分是老数据，origin 还是空的；默认就筛「国产」
   * 会让用户以为作品丢了。分成国产/日本/其他/未标注，各看各的。
   */
  const [regionFilter, setRegionFilter] = useState<RegionFilter>(() =>
    readPref('anime-log-region', 'all', ['all', 'cn', 'jp', 'other', 'none'])
  )
  const [view, setView] = useState<'list' | 'wall'>(() =>
    readPref('anime-log-view', 'list', ['list', 'wall'])
  )
  /**
   * 收起的系列（按 work id 记）。
   * 收起来只留第一季那一行当代表，组头还在，随时点开。
   * 存本地：下次打开还是你上次收的样子。
   */
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(
    () => new Set(readList('anime-log-collapsed'))
  )
  const toggleCollapsed = useCallback((workId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(workId)) next.delete(workId)
      else next.add(workId)
      writeList('anime-log-collapsed', [...next])
      return next
    })
  }, [])
  /**
   * 「设置」是三页容器（快捷键 / 数据 / 导入）。
   *
   * 以前「导入」「数据」「快捷键」各自一个 boolean，三个全屏面板能叠在一起；
   * 现在只有 settingsOpen + settingsTab，一处开关决定停在哪页，不会重复渲染。
   */
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => {
    if (!settingsOpen && returnFromSettings.current) { returnFromSettings.current = false; setAssistantOpen(true) }
  }, [settingsOpen])
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('shortcuts')
  const [moveStart, setMoveStart] = useState<MoveStart | null>(null)
  const [importSession, setImportSession] = useState(0)
  const importWriting = useRef(false)
  const importJob = useImportJob()
  /**
   * 打开导入页。
   *
   * 后台正在跑的时候不开：面板会去读同一份草稿、把「未检索完」当成
   * 「上次被打断了」请用户继续检索，等于两个检索抢一份草稿。
   * 这时候只报一句进度，等它跑完自然会提示。
   */
  const openImport = useCallback(() => {
    const job = getImportJob()
    if (job) {
      const at = job.total > 0 ? ` · ${job.done}/${job.total}` : ''
      setToast({ message: `后台导入还在跑${at}，跑完会提示你`, logId: null })
      return
    }
    setImportSession((session) => session + 1)
    setSettingsTab('import')
    setSettingsOpen(true)
  }, [])
  const openSettings = useCallback((tab: SettingsTab) => {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }, [])
  /*
   * 扫二维码进来的：二维码里是「当前地址 + #peer=配对码」。
   * 直接落到 设置 → 数据，配对码由 PeerSync 自己从 hash 读并自动加入。
   *
   * 要听 hashchange：新开页面时会走一次初始检查，但在已经打开的标签里
   * 粘贴同一个链接只有 hash 变化、不会重载，光靠 mount 时看一眼是不够的。
   */
  useEffect(() => {
    const openIfInvite = () => {
      if (!readPeerCode(window.location.hash)) return
      setSettingsTab('data')
      setSettingsOpen(true)
    }
    openIfInvite()
    window.addEventListener('hashchange', openIfInvite)
    return () => window.removeEventListener('hashchange', openIfInvite)
  }, [])
  /**
   * 关闭设置。
   *
   * 导入正在写库的时候不关 —— 以前这个判断在 Esc 分支里（那边还能拦），
   * 现在弹层是原生 dialog，Esc 直接走 onCancel，所以得在关压口这里再拦一次。
   */
  const closeSettings = useCallback(() => {
    if (settingsTab === 'import' && importWriting.current) return
    setSettingsOpen(false)
  }, [settingsTab])
  const [dragOver, setDragOver] = useState(false)
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => {
    try { return readShortcuts(localStorage.getItem(SHORTCUT_PREF)) }
    catch { return {} }
  })
  const changeShortcuts = (map: ShortcutMap) => {
    writePref(SHORTCUT_PREF, JSON.stringify(map))
    setShortcuts(map)
  }
  const shortcutLabel = (id: ShortcutId) => formatShortcut(bindingKeys(shortcuts, id)[0])
  const [history, setHistory] = useState<string[]>(() => readHistory())
  const [searchFocus, setSearchFocus] = useState(false)
  /**
   * 搜索浮层默认盖在列表上（absolute + z-index），而列表里恰好是「库内搜到的作品」。
   * 于是输入关键词后，眼前全是「要不要收录」的外部候选，自己库里有没有反而看不见。
   * 这个开关让浮层可以主动收起，把下面的库内结果露出来。
   */
  const [suggestHidden, setSuggestHidden] = useState(false)
  /**
   * 刚记完一集时先别重排。
   * 列表按「最近活动」排，记完立刻重排会让那一行在手指底下跳走，连点就点空了。
   * 冻结 2.5 秒，够连点几下；之后自然回到正常顺序。
   */
  const [frozenIds, setFrozenIds] = useState<string[] | null>(null)
  const freezeTimer = useRef<number | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [doctorOpen, setDoctorOpen] = useState(false)
  const [doctorTarget, setDoctorTarget] = useState<{ workId: string; seasonId?: string } | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [editWorkId, setEditWorkId] = useState<string | null>(null)
  const [seasonWorkId, setSeasonWorkId] = useState<string | null>(null)
  const [queuedAssistantBatch, setQueuedAssistantBatch] = useState<Extract<AssistantDestination, { kind: 'batch' }>>()
  const [assistantBatchValue, setAssistantBatchValue] = useState<BatchValue>()
  const [batchMode, setBatchMode] = useState<BatchMode | null>(null)
  const changeTab = useCallback((t: TabKey) => {
    setSlideDir(TAB_ORDER.indexOf(t) >= TAB_ORDER.indexOf(tab) ? 1 : -1)
    setTab(t)
    setFrozenIds(null)
    setBatchMode(null)
  }, [tab])

  // 配过口令就自动同步：开机拉一次，之后本地有改动自动推
  useEffect(() => {
    if (import.meta.env.MODE === 'trial') return
    startAutoSync()
    return () => stopAutoSync()
  }, [])

  useEffect(() => {
    writePref('anime-log-region', regionFilter)
  }, [regionFilter])

  useEffect(() => {
    writePref('anime-log-view', view)
  }, [view])

  // 修一次历史数据里残留书名号的季名；顺手清掉回收站里过期的
  useEffect(() => {
    repairSeasonLabels().catch(() => {})
    repairIqiyiAired().catch(() => {})
    purgeExpiredTrash().catch(() => {})
  }, [])

  /**
   * 待转「看完」的定时器，**按季记**。
   *
   * 每条日志有自己的末集定时器。结算事务会复核进度版本，因此过期定时器可以安全退出。
   */
  const doneTimers = useRef(new Map<string, number>())
  useEffect(
    () => () => {
      for (const id of doneTimers.current.values()) window.clearTimeout(id)
      doneTimers.current.clear()
    },
    []
  )
  const { mode, cycle, setMode } = useTheme()

  const works = useLive(() => db.works.filter((w) => !w.deletedAt).toArray())
  const seasons = useLive(() => db.seasons.toArray())
  /** 读库失败时不能装作「没有数据」，见 useLive.ts */
  const dbError = useLiveError()

  const { items: remote, loading: remoteLoading, error: remoteError, usedQuery: remoteUsed, cooldown: biliCooldown, retry: retryBili } = useBiliSearch(q)
  const { items: bgmItems, loading: bgmTrying, error: bgmError, usedQuery: bgmUsed, cooldown: bgmCooldown, retry: retryBgm } = useBiliSearch(q, 'bgm')
  const { items: iqItems, loading: iqTrying, error: iqError, usedQuery: iqUsed, cooldown: iqCooldown, retry: retryIq } = useBiliSearch(q, 'iqiyi')
  const { items: qqItems, loading: qqTrying, error: qqError, usedQuery: qqUsed, cooldown: qqCooldown, retry: retryQq } = useBiliSearch(q, 'tencent')
  const [iqDetails, setIqDetails] = useState<{ items: BiliItem[]; enriched: BiliItem[] }>()

  useEffect(() => {
    if (iqTrying || !iqItems.length) return
    const controller = new AbortController()
    void Promise.all(iqItems.map((it) => enrichExternalItem(it, controller.signal, true))).then((enriched) => {
      if (!controller.signal.aborted) setIqDetails({ items: iqItems, enriched })
    })
    return () => controller.abort()
  }, [iqItems, iqTrying])

  const bgmRetry = useMemo(() => {
    if (remoteLoading || bgmTrying || iqTrying || qqTrying || bgmCooldown) return
    const retry = planBangumiRetry(q, { items: bgmItems, usedQuery: bgmUsed, error: bgmError }, [
      { items: remote, usedQuery: remoteUsed, error: remoteError },
      { items: qqItems, usedQuery: qqUsed, error: qqError },
      { items: iqItems, usedQuery: iqUsed, error: iqError },
    ])
    if (retry) return { keyword: q, retry }
  }, [q, remoteLoading, bgmTrying, iqTrying, qqTrying, bgmCooldown,
    remote, remoteUsed, remoteError, qqItems, qqUsed, qqError, iqItems, iqUsed, iqError, bgmItems, bgmUsed, bgmError])
  const [bgmRetryResult, setBgmRetryResult] = useState<{ plan: typeof bgmRetry; item: BiliItem }>()
  const recoveredBgmItem = bgmRetryResult?.plan === bgmRetry ? bgmRetryResult?.item : undefined
  useEffect(() => {
    if (!bgmRetry) return
    const controller = new AbortController()
    void recoverBangumiRetry(bgmRetry.keyword, bgmRetry.retry, controller.signal).then((item) => {
      if (item && !controller.signal.aborted) setBgmRetryResult({ plan: bgmRetry, item })
    })
    return () => controller.abort()
  }, [bgmRetry])

  const rankedRemote = useMemo(() => rankByRelevance(dedupeRemote([
    ...remote, ...qqItems, ...(iqDetails?.items === iqItems ? iqDetails.enriched : iqItems),
    ...(recoveredBgmItem ? [recoveredBgmItem, ...bgmItems.filter(item => itemKey(item) !== itemKey(recoveredBgmItem))] : bgmItems),
  ]), q), [remote, qqItems, iqItems, iqDetails, bgmItems, recoveredBgmItem, q])

  const editionCheck = useMemo(() => {
    const edition = parseSearchEdition(q)
    return edition && { edition, scope: searchScope(edition.title) }
  }, [q])

  // 先展示搜索结果，待各源返回后再核对少量可能归拢的条目。
  const matchInput = useMemo(() => remoteLoading || bgmTrying || iqTrying || qqTrying ? null
    : [...remote, ...qqItems, ...iqItems, ...bgmItems], [q, remote, qqItems, iqItems, bgmItems, remoteLoading, bgmTrying, iqTrying, qqTrying])
  const [matchCheck, setMatchCheck] = useState<{ input: BiliItem[]; details: Map<string, BiliItem> }>()
  const matchDetails = matchCheck?.input === matchInput ? matchCheck.details : undefined
  const coverage = useMemo(() => seasonCoverage(rankedRemote, q, matchDetails), [rankedRemote, q, matchDetails])
  const allRemote = useMemo(() => prioritizeSeasonCoverage(rankedRemote, coverage), [rankedRemote, coverage])
  useEffect(() => {
    if (!matchInput?.length) return
    const pending = crossSourceDetails(rankByRelevance(dedupeRemote(matchInput), q), q)
    if (!pending.length) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(7000)])
    void Promise.all(pending.map((item) => previewSearchItem(item, signal))).then((items) => {
      if (controller.signal.aborted) return
      const details = new Map(items.filter((item) => item.detailsCheckedAt).map((item) => [itemKey(item), item]))
      if (details.size) setMatchCheck({ input: matchInput, details })
    })
    return () => controller.abort()
  }, [matchInput, q])


  // 每季一行，不是每部作品一行
  const rows = useMemo<SeasonRow[]>(() => {
    if (!works || !seasons) return []
    const byWork = new Map<string, Season[]>()
    for (const s of seasons) {
      const arr = byWork.get(s.workId)
      if (arr) arr.push(s)
      else byWork.set(s.workId, [s])
    }
    const out: SeasonRow[] = []
    for (const w of works) {
      const ss = byWork.get(w.id)
      if (!ss || !ss.length) continue
      const multi = ss.length > 1
      for (const season of ss) {
        // 百分比不在这里算：列表行要跟着手指预览、排序要按作品级整体算，
        // 提前算好放行上只会多一份会跟现实打架的副本
        out.push({ work: w, season, multi })
      }
    }
    return out
  }, [works, seasons])

  /*
   * 每部作品一共几季——全库口径。
   *
   * 组头上的「N 季」说的是这部作品，不是这一屏筛出来几行：
   * 在「已看完」里点开一部三季番，原来的头会写「1 季」，
   * 而总览摊开是 3 季，同一个数字两处说法不一样。
   * 顺便也决定了要不要给组头：只剩一季可见时组头仍要在，
   * 不然「点组头看总览」这个入口在分类页里就直接消失了。
   */
  const seasonCountByWork = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of rows) {
      // 番外不占季号，不能算进「N 季」：三季正片 + 两条番外不是「5 季」
      if (r.season.kind === 'extra') continue
      m.set(r.work.id, (m.get(r.work.id) ?? 0) + 1)
    }
    return m
  }, [rows])

  /** 番外条数：组头上单列出来，否则用户会以为番外被吞进正片了 */
  const extraCountByWork = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of rows) {
      if (r.season.kind !== 'extra') continue
      m.set(r.work.id, (m.get(r.work.id) ?? 0) + 1)
    }
    return m
  }, [rows])

  const remember = useCallback((word: string) => {
    setHistory(rememberQuery(word))
  }, [])

  /** 给 commit 用的最新一份可见列表（commit 的依赖是空的，不能直接闭包 visible） */
  const visibleRef = useRef<SeasonRow[]>([])

  const keyword = q.trim().toLowerCase()
  const searching = keyword.length > 0

  const visible = useMemo(() => {
    let list = rows
    if (searching) {
      const key = literalTitle(keyword)
      list = rows.filter(({ work, season }) => searchableNames(work, season).some(name => literalTitle(name).includes(key)))
    } else {
      list = tab === 'library' ? rows : rows.filter((r) => r.season.status === tab)
    }

    /*
     * 产地筛选只作用于「全库」。
     * 它在界面上也只出现在那一页，如果切到「在追」还留着，
     * 用户会看到列表莫名其妙少了几部，却找不到是哪个开关在起作用。
     */
    const byRegion = filterByRegion(filterByType(list, typeFilter), tab === 'library' ? regionFilter : 'all')
    const sorted = sortRows(byRegion, sortKey)
    if (!frozenIds) return sorted

    const at = new Map(frozenIds.map((id, i) => [id, i]))
    const known = sorted
      .filter((r) => at.has(r.season.id))
      .sort((a, b) => at.get(a.season.id)! - at.get(b.season.id)!)
    const fresh = sorted.filter((r) => !at.has(r.season.id))
    return [...known, ...fresh]
  }, [rows, tab, keyword, searching, sortKey, typeFilter, regionFilter, frozenIds])

  /*
   * 每个产地有多少部。
   *
   * 按钮上不带数量的话，点「国产」看到空列表根本分不清是「这类真没有」
   * 还是「还没归类」——用户会以为筛选坏了。
   * 按作品去重而不是按季：说「国产 5 部」比「5 个季度」好懂。
   */
  const regionCounts = useMemo(() => {
    const ids = { cn: new Set<string>(), jp: new Set<string>(), other: new Set<string>(), none: new Set<string>() }
    for (const r of rows) {
      const o = r.work.origin
      const key = o === 'cn' || o === 'jp' || o === 'other' ? o : 'none'
      ids[key].add(r.work.id)
    }
    return { cn: ids.cn.size, jp: ids.jp.size, other: ids.other.size, none: ids.none.size }
  }, [rows])

  /*
   * 进「全库」时自动归类一次。
   *
   * 之前把它做成「数据 → 检修 → 补全产地」的一个按钮，结果用户的库里
   * 产地一个都没有——那个入口太深，等于没做。
   *
   * 只跑一次（`autoRegionRan`）；失败或中途退出可以在数据面板手动重跑。
   * 依赖里刻意**不放** `regionCounts.none`：跑的过程中 origin 写进去，
   * 这个数会变，effect 重跑 → cleanup abort 掉正在进行的任务，永远跑不完。
   */
  const [autoRegion, setAutoRegion] = useState<{ phase: 'id' | 'region'; done: number; total: number } | null>(null)
  const autoRegionRan = useRef(false)
  const noneRef = useRef(0)
  noneRef.current = (works ?? []).filter((w) => !w.origin && !w.originManual).length

  useEffect(() => {
    if (autoRegionRan.current) return
    if (tab !== 'library' || searching) return
    // rows 还没加载完时 none 也是 0，这时候不能把「跑过了」的标记置上
    if (rows.length === 0 || noneRef.current === 0) return
    autoRegionRan.current = true
    const ctrl = new AbortController()
    let alive = true
    const run = async () => {
      // 第一步：连条目 id 都没有的，先按标题找回来（只写 id，不动分集和季名）
      const idRes = await backfillSourceId((done, total) => {
        if (alive) setAutoRegion({ phase: 'id', done, total })
      }, ctrl.signal)
      if (!alive || ctrl.signal.aborted) return

      // 第二步：有了 id 才查得到产地
      const r = await backfillRegion((done, total) => {
        if (alive) setAutoRegion({ phase: 'region', done, total })
      }, ctrl.signal)
      if (!alive) return

      const parts = [
        r.byRegion.cn ? `国产 ${r.byRegion.cn}` : '',
        r.byRegion.jp ? `日本 ${r.byRegion.jp}` : '',
        r.byRegion.other ? `其他 ${r.byRegion.other}` : '',
      ].filter(Boolean)
      if (r.filled > 0 || idRes.linked > 0) {
        setToast({
          message: `已自动归类 ${r.filled} 部 · ${parts.join(' / ') || '没有可判定的'}` +
            (idRes.linked ? `（补了 ${idRes.linked} 个条目）` : ''),
          logId: null,
        })
      }
    }
    setAutoRegion({ phase: 'id', done: 0, total: 0 })
    run()
      .catch(() => { /* 归类失败不打扰，用户可以在数据面板重跑 */ })
      .finally(() => { if (alive) setAutoRegion(null) })
    return () => {
      alive = false
      ctrl.abort()
      setAutoRegion(null)
    }
  }, [tab, searching, rows.length])

  /*
   * 勾选只在「眼前这一批行」里算数。
   * 换分类、切视图、改搜索词、换类型筛选，眼前的行都换了一批；留着旧勾选，
   * 底栏的「已选 N」和批量删除就会打到看不见的行上。
   * 之前只在换 tab 的那一处清，切封面墙、搜关键词都没盖到——统一收到这里。
   */
  const pickScope = `${tab}|${view}|${q}|${typeFilter}|${regionFilter}`
  const pickScopeRef = useRef(pickScope)
  useEffect(() => {
    if (pickScopeRef.current === pickScope) return
    pickScopeRef.current = pickScope
    pickAnchor.current = null
    setPickedRows(new Set())
    setBatchMode(null)
    // 封面墙是按作品铺的封面，没有勾选框；留着选择态只会挂一条点不动的底栏
    if (view === 'wall') setSelectMode(false)
  }, [pickScope, view])

  useEffect(() => {
    if (!queuedAssistantBatch || entryView !== 'home' || tab !== 'library' || view !== 'list' || q || typeFilter !== 'all' || regionFilter !== 'all') return
    const desired = new Set(queuedAssistantBatch.rows.map(row => row.season.id))
    if (visible.filter(row => desired.has(row.season.id)).length !== desired.size) {
      setToast({ message: '目标季度已变化，批量操作未打开。请重新核对。', logId: null })
    } else {
      setSelectMode(true); setPickedRows(desired); setBatchMode(queuedAssistantBatch.operation)
      setAssistantBatchValue(queuedAssistantBatch.change)
    }
    setQueuedAssistantBatch(undefined)
  }, [queuedAssistantBatch, entryView, tab, view, q, typeFilter, regionFilter, visible])
  useEffect(() => { if (!batchMode) setAssistantBatchValue(undefined) }, [batchMode])

  useEffect(() => {
    visibleRef.current = visible
  }, [visible])

  // 相邻且同属一部作品的季合并成一组，好在上面加组头
  const grouped = useMemo(() => {
    const out: { work: Work; rows: SeasonRow[] }[] = []
    for (const r of visible) {
      const last = out[out.length - 1]
      if (last && last.work.id === r.work.id) last.rows.push(r)
      else out.push({ work: r.work, rows: [r] })
    }
    return out
  }, [visible])

  // 行位置变化时平滑滑过去（FLIP）。切 tab 时清空基准，交给 rowsSlide 处理
  useLayoutEffect(() => {
    const root = listRef.current
    if (!root) return
    if (flipTab.current !== tab) {
      flipTab.current = tab
      flipPrev.current = new Map()
    }

    const nodes = Array.from(root.children) as HTMLElement[]
    const next = new Map<string, number>()
    const moves: { node: HTMLElement; delta: number }[] = []
    const scrollY = (wide ? libraryScrollRef.current?.scrollTop : window.scrollY) ?? 0

    for (const n of nodes) {
      const key = n.dataset.key
      if (!key) continue
      const top = n.getBoundingClientRect().top + scrollY
      next.set(key, top)
      const prev = flipPrev.current.get(key)
      if (prev != null && Math.abs(prev - top) > 1) {
        moves.push({ node: n, delta: prev - top })
      }
    }
    for (const { node, delta } of moves) {
      node.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
        { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      )
    }
    flipPrev.current = next
  }, [grouped, tab, wide])

  const counts = useMemo(() => {
    const c: Record<Status, number> = { watching: 0, wish: 0, done: 0, dropped: 0 }
    for (const r of rows) c[r.season.status] += 1
    return c
  }, [rows])

  /** 回收站里的作品：不参与合并，但要告诉你有多少，免得以为「漏了」 */
  const trashCount = useLive(() => db.works.filter((w) => !!w.deletedAt).count()) ?? 0

  /*
   * 列表是按季渲染的（rows 里一条季一行），作品季被删空后就一行都没有，
   * 人眼看着像作品凭空消失。这里把空作品单独列出来，让「删到一季不剩」
   * 之后仍然看得见、收得掉。
   */
  const emptyWorks = useMemo(() => {
    const withSeason = new Set((seasons ?? []).map((s) => s.workId))
    return (works ?? []).filter((w) => !w.deletedAt && !withSeason.has(w.id))
  }, [works, seasons])

  /** 库里被拆成多个作品的同系列，按系列名归堆 */
  const dupSeries = useMemo(() => groupLibrarySeries(works ?? []), [works])

  const endSelection = useCallback(() => {
    pickAnchor.current = null
    setSelectMode(false)
    setPickedRows(new Set())
    setBatchMode(null)
  }, [])

  const addRange = useCallback((anchor: string | null, target: string) => {
    const ids = visibleRef.current.map((r) => r.season.id)
    setPickedRows((prev) => addSelectionRange(prev, ids, anchor, target))
  }, [])

  const swipePick = useSwipePick(selectMode, pickScope, libraryScrollRef, pickbarRef, addRange)

  const togglePickedSeason = useCallback((seasonId: string, range = false) => {
    if (range) {
      const anchor = pickAnchor.current
      if (!anchor || !visibleRef.current.some((row) => row.season.id === anchor)) pickAnchor.current = seasonId
      addRange(pickAnchor.current, seasonId)
      return
    }
    pickAnchor.current = seasonId
    setPickedRows((previous) => {
      const next = new Set(previous)
      if (next.has(seasonId)) next.delete(seasonId)
      else next.add(seasonId)
      return next
    })
  }, [addRange])

  /* ---------- 批量操作 ---------- */

  const pickedSeasonIds = useMemo(
    () => visible.filter((r) => pickedRows.has(r.season.id)).map((r) => r.season.id),
    [visible, pickedRows]
  )
  const pickedWorkIds = useMemo(() => {
    const s = new Set<string>()
    for (const r of visible) if (pickedRows.has(r.season.id)) s.add(r.work.id)
    return [...s]
  }, [visible, pickedRows])

  /** 选中的作品一共有几季（含没勾的）：删除是整部进回收站，得把真实代价说清楚 */
  const pickedSeasonTotal = useMemo(() => {
    const ids = new Set(pickedWorkIds)
    let n = 0
    for (const r of rows) if (ids.has(r.work.id)) n += 1
    return n
  }, [rows, pickedWorkIds])

  /** 合并的主作品：用户选过的，若已不在勾选里就退回第一个 */
  const libPrimary =
    libPrimaryChoice && pickedWorkIds.includes(libPrimaryChoice)
      ? libPrimaryChoice
      : (pickedWorkIds[0] ?? null)

  const handleLibMerge = useCallback(async () => {
    if (!libPrimary || pickedWorkIds.length < 2) return
    const others = pickedWorkIds.filter((id) => id !== libPrimary)
    const moved = await mergeWorks(libPrimary, others)
    setLibPrimaryChoice(null)
    setPickedRows(new Set())
    setSelectMode(false)
    setToast({ message: `合并完成 · 挪了 ${moved} 个季度`, logId: null })
    setBatchMode(null)
  }, [libPrimary, pickedWorkIds])

  const allVisiblePicked =
    visible.length > 0 && visible.every((r) => pickedRows.has(r.season.id))

  const toggleSelectAll = useCallback(() => {
    setPickedRows((prev) => {
      if (visible.every((r) => prev.has(r.season.id))) {
        const next = new Set(prev)
        for (const r of visible) next.delete(r.season.id)
        return next
      }
      const next = new Set(prev)
      for (const r of visible) next.add(r.season.id)
      return next
    })
  }, [visible])

  const runBatchStatus = useCallback(async (s: Status) => {
    const n = await batchSetStatus(pickedSeasonIds, s)
    setBatchMode(null)
    if (tab !== 'library' && tab !== s) setPickedRows(new Set())
    setToast({
      message: n ? `${n} 条已改为「${STATUS_LABEL[s]}」` : '这些条目本来就是这个状态',
      logId: null,
    })
  }, [pickedSeasonIds, tab])

  const runBatchProgress = useCallback(async (ep: number) => {
    const r = await batchSetProgress(pickedSeasonIds, ep)
    setBatchMode(null)
    setToast({
      message: r.changed
        ? `已设为第 ${ep} 集 · ${r.changed} 条${r.clamped ? `（${r.clamped} 条按各自上限封顶）` : ''}`
        : '没有变化',
      logId: null,
    })
  }, [pickedSeasonIds])

  const runBatchTotal = useCallback(async (total: number) => {
    if (seasons?.some(s => pickedSeasonIds.includes(s.id) && s.sourceLinks?.some(link => (link.end ?? 0) > total))) {
      setToast({ message: '总集数小于已关联的分篇范围，请先核对或解除关联', logId: null })
      return
    }
    const n = await batchSetTotalEps(pickedSeasonIds, total)
    setBatchMode(null)
    setToast({
      message: n ? `总集数已改为 ${total} 集 · ${n} 条` : '这些条目本来就是这么多集',
      logId: null,
    })
  }, [seasons, pickedSeasonIds])

  const runBatchRegion = useCallback(async (origin: Region | null) => {
    const n = await batchSetRegion(pickedWorkIds, origin)
    setBatchMode(null)
    setPickedRows(new Set())
    setToast({ message: n ? `${n} 部作品已改产地` : '产地没有变化', logId: null })
  }, [pickedWorkIds])

  const runBatchType = useCallback(async (t: MediaType) => {
    const n = await batchSetType(pickedWorkIds, t)
    setBatchMode(null)
    setToast({ message: n ? `${n} 部作品已改类型` : '类型没有变化', logId: null })
  }, [pickedWorkIds])

  /**
   * 批量删除按「季」删，不按作品删。
   *
   * 勾了 3 季里的 1 季，意思就是只删那 1 季；把整部都删掉是另一回事
   * （那是分组菜单里的「删除这个系列」）。删完季空掉的作品会留在全库，
   * 全库页有单独一栏可以把空作品再清掉。
   */
  const runBatchDelete = useCallback(async () => {
    const ids = [...pickedSeasonIds]
    let done = 0
    let failed = 0
    for (const id of ids) {
      const r = await deleteSeason(id)
      if (r.ok) done += 1
      else failed += 1
    }
    setBatchMode(null)
    setSelectMode(false)
    setPickedRows(new Set())
    setToast({
      message: failed
        ? `已移入回收站 · ${done} 季（${failed} 季没删成）`
        : `已移入回收站 · ${done} 季，7 天内可恢复`,
      logId: null,
    })
  }, [pickedSeasonIds])


  const scheduleProgressCompletion = useCallback((result: ApplyResult, onComplete?: (completion: ProgressCompletion) => void, receipt?: AssistantReceipt) => {
    if (!result.atEnd || (receipt && receipt.pendingAt == null)) return
    const waiting = doneTimers.current.get(result.logId)
    if (waiting !== undefined) window.clearTimeout(waiting)
    const delay = receipt?.pendingAt != null ? Math.max(0, receipt.pendingAt - Date.now()) : 3000
    const timer = window.setTimeout(async () => {
      doneTimers.current.delete(result.logId)
      try {
        const completion = await completeProgress(result.logId, receipt?.id)
        if (completion) onComplete?.(completion)
      } catch {
        setToast({ message: '进度已记录，自动转为看完失败', logId: receipt ? null : result.logId })
      }
    }, delay)
    doneTimers.current.set(result.logId, timer)
  }, [])

  useEffect(() => {
    let active = true
    void pendingAssistantReceipts().then(receipts => {
      if (!active) return
      for (const receipt of receipts) {
        if (receipt.result.progress) scheduleProgressCompletion(receipt.result.progress, undefined, receipt)
      }
    }).catch(() => {})
    return () => { active = false }
  }, [scheduleProgressCompletion])

  const commit = useCallback(async (row: SeasonRow, value: number, absolute = false) => {
    const result = await applyProgress({
      seasonId: row.season.id,
      ...(absolute ? { toEp: value } : { delta: value }),
      source: absolute ? 'input' : Math.abs(value) > 1 ? 'hold' : 'tap',
    })
    if (!result) return

    // 冻结当前顺序，别让这一行在手指底下跳走
    setFrozenIds(visibleRef.current.map((r) => r.season.id))
    if (freezeTimer.current) window.clearTimeout(freezeTimer.current)
    freezeTimer.current = window.setTimeout(() => setFrozenIds(null), 2500)

    setToast({ message: `已记为第 ${result.to} 集`, logId: result.logId })
    scheduleProgressCompletion(result, completion => {
      const { next, workId, label, logId } = completion
      setToast(current => current?.logId !== logId ? current : {
        message: next ? next.startedVersion !== null
          ? `「${label}」看完 · 「${next.label}」已转到在追`
          : `「${label}」看完了 · 还有「${next.label}」` : '已移到「看完」',
        logId, completion, action: next && { label: '去记', run: () => openWork(workId, next.id) },
      })
    })
  }, [scheduleProgressCompletion, openWork])

  const handleUndo = useCallback(async () => {
    if (!toast?.logId) return
    const logId = toast.logId
    const undone = await undoLog(logId, toast.completion)
    setToast(current => current?.logId !== logId ? current : undone ? null
      : { message: '该进度已改变，请打开作品核对后再更正', logId: null })
  }, [toast])

  const handleCreate = useCallback(async (requestedTitle?: string) => {
    const title = (requestedTitle ?? q).trim()
    if (!title) return
    remember(title)

    const key = seriesKey(title) || title
    const g = guessMeta(title)
    // Native quick-add and the assistant use the same in-transaction duplicate check.
    const result = await db.transaction('rw', db.works, db.seasons, async () => {
      const existing = await db.works.filter(work => !work.deletedAt && (seriesKey(work.title) || work.title) === key).first()
      if (!existing) return { kind: 'new' as const, ...(await createWork({ title, type: g.type, totalEps: g.totalEps, status: 'wish' })) }
      if (isStandaloneItem({ title })) {
        const extra = await addManualExtra(existing.id, existing.title, title, g.totalEps)
        if (extra) return { kind: 'extra' as const, work: existing, season: extra }
      }
      return { kind: 'duplicate' as const, work: existing, season: await db.seasons.where('workId').equals(existing.id).first() }
    })
    const { work, season } = result
    if (result.kind !== 'new') {
      if (result.kind === 'extra') setQ('')
      setToast({ message: result.kind === 'extra' ? `已并回「${work.title}」· ${result.season.label}` : `库里已经有「${work.title}」了`,
        logId: null, action: { label: '打开', run: () => openWork(work.id, season?.id) } })
      return
    }
    setQ('')
    setToast({ message: `已加入「想看」· ${title}`, logId: null })

    /*
     * 手动添加的条目没有封面，列表里只剩一个首字色块。
     * B 站没版权的番（比如「我的英雄学院」）在这里根本搜不到，但 Bangumi 往往有，
     * 后台补一张；补不上就算了，不能因为配图失败打断添加。
     */
    void (async () => {
      try {
        const out = await searchFallback('/api/bgm/search', title)
        const key = seriesKey(title) || title
        const hit = out.items.find(
          (i) => i.cover && (seriesKey(i.title) || i.title) === key
        )
        if (hit?.cover) await db.works.update(work.id, { coverUrl: hit.cover })
      } catch {
        /* 配图失败不影响添加 */
      }
    })()
  }, [q, openWork])

  const library = useMemo(() => libraryIndex(works ?? [], seasons ?? []), [works, seasons])
  const libraryMatch = useCallback((item: BiliItem) => library.match(
    item.detailsCheckedAt ? item : matchDetails?.get(sourceItemKey(item)) ?? item
  ), [library, matchDetails])
  const inLibrary = useCallback((item: BiliItem) => isOwned(libraryMatch(item)), [libraryMatch])

  /**
   * 后台导入的收尾提示。
   *
   * 三件事必须说清楚：进来了多少、有没有重复收录、还剩几行没对上。
   * 剩下的不是「悄悄丢掉」——草稿里留着，点「查看」能回面板接着挑。
   */
  const finishImport = useCallback((summary: ImportJobSummary) => {
    if (summary.canceled) {
      setToast({ message: '已取消后台导入 · 草稿留着，下次点「导入」能接着来', logId: null })
      return
    }
    if (summary.failed) {
      setToast({ message: `导入没成 · ${summary.failed}`, logId: null, ttl: 6000 })
      return
    }
    const parts = [
      summary.imported
        ? `导入完成 · ${summary.works} 部作品 / ${summary.seasons} 条记录`
        : '没有可导入的条目',
    ]
    if (summary.already) parts.push(`${summary.already} 部已在库`)
    if (summary.leftover) parts.push(`${summary.leftover} 行没对上`)
    setToast({
      message: parts.join(' · '),
      logId: null,
      ttl: summary.leftover ? 8000 : 5000,
      action: summary.leftover
        ? { label: `查看 ${summary.leftover} 行`, run: () => openImport() }
        : undefined,
    })
  }, [openImport])

  /**
   * 开一批后台导入。
   *
   * 面板在这之前就关掉了——检索 + 写库全在模块里跑，切 tab、进详情都不打断。
   * 用户要的只是「跑完告诉我」，所以这里不占着界面。
   */
  const startImport = useCallback((list: ParsedRow[]) => {
    if (getImportJob()) {
      setToast({ message: '上一批还在后台导入，跑完再开新的', logId: null })
      return
    }
    setSettingsOpen(false)
    void startBackgroundImport({ list, inLibrary, onFinish: finishImport })
  }, [inLibrary, finishImport])

  /** 拖进来的文件：读 → 解析 → 直接进后台，不弹面板 */
  const startImportFile = useCallback(async (file: File) => {
    try {
      startImport(await readImportFile(file))
    } catch (e) {
      setToast({ message: e instanceof Error ? e.message : String(e), logId: null, ttl: 5000 })
    }
  }, [startImport])

  // 把番名文件直接拖到页面上就开始导入
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types?.includes('Files')

    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      // 设置开着就不接：数据页和快捷键页上拖个文件进来直接开始导入太容易误触，
      // 而且提示条压在弹层下面，用户根本看不见发生了什么。
      if (!settingsOpen && !moveStart) setDragOver(true)
    }
    const onLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragOver(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setDragOver(false)
      if (settingsOpen || moveStart) return
      const f = e.dataTransfer?.files?.[0]
      if (!f) return
      void startImportFile(f)
    }

    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [settingsOpen, moveStart, startImportFile])

  const collecting = useRef(false)
  const [collectBusy, setCollectBusy] = useState(false)
  const [collectError, setCollectError] = useState<string | null>(null)
  const [collectionPreview, setCollectionPreview] = useState<{ items: BiliItem[]; initialKey: string; series: boolean; compare?: boolean; workflow?: { mode: 'compare' | 'link' | 'switch'; row: SeasonRow } } | null>(null)
  const confirmCollection = async (items: BiliItem[], action?: 'link' | 'unlink' | 'separate' | 'switch', target?: string) => {
    if (collecting.current || !collectionPreview || !items.length) return
    collecting.current = true
    setCollectBusy(true)
    setCollectError(null)
    remember(q)
    try {
      let message: string
      let addedToWish = false
      const workflow = collectionPreview.workflow
      if (workflow) {
        if (target !== workflow.row.season.id || workflow.mode === 'compare' || action !== workflow.mode) throw new Error('此预览不允许进行该项写入')
        const item = await enrichItem(items[0])
        await db.transaction('rw', db.works, db.seasons, async () => {
          const season = await db.seasons.get(target)
          const work = await db.works.get(workflow.row.work.id)
          if (!work || work.deletedAt || JSON.stringify(season) !== JSON.stringify(workflow.row.season)) throw new Error('目标季度已变化，请重新打开预览。')
          if (action === 'switch') {
            const hit = (await readLibrary()).index.match(item)
            if (!canSwitchVerifiedSource(hit, target)) throw new Error('候选未核实为同一整季，未切换主来源。')
            await relinkWork(work.id, target, item)
          } else await changeSourceLink(item, target)
        })
        message = action === 'switch' ? `已切换主来源 · ${item.title}` : '已关联备用来源，保留原进度'
      } else if (target && (action === 'link' || action === 'unlink')) {
        await changeSourceLink(items[0], target, action === 'unlink')
        message = action === 'link' ? '已关联来源，保留原进度' : '已解除关联，保留原进度'
      } else if (collectionPreview.series) {
        const { count } = await collectSeriesItems(items)
        addedToWish = count > 0
        message = count ? `已收录 ${count} 个条目` : '选中的条目已在库或已有对应季度'
      } else {
        const item = items[0]
        const added = await collectSearchItem(item, action === 'separate')
        addedToWish = !!added
        message = added ? `已加入「想看」· ${item.title}` : `「${item.title}」已经收录了`
      }
      setCollectionPreview(null)
      setQ((current) => current === q ? '' : current)
      const firstCollection = addedToWish && tab === 'watching' && works?.length === 0
      if (firstCollection) changeTab('wish')
      setToast({ message, logId: null, action: addedToWish && !firstCollection && tab !== 'wish'
        ? { label: '去想看', run: () => changeTab('wish') } : undefined })
    } catch (e) {
      setCollectError(`收录失败：${String(e)}`)
    } finally {
      collecting.current = false
      setCollectBusy(false)
    }
  }
  const checkedItems = (items: BiliItem[]) => items.map((item) => matchDetails?.get(itemKey(item)) ?? item)
  const previewItem = (item: BiliItem, matches?: BiliItem[]) => {
    const key = seriesKey(item.title)
    const related = matches ?? (key ? allRemote.filter((other) => seriesKey(other.title) === key) : [item])
    setCollectError(null)
    setCollectionPreview({ items: checkedItems(related), initialKey: itemKey(item), series: false, compare: !!matches })
  }


  const handleRelink = useCallback(async (workId: string, seasonId: string, raw: BiliItem) => {
    try {
      const item = await enrichItem(raw)
      await relinkWork(workId, seasonId, item)
      setToast({ message: `这一季的资料已更新 · ${item.title}`, logId: null })
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message : '重新关联失败', logId: null })
    }
  }, [])

  /**
   * 「刷新所有季的资料」不再一键直改。
   *
   * 这条正是「对不上数据源的季度」：以前 relinkSeries 在后台自己认领，
   * 认错了用户只能事后发现分集变成了别人的。现在先搜一遍数据源、
   * 把每一季的候选摆进清单，确认之后才写库。
   */
  const handleRelinkPreview = useCallback(async (work: Work) => {
    setToast({ message: '正在按数据源核对这个系列…', logId: null })
    const pv = await previewRelink(work.id)
    const p = planOf(`「${work.title}」的季度核对`, planRelinkWork(work, pv))
    if (!p) {
      setToast({
        message: pv.error ? `没搜到：${pv.error}` : '这个系列的季度都对得上，没有要改的',
        logId: null,
      })
      return
    }
    // 清单已经弹出来了，底下那条「正在核对…」就该收掉，不然两层浮层叠在一起
    setToast(null)
    setReview(p)
  }, [])

  /** 组头上的「＋」：找出这个系列还缺的季度，列成清单给人挑 */
  const handleAppendSeries = useCallback(async (workId: string, title: string) => {
    const work = (works ?? []).find((w) => w.id === workId)
    if (!work) return
    const { items: missing, error, mixed } = await findMissingSeasons(workId, title)
    if (error) {
      // 搜不到 ≠ 不缺：搜挂了就说搜挂了，别让用户以为这系列只有这几季
      setToast({ message: `没搜到：${error}`, logId: null })
      return
    }
    if (!missing.length) {
      setToast({ message: '未找到可补的季度', logId: null })
      return
    }
    /*
     * 补季的候选是「搜出来的」，不是「确定的」：中配版、总集篇、PV 都可能混在结果里。
     * 判重能挡掉一部分，剩下的该不该收只有用户知道——所以先列清单，不直接补。
     */
    const p = planOf(`补齐「${work.title}」缺的季度`, planAppend(work, missing, mixed))
    if (!p) {
      setToast({ message: '未找到可补的季度', logId: null })
      return
    }
    setReview(p)
  }, [works])

  /** 先把「哪个系列散成了几部」摆出来，系统猜错的可以取消 */
  const handleMergeAll = useCallback(() => {
    const p = planOf('合并同系列的作品', planMergeSeries(works ?? [], seasons ?? []))
    if (!p) {
      setToast({ message: '没有同系列的其他作品', logId: null })
      return
    }
    setReview(p)
  }, [works, seasons])

  /** 组头菜单里的「合并同系列」：只看这一个系列 */
  const handleMergeOne = useCallback((work: Work) => {
    const p = planOf(
      '合并同系列的作品',
      planMergeSeries(works ?? [], seasons ?? [], { onlyWorkId: work.id })
    )
    if (!p) {
      setToast({ message: '没有同系列的其他作品', logId: null })
      return
    }
    setReview(p)
  }, [works, seasons])

  const confirmReview = useCallback(async (picked: Record<string, string[]>, choices: Record<string, string>) => {
    if (!review) return
    setReviewBusy(true)
    try {
      const notes = await runPlan(review, picked, choices)
      setToast({ message: notes.length ? notes.join('；') : '什么都没改', logId: null })
      setReview(null)
    } catch (e: any) {
      // 写库失败必须说出来，否则就是「点了确认、界面没反应」，用户会一直点
      setToast({ message: `没改成：${String(e?.message || e)}`, logId: null })
    } finally {
      setReviewBusy(false)
    }
  }, [review])

  /** 同一来源才一起收录；优酷平台编号的条目不推断季号。 */
  const remoteGroups = useMemo(
    () => (['bili', 'bgm', 'iqiyi'] as const).flatMap((source) =>
      groupBySeries(allRemote.filter((it) => (it.source ?? 'bili') === source && !externalPage(it.pageUrl)))
        .filter(({ items }) => items.length >= 2 &&
          new Set(items.map((it) => solidChars(normalizeTitle(it.title)))).size === items.length)),
    [allRemote]
  )

  /**
   * 检索面板的渲染序列。
   *
   * 同系列 ≥2 季的输出一个组卡片，块头可以勾选季度，点成员可以预览单条。
   * 块出现在它第一个成员的**相关度位置**上——绝不整体置顶，
   * 这是上一版被骂的根源；成员进了块就不再在下面重复出现。
   */
  const remoteRows = useMemo(() => {
    const rank = new Map(allRemote.map((item, index) => [item, index]))
    const groupOf = new Map<BiliItem, SeriesGroup>()
    for (const group of remoteGroups) for (const item of group.items) groupOf.set(item, group)

    const matches = matchSearchItems(allRemote, matchDetails)
    const entryOf = new Map(allRemote.map((item) => [item, matches.get(item) ?? [item]]))
    const ownerOf = new Map<BiliItem[], SeriesGroup>()
    for (const entry of new Set(entryOf.values())) {
      const owner = entry.map((item) => groupOf.get(item)).find((group) => group != null)
      if (owner) ownerOf.set(entry, owner)
    }

    const blocks = new Map<SeriesGroup, { kind: 'block'; groups: SeriesGroup[]; entries: BiliItem[][] }>()
    const covered: { group: SeriesGroup; owner: SeriesGroup }[] = []
    for (const group of remoteGroups) {
      const entries = [...new Set(group.items.map((item) => entryOf.get(item)!))]
      const ownEntries = entries.filter((entry) => ownerOf.get(entry) === group)
        .sort((a, b) => rank.get(a[0])! - rank.get(b[0])!)
      if (ownEntries.length) blocks.set(group, { kind: 'block', groups: [group], entries: ownEntries })
      // 全部条目都已在另一个来源的块里时，把季度入口放在那个块上。
      else covered.push({ group, owner: ownerOf.get(entries[0])! })
    }
    for (const { group, owner } of covered) blocks.get(owner)?.groups.push(group)

    const emitted = new Set<BiliItem[] | SeriesGroup>()
    const out: ({ kind: 'block'; groups: SeriesGroup[]; entries: BiliItem[][] } | { kind: 'item'; entry: BiliItem[] })[] = []
    for (const item of allRemote) {
      const entry = entryOf.get(item)!
      const owner = ownerOf.get(entry)
      const key = owner ?? entry
      if (emitted.has(key)) continue
      emitted.add(key)
      out.push(owner ? blocks.get(owner)! : { kind: 'item', entry })
    }

    /*
     * 库里已经有的排最前面。
     *
     * 和「绝不整体置顶」那条不冲突：那次被骂的是把**所有**分组都提到顶部，
     * 搜索结果的相关度全乱了。这里只挪「已经在我库里」的那几条——
     * 搜一个名字，先看到的是「我记过这部」，其次才是「要不要收录新的」。
     * sort 是稳定的，同一档里仍按相关度原来那个顺序。
     */
    const hasLib = (row: (typeof out)[number]) =>
      row.kind === 'block'
        ? row.entries.some((entry) => entry.some(inLibrary))
        : row.entry.some(inLibrary)
    return putLibraryFirst(out, hasLib)
  }, [allRemote, remoteGroups, matchDetails, inLibrary])

  const renderSearchEntry = (entry: BiliItem[], inSeries = false) => {
    const item = entry[0]
    const multiple = entry.length > 1
    let grade = 0
    if (editionCheck) {
      const { edition, scope } = editionCheck
      grade = searchEditionGrade(edition, scope, item)
      if (grade === 3 && (scope.season != null || scope.part != null)) {
        // 排序可用别名，界面不把尚未核对的季篇写成已证实。
        const named = parseSearchEdition(item.title)
        const candidate = searchItemScope(named ? { ...item, title: named.title } : item)
        if (scopeRelation(scope, candidate) !== 'confirmed') grade = 2
      }
    }
    const editionLabel = coverage.has(item) ? '跨季合包' : ['', '版本明确不符', '版本待核对', '版本已证实'][grade]
    const sourceTypeLabel = entry.every((candidate) => candidate.sourceTypeLabel === item.sourceTypeLabel)
      ? item.sourceTypeLabel : null
    const stored = entry.find(inLibrary)
    const allStored = entry.every(inLibrary)
    const hit = libraryMatch(item)
    const cover = entry.find((candidate) => candidate.cover) ?? item
    const button = (
      <button key={itemKey(item)}
        className={inSeries ? `series-item${allStored ? ' inlib' : ''}` : 'cand-main'}
        disabled={collectBusy}
        onClick={() => previewItem(stored ?? item, multiple ? entry : undefined)}>
        <CandidateCover item={{ ...cover, title: item.title }} />
        <span className="cand-body">
          <span className="cand-title">{item.title}</span>
          <span className="cand-meta">
            {sourceTypeLabel && <><span className="search-type">{sourceTypeLabel}</span>{' '}</>}
            {entry.map((candidate) => {
              const key = itemKey(candidate)
              const source = (
                <i key={key} className={`cand-src${candidate.source === 'bgm' ? ' bgm' : candidate.source === 'iqiyi' ? ' iqiyi' : ''}`}>
                  {candidate.site ?? sourceName(sourceOf(candidate))}
                </i>
              )
              return candidate === item && editionLabel ? (
                <span key={key} className="cand-edition-source">
                  {source}{' · '}<span className="cand-edition">{editionLabel}</span>
                </span>
              ) : source
            })}
            {multiple ? (
              stored && !allStored ? ' · 已收录其中一源' : null
            ) : (
              <>
                {item.indexShow ? ` · ${item.indexShow}` : ''}
                {item.type !== 'movie' && item.source === 'iqiyi' && (youkuDetailPath(item.pageUrl) || tencentCidOf(item.pageUrl)) ? ' · 平台编号' : ''}
                {item.type !== 'movie' && item.source === 'iqiyi' && !item.totalEps ? ' · 总集数未知' : ''}
              </>
            )}
            {!multiple && !inSeries && item.yearSeason ? ` · ${item.yearSeason}` : ''}
            {hit && hit.kind !== 'stored' && ` · ${matchLabel(hit)}`}
          </span>
        </span>
        <span className={allStored ? 'cand-own' : 'cand-add'}>
          {multiple ? '比较来源' : allStored ? '已在库' : '预览'}
        </span>
      </button>
    )
    return inSeries ? button : <div key={itemKey(item)} className={`cand${allStored ? ' inlib' : ''}`}>{button}</div>
  }

  const handleStatus = useCallback(async (season: Season, s: Status) => {
    await setSeasonStatus(season.id, s)
    setOpenWorkId(null)
    setToast({ message: `已改为「${STATUS_LABEL[s]}」`, logId: null,
      action: tab !== s ? { label: `去${STATUS_LABEL[s]}`, run: () => changeTab(s) } : undefined })
  }, [tab, changeTab])

  const handleSetTotal = useCallback(async (seasonId: string, n: number) => {
    try {
      await setTotalEps(seasonId, n)
      setToast({ message: `总集数已改为 ${n} 集`, logId: null })
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message : '修改集数失败', logId: null })
    }
  }, [])

  const handleTogglePin = useCallback(async (work: Work) => {
    try {
      if (await setWorkPinned(work.id, !work.pinned)) setToast({
        message: work.pinned ? `已取消置顶 · ${work.title}` : `已置顶 · ${work.title}`, logId: null,
      })
    } catch (error) { setToast({ message: error instanceof Error ? error.message : String(error), logId: null }) }
  }, [])

  const handleDelete = useCallback(async (work: Work) => {
    await softDeleteWork(work.id)
    setOpenWorkId(null)
    setToast({ message: `已移入回收站 · ${work.title}`, logId: null })
  }, [])

  /**
   * 只删当前这一季（进回收站，7 天可恢复）。
   *
   * 和「删除整部作品」是两件事：作品这一层删的是一季，分组那一层删的是整个系列。
   * 季删光之后作品就成了空壳，列表里没有行可渲染——直接关掉详情，
   * 空作品会在全库页单独列出来，可以从那里再删作品。
   */
  const handleDeleteSeason = useCallback(async (seasonId: string, workId: string) => {
    const r = await deleteSeason(seasonId)
    if (!r.ok) {
      setToast({ message: r.reason ?? '没删成', logId: null })
      return
    }
    const left = await db.seasons.where('workId').equals(workId).count()
    if (left === 0) setOpenWorkId(null)
    // 还有别的季：让详情落到剩下第一季，别停在被删掉的那一季上
    setOpenSeasonId(null)
    setToast({
      message: left === 0 ? '这一季已移入回收站，作品留在全库' : '这一季已移入回收站，7 天内可恢复',
      logId: null,
    })
  }, [])

  const openedRows = useMemo(
    () => (openWorkId ? rows.filter((r) => r.work.id === openWorkId) : []),
    [rows, openWorkId]
  )
  const opened = openedRows[0]?.work ?? null

  /* ---------- 键盘光标：只管「哪一行」，不碰数据 ---------- */
  const searchRef = useRef<HTMLInputElement | null>(null)
  const [cursorId, setCursorId] = useState<string | null>(null)
  const cursorIdx = cursorId ? visible.findIndex((r) => r.season.id === cursorId) : -1
  const cursorRow = cursorIdx >= 0 ? visible[cursorIdx] : null

  const locateIssue = (workId: string, seasonId?: string) => {
    const work = works?.find((w) => w.id === workId)
    if (!work) {
      setToast({ message: '这部作品已不在番库，请重新检查', logId: null })
      return
    }
    endSelection()
    changeTab('library')
    setQ('')
    setView('list')
    setRegionFilter('all')
    setTypeByTab((prev) => ({ ...prev, library: 'all' }))
    writePref('anime-log-type:library', 'all')
    if (collapsedIds.has(workId)) toggleCollapsed(workId)
    setOpenWorkId(null)
    setDoctorOpen(false)
    setDoctorTarget({ workId, seasonId: seasons?.some((s) => s.id === seasonId && s.workId === workId) ? seasonId : undefined })
    setToast({ message: `已定位「${work.title}」`, logId: null, action: { label: '返回体检', run: () => setDoctorOpen(true) } })
  }

  useEffect(() => {
    if (!doctorTarget) return
    const frame = window.requestAnimationFrame(() => {
      const group = libraryScrollRef.current?.querySelector<HTMLElement>(`[data-doctor-work="${CSS.escape(doctorTarget.workId)}"]`)
      const target = doctorTarget.seasonId
        ? group?.querySelector<HTMLElement>(`[data-pick-row="${CSS.escape(doctorTarget.seasonId)}"]`) ?? group
        : group
      target?.scrollIntoView({ block: 'center', inline: 'nearest' })
      target?.focus({ preventScroll: true })
    })
    const timer = window.setTimeout(() => setDoctorTarget(null), 5000)
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer) }
  }, [doctorTarget])

  /** 有弹层在，键盘就先交给弹层（比如 ESC 关弹窗），别去改进度 */
  const anyOverlay = !!(
    review || ((!wide || weekly) && opened) || editWorkId || seasonWorkId || doctorOpen || historyOpen || trashOpen ||
    batchMode || dragOver || ovWorkId || collectionPreview || settingsOpen
  )

  const pickRow = useCallback((seasonId: string, range: boolean) => {
    setCursorId(seasonId)
    togglePickedSeason(seasonId, range)
  }, [togglePickedSeason])

  // 换分类 / 换搜索词，光标归零
  useEffect(() => {
    setCursorId(null)
    // 换了关键词就重新把浮层打开：上一次是用户为了看库内结果手动收起的，
    // 不该一路带到下一个搜索词上
    setSuggestHidden(false)
  }, [tab, q])

  /*
   * 点浮层外面就收起。
   *
   * 浮层是 absolute，盖住列表第一行；没有这个之前，想点被压住的那一行
   * 只能先找到「收起」按钮。用 mousedown 而不是 click：它在 click 之前，
   * 收起后同一次点击正好落在下面那一行上，不会废掉一次点击。
   */
  useEffect(() => {
    if (!searching || suggestHidden || collectionPreview) return
    const onDown = (e: MouseEvent) => {
      const el = e.target as Element | null
      if (!el) return
      if (el.closest('.suggest') || el.closest('.searchwrap')) return
      setSuggestHidden(true)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [searching, suggestHidden, collectionPreview])

  /*
   * 换分类等于换了一屏内容：滚动位置必须归零。
   * 不归零的话，在全库滚到很下面再切「在追」，浏览器只会把 scrollY 夹到
   * 新列表的底部——看着像"莫名其妙跳到了最后一条"；再切回去又停在半路。
   * 列表/封面墙互换同理。
   */
  useEffect(() => {
    if (libraryScrollRef.current) libraryScrollRef.current.scrollTop = 0
    if (window.scrollY > 0) window.scrollTo(0, 0)
  }, [tab, view])

  // 光标行被移走（改状态、删掉）后自动落回原位
  useEffect(() => {
    if (cursorId && cursorIdx === -1) setCursorId(null)
  }, [cursorId, cursorIdx])

  // 移动后保证还在视口里
  useEffect(() => {
    if (!cursorId) return
    listRef.current?.querySelector('.row.cursor:not([inert] .row)')?.scrollIntoView({ block: 'nearest' })
  }, [cursorId])

  /**
   * 按层级从上往下关：先关掉视觉上在最上面的那层。
   * 顺序对着 styles.css 里的 z-index 排，同层的按渲染先后（后来的在上面）：
   *   95 逐条确认 → 85 改资料 / 管理季度 / 回收站 / 记录 / 体检 → 60 批量 → 40 详情。
   *   「设置」是原生 dialog，自成一顶层（top layer），Esc 由它自己的 onCancel 管，
   *   不进这个栈；数据与导入已经收进设置里，不再单独占一层。
   * 之前是凭「大概哪层后打开」写的，结果在「数据 → 观看记录 → 点进详情」
   * 这种叠了两层的情况下，ESC 会把下面的记录页关掉，详情还留着。
   */
  const closeAnyOverlay = useCallback((): boolean => {
    // 95：逐条确认清单。z-index 最高，压在所有面板上面，所以最先关。
    if (review) { setReview(null); return true }
    // 85：从详情里开出来的两个，渲染在最后，压在同层的其它面板上面
    if (seasonWorkId) { setSeasonWorkId(null); setAssistantSeasonTarget(undefined); return true }
    if (editWorkId) { setEditWorkId(null); return true }
    // 85：回收站 / 观看记录 / 体检
    if (doctorOpen) { setDoctorOpen(false); setAssistantAudit(undefined); return true }
    if (historyOpen) { setHistoryOpen(false); setAssistantHistoryTarget(undefined); return true }
    if (trashOpen) { setTrashOpen(false); setAssistantTrash(undefined); return true }
    // 60：批量操作
    if (batchMode) { setBatchMode(null); return true }
    // 85：季度总览（复用 merge-confirm-mask 那层，从列表组头直接开，跟详情不叠）
    if (ovWorkId) { setOvWorkId(null); return true }
    // 40：详情
    if (openWorkId) { setOpenWorkId(null); setOpenSeasonId(null); return true }
    return false
  }, [review, batchMode, doctorOpen, historyOpen, trashOpen, seasonWorkId, editWorkId, openWorkId, ovWorkId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Bangumi 发现页有自己的焦点和弹层，别让后台番库快捷键继续吃键
      if (entryView === 'bangumi') return
      const el = e.target as HTMLElement | null
      const typing = !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)
      if (settingsOpen || el?.closest('.move-wizard, .assistant-dialog') || e.defaultPrevented || e.isComposing || e.keyCode === 229) return

      /*
       * Esc 先关弹层，而且不受「焦点在输入框里」的限制。
       * 之前先判 typing 就直接返回了，于是「编辑资料」这种自动聚焦名字框的
       * 面板按 Esc 一点反应都没有，只能用鼠标去点左上角的 ×。
       */
      if (e.key === 'Escape') {
        if (document.fullscreenElement) return
        if (collectionPreview || (weekly && el?.closest('dialog[open]'))) return // 由预览的原生 dialog 处理，焦点也留在预览内
        if (selectMode && !anyOverlay && !typing) { endSelection(); e.preventDefault(); return }
        if (closeAnyOverlay()) { e.preventDefault(); return }
        // 组头菜单不是弹层，排在这里：没有面板开着时按 Esc 先收它
        if (menuWorkId) { setMenuWorkId(null); e.preventDefault(); return }
        if (typing) return
        if (cursorId) { setCursorId(null); e.preventDefault() }
        return
      }

      if (entryView !== 'home' || typing || anyOverlay || menuWorkId) return
      const match = findShortcut(shortcuts, shortcutKey(e))
      if (!match || document.querySelector('.cover-viewer')) return
      const { id, extend } = match
      if ((e.key === 'Enter' || e.key === ' ') && el?.closest('button, a[href]')) return
      const targetTab = TAB_ORDER.find((tab) => tab === id)
      if (id === 'help' || targetTab) {
        if (extend || e.repeat) return
        e.preventDefault()
        if (id === 'help') openSettings('shortcuts')
        else if (targetTab) changeTab(targetTab)
        return
      }
      if (el?.closest('.inline-detail')) return
      if (id === 'search') {
        e.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (view === 'wall' || !visible.length) return
      const focused = selectMode ? el?.closest<HTMLElement>('[data-pick-row]')?.dataset.pickRow : undefined

      const move = (delta: number) => {
        const from = focused ? visible.findIndex((r) => r.season.id === focused) : cursorIdx
        const next = from < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, from + delta))
        const id = visible[next].season.id
        setCursorId(id)
        if (selectMode) {
          listRef.current?.querySelector<HTMLElement>(`[data-pick-row="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
          if (extend) {
            const anchor = pickAnchor.current
            if (!anchor || !visible.some((r) => r.season.id === anchor)) pickAnchor.current = visible[from]?.season.id ?? id
            addRange(pickAnchor.current, id)
          }
        }
      }

      if (extend && !selectMode) return
      switch (id) {
        case 'selectAll':
          if (selectMode) {
            e.preventDefault()
            if (!e.repeat) setPickedRows(new Set(visible.map((r) => r.season.id)))
          }
          return
        case 'pick':
          if (selectMode) {
            e.preventDefault()
            if (!e.repeat) pickRow(focused ?? cursorRow?.season.id ?? visible[0].season.id, extend)
          }
          return
        case 'next':
        case 'previous':
          e.preventDefault()
          move(id === 'next' ? 1 : -1)
          return
        case 'open':
          if (selectMode && focused && e.key === 'Enter') {
            e.preventDefault()
            if (!e.repeat) pickRow(focused, false)
          } else if (cursorRow && !selectMode && !e.repeat) {
            e.preventDefault()
            openWork(cursorRow.work.id, cursorRow.season.id)
          }
          return
        case 'increment':
        case 'decrement':
          if (cursorRow && !selectMode) {
            e.preventDefault()
            commit(cursorRow, id === 'increment' ? 1 : -1)
          }
          return
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, cursorIdx, cursorRow, anyOverlay, collectionPreview, commit, closeAnyOverlay, cursorId, view, menuWorkId, selectMode, openWork, addRange, pickRow, endSelection, shortcuts, settingsOpen, openSettings, changeTab, entryView, weekly])

  /*
   * 启动后补一次缺封面。
   * B 站搜索被风控时（直接回 csrf 失败）只能手动添加，而手动条目没有封面；
   * 早期版本也丢过封面地址。这里按标题去 Bangumi 找一条同名且有图的补上。
   * 一次最多 8 部、间隔 400ms，后台慢慢来，补不上就算了。
   */
  useEffect(() => {
    if (coverPatched) return
    coverPatched = true
    let cancelled = false

    const run = async () => {
      const list = (await db.works.toArray())
        .filter((w) => !w.deletedAt && !w.coverUrl)
        .slice(0, 8)
      if (!list.length) return

      for (const w of list) {
        if (cancelled) return
        try {
          const out = await searchFallback('/api/bgm/search', w.title)
          if (cancelled) return
          const key = seriesKey(w.title) || w.title
          const hit = out.items.find(
            (i) => i.cover && (seriesKey(i.title) || i.title) === key
          )
          if (hit?.cover) await db.works.update(w.id, { coverUrl: hit.cover })
        } catch {
          /* 单个失败不影响其它 */
        }
        await new Promise((r) => setTimeout(r, 400))
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [])
  const openedSeasons = openedRows.map((r) => r.season)
  const activeSeason = openSeasonId
    ? openedSeasons.find((s) => s.id === openSeasonId) ?? openedSeasons[0] ?? null
    : openedSeasons[0] ?? null
  /**
   * 启动后静默查一遍「在追」的更新。
   * B 站播了新集而我们不查，详情页的「已更新到第 N 集」就永远停在老数字。
   * 限 8 部、每次间隔 400ms、头两次失败就整体放弃，别拖慢打开速度。
   */
  useEffect(() => {
    // 模块级标记：StrictMode 下 effect 会跑两遍，用 ref 会在第一遍被 cleanup 后卡死第二遍
    if (startupChecked) return
    let cancelled = false

    const run = async () => {
      const [all, works] = await Promise.all([db.seasons.toArray(), db.works.toArray()])
      const titleOf = new Map(works.filter((w) => !w.deletedAt).map((w) => [w.id, w.title]))
      const todo = all.filter((s) => titleOf.has(s.workId) &&
        shouldPollSeasonDetails(s, s.sourceTitle || s.entryTitle || titleOf.get(s.workId))).slice(0, 8)

      let changed = 0
      for (const s of todo) {
        if (cancelled) return
        try {
          const result = await refreshLinkedSeason(s, s.sourceTitle || s.entryTitle || titleOf.get(s.workId))
          if (cancelled) return
          if (result?.aired != null && result.aired > (s.airedEps ?? 0)) changed += 1
        } catch {
          break
        }
        await new Promise((r) => setTimeout(r, 400))
      }

      if (cancelled) return
      startupChecked = true
      if (changed > 0) {
        setToast({ message: `${changed} 部有新集了`, logId: null, ttl: 5000 })
      }
    }

    run()
    return () => {
      cancelled = true
    }
  }, [])

  const detailAttempts = useRef(new Map<string, number>())
  /** 两个轮询共用：同一时刻只允许一个请求在跑，免得把源站问烦 */
  const airedPollBusy = useRef(false)
  const airedPollCursor = useRef(0)

  /**
   * 详情页开着时盯住这一季：连载中每 3 分钟问一次源站，
   * 「已更新 50 集」才能自己变成 51，而不是等用户重开页面。
   */
  useEffect(() => {
    if (!openWorkId || !activeSeason) return
    const seasonId = activeSeason.id
    let cancelled = false

    const tick = async () => {
      if (cancelled || document.visibilityState !== 'visible' || airedPollBusy.current) return
      airedPollBusy.current = true
      try {
        const s = await db.seasons.get(seasonId)
        if (!s || s.status !== 'watching') return
        // 刚问过就别重复问：打开详情时 refreshViewed 已经查过一轮
        if (s.syncedAt && Date.now() - s.syncedAt < ACTIVE_AIRED_POLL_MS - 5_000) return
        const w = await db.works.get(s.workId)
        const title = s.sourceTitle || s.entryTitle || w?.title
        if (!w || w.deletedAt || !canRefreshLinkedSeason(s, title)) return
        const before = s.airedEps
        const result = await refreshLinkedSeason(s, title)
        if (!cancelled && result?.aired != null && (before == null || result.aired > before)) {
          setToast({
            message: `《${w?.title ?? '这一季'}》已更新到第 ${result.aired} 集`,
            logId: null,
            ttl: 4000,
          })
        }
      } finally {
        airedPollBusy.current = false
      }
    }

    const timer = window.setInterval(() => { void tick() }, ACTIVE_AIRED_POLL_MS)
    // 切回前台立刻补一次，不用再等 3 分钟
    const onVisible = () => { if (document.visibilityState === 'visible') void tick() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [openWorkId, activeSeason?.id])

  /**
   * 后台轮询所有「在追」的季：每 15 分钟一批，最多 12 部，游标轮转。
   * 不做这个的话，只有打开过的那几部会更新，列表里其他连载番永远停在旧集数。
   */
  useEffect(() => {
    let cancelled = false

    const tick = async () => {
      if (cancelled || document.visibilityState !== 'visible' || airedPollBusy.current) return
      airedPollBusy.current = true
      try {
        const [all, works] = await Promise.all([db.seasons.toArray(), db.works.toArray()])
        const titleOf = new Map(works.filter((w) => !w.deletedAt).map((w) => [w.id, w.title]))
        // 不能用旧的「已播 = 总集数」永久排除在追作品（有些源会边播边扩充总集数）。
        const eligible = all.filter((s) => titleOf.has(s.workId) &&
          shouldPollSeasonDetails(s, s.sourceTitle || s.entryTitle || titleOf.get(s.workId)))
        if (!eligible.length) return

        // 从上次停下的地方接着来，别每次都只看前 12 部
        const start = airedPollCursor.current % eligible.length
        const ordered = [...eligible.slice(start), ...eligible.slice(0, start)]
        const batch = ordered.slice(0, AIRED_POLL_BATCH)
        airedPollCursor.current = (start + batch.length) % eligible.length

        for (const s of batch) {
          if (cancelled) return
          await refreshLinkedSeason(s, s.sourceTitle || s.entryTitle || titleOf.get(s.workId))
          await new Promise((r) => setTimeout(r, 500))
        }
      } finally {
        airedPollBusy.current = false
      }
    }

    const timer = window.setInterval(() => { void tick() }, ALL_AIRED_POLL_MS)
    let lastVisibleAt = Date.now()
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      // 切回来时补一轮；刚切走又切回不重复打源站
      if (Date.now() - lastVisibleAt < 2 * 60_000) return
      lastVisibleAt = Date.now()
      void tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const refreshViewed = useCallback((s: Season, title: string) => {
    if (!needsSeasonDetails(s)) return
    const key = `${s.id}:${s.source}:${sourceIdOf(s)}`
    const now = Date.now()
    if (now - (detailAttempts.current.get(key) ?? 0) < 60_000) return
    detailAttempts.current.set(key, now)
    void refreshLinkedSeason(s, title)
  }, [])
  useEffect(() => {
    if (!ovWorkId) return
    for (const row of rows) if (row.work.id === ovWorkId) refreshViewed(row.season, row.work.title)
  }, [ovWorkId, rows, refreshViewed])

  const triedSeason = useRef<Set<string>>(new Set())
  useEffect(() => {
    const s = activeSeason
    if (!s || !opened || !openWorkId) return
    if (sourceIdOf(s) != null) {
      refreshViewed(s, opened.title)
    } else {
      /*
       * 手动添加的番没有外部 id，查不到详情，但封面还能补：
       * 拿标题去 Bangumi 找一条同名且有封面的，补上就打 syncedAt 不再试。
       * 「我的英雄学院」这种 B 站没版权的番就是靠这条路径配图的。
       */
      if (s.coverUrl || s.syncedAt) return
      if (triedSeason.current.has(s.id)) return
      triedSeason.current.add(s.id)
      const w = opened
      let cancelled2 = false
      void (async () => {
        try {
          const out = await searchFallback('/api/bgm/search', w.title)
          if (cancelled2) return
          const key = seriesKey(w.title) || w.title
          const hit = out.items.find((i) => i.cover && (seriesKey(i.title) || i.title) === key)
          await db.seasons.update(s.id, {
            coverUrl: hit?.cover ?? null,
            syncedAt: Date.now(),
          })
        } catch {
          /* 找不到就下次打开再试 */
        }
      })()
      return () => {
        cancelled2 = true
      }
    }

  }, [activeSeason, openWorkId, opened, refreshViewed])

  const exists = useMemo(() => {
    if (!searching) return false
    const title = q.trim()
    const key = seriesKey(title) || title
    return rows.some((r) => (seriesKey(r.work.title) || r.work.title) === key)
  }, [rows, q, searching])
  const staleBefore = Date.now() - 30 * 86400_000
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      setToast({ message: '浏览器未允许全屏，仍可使用当前布局', logId: null })
    }
  }
  const detail = opened && activeSeason && (
    <DetailSheet
      key={activeSeason.id}
      inline={wide && !weekly}
      seasons={openedSeasons}
      onSelectSeason={setOpenSeasonId}
      onSetResume={(point) => setResumePoint(activeSeason.id, point)}
      work={opened}
      season={activeSeason}
      multi={openedSeasons.length > 1}
      onClose={() => { setOpenWorkId(null); setOpenSeasonId(null); setAssistantDetailTarget(undefined) }}
      onStatus={(s) => handleStatus(activeSeason, s)}
      onSetProgress={(n) => commit(
        { work: opened, season: activeSeason, multi: openedSeasons.length > 1 },
        n,
        true
      )}
      onSetTotalEps={(n) => handleSetTotal(activeSeason.id, n)}
      onAdoptSourceTotal={async () => {
        const total = await adoptSourceTotal(activeSeason.id)
        setToast({ message: total == null ? '未改动集数和观看进度' : `已采用来源集数 · ${total} 集`, logId: null })
      }}
      onRelink={(item) => handleRelink(opened.id, activeSeason.id, item)}
      onTogglePin={() => handleTogglePin(opened)}
      requestedSection={assistantDetailTarget}
      onEdit={() => setEditWorkId(opened.id)}
      onManageSeasons={() => setSeasonWorkId(opened.id)}
      onCheckSeason={() => void handleRelinkPreview(opened)}
      onRefreshDetails={sourceIdOf(activeSeason) != null ? async () => {
        setToast({ message: '正在刷新原条目资料…', logId: null })
        const result = await refreshLinkedSeason(activeSeason, opened.title)
        setToast({ message: result?.hasEpisodes ? '分集资料已刷新' : result ? '集数已核对，来源暂无分集' : '未能读取原条目资料', logId: null })
        return result != null
      } : undefined}
      seasonCount={openedSeasons.length}
      onDeleteSeason={() => void handleDeleteSeason(activeSeason.id, opened.id)}
    />
  )

  const allScope: PageScope = {kind:'all',label:'全库',ids:rows.map(r => r.season.id)}
  const listScope: PageScope = {kind:'list', label:q ? '搜索结果 · 本机' : `当前列表 · ${tab === 'library' ? '全库' : STATUS_LABEL[tab]}`, ids:visible.map(r => r.season.id),filters:`${tab} / ${typeFilter} / ${regionFilter} / ${sortKey}`}
  const selectionScope: PageScope = {kind:'selection',label:'已选',ids:pickedSeasonIds}
  const seasonScope: PageScope | undefined = activeSeason && opened ? {kind:'season',label:`${opened.title} · ${displayLabel(activeSeason)}`,ids:[activeSeason.id]} : undefined
  const pageScope = entryView !== 'home' ? assistantEntry?.scope ?? allScope : selectMode ? selectionScope : q ? listScope : seasonScope ?? allScope
  const layout = assistantLayout(assistantWidth,entryView,!!detail,assistantEntry?.modal || !switches.layout)
  const dock = assistantOpen && (layout === 'dock' || layout === 'triple')
  function showAssistant(scope?:PageScope,modal=false) {
    if (scope?.kind === 'public') scope = {...scope,ids:inPublicScope(scope,rows).map(row => row.season.id)}
    setAssistantEntry({scope,direct:!!scope,modal}); setAssistantOpen(true)
  }
  function finishPicking(accept:boolean) {
    if (!pickReturn) return
    if (accept) setAssistantEntry({scope:selectionScope,direct:true,modal:false})
    setPickedRows(pickReturn.selected); setSelectMode(pickReturn.mode); setView(pickReturn.view)
    setPickReturn(null); setAssistantOpen(true)
  }
  const selectEntry = (key: string) => {
    if (key === 'assistant') { if (pickReturn) finishPicking(false); else if (assistantOpen) setAssistantOpen(false); else showAssistant(); return }
    if (key !== 'home' && key !== 'weekly' && key !== 'bangumi') return
    if (key === entryView) return
    if (key !== 'weekly') { setAssistantCalendarDate(undefined); setAssistantWeeklyTarget(undefined) }
    setOpenWorkId(null)
    setOpenSeasonId(null)
    setMenuWorkId(null)
    setSuggestHidden(true)
    setCursorId(null)
    endSelection()
    setEntryView(key)
  }

  const openAssistantDestination = (destination: AssistantDestination) => {
    setAssistantOpen(false)
    if (destination.kind === 'preference') {
      const { args, before } = destination
      if (args.operation === 'theme') { setMode(args.mode!); setToast({ message: `主题已切换为${THEME_LABEL[args.mode!]}`, logId: null }); return }
      const order = getSourceOrder()
      if (order.some((slot, i) => slot !== before?.[i])) { setToast({ message: '来源顺序已变化，未覆盖。请重新核对。', logId: null }); return }
      const next = args.operation === 'reset_source_order' ? [...DEFAULT_ORDER] : order.filter(slot => slot !== args.source)
      if (args.operation === 'source_order') next.splice(args.rank! - 1, 0, args.source!)
      setSourceOrder(next)
      const saved = getSourceOrder().every((slot, i) => next[i] === slot)
      setToast({ message: saved ? '导入来源优先级已保存' : '浏览器无法保存导入来源优先级', logId: null })
      return
    }
    if (destination.kind === 'queue') {
      const { operation, seasonId } = destination
      selectEntry('weekly')
      setAssistantWeeklyTarget({ page: operation.startsWith('calendar_') ? 'picker' : operation === 'draw_one' ? 'draw_one' : 'draw', seasonId, operation, seed: Date.now() })
      return
    }
    if (destination.kind === 'source') {
      const { items, row, operation } = destination
      const focused = items[operation === 'compare' && items.length > 1 ? 1 : 0]
      if (!focused) return
      selectEntry('home')
      setCollectError(null)
      setCollectionPreview({ items, initialKey: itemKey(focused), series: false, compare: true, workflow: { mode: operation, row } })
      return
    }
    if (destination.kind === 'shortcut') { selectEntry('home'); setAssistantShortcut(destination.control); openSettings('shortcuts'); return }
    if (destination.kind === 'data') {
      selectEntry('home'); setAssistantDataTarget(undefined); setAssistantDataOperation(destination.operation); openSettings('data'); return
    }
    if (destination.kind === 'audit') {
      selectEntry('home'); setAssistantAudit(destination.issue); setDoctorOpen(true); return
    }
    if (destination.kind === 'trash') {
      selectEntry('home'); setAssistantTrash(destination); setTrashOpen(true); return
    }
    if (destination.kind === 'batch') {
      selectEntry('home')
      setTab('library')
      setQ('')
      setView('list')
      setTypeByTab(current => ({ ...current, library: 'all' }))
      writePref('anime-log-type:library', 'all')
      setRegionFilter('all')
      setQueuedAssistantBatch(destination)
      return
    }
    if (destination.kind === 'editor') {
      const { editor, row } = destination
      if (editor === 'calendar_follow') {
        selectEntry('weekly')
        setAssistantWeeklyTarget({ page: 'picker', seasonId: row.season.id, seed: Date.now() })
      } else {
        selectEntry('home')
        if (editor === 'history_date') {
          setAssistantHistoryTarget({ seasonId: row.season.id })
          setHistoryOpen(true)
        } else {
          openWork(row.work.id, row.season.id)
          if (editor === 'metadata') setEditWorkId(row.work.id)
          if (editor === 'season_order' || editor === 'split') { setAssistantSeasonTarget({ seasonId: row.season.id, split: editor === 'split' }); setSeasonWorkId(row.work.id) }
          if (editor === 'source' || editor === 'refresh' || editor === 'delete' || editor === 'related') setAssistantDetailTarget({ editor, seasonId: row.season.id, seed: Date.now() })
        }
      }
      return
    }
    const { feature, date, title } = destination
    setAssistantDataOperation(undefined)
    if (feature === 'discovery') { selectEntry('bangumi'); return }
    if (feature === 'calendar' || feature === 'month_plan' || feature === 'draw' || feature === 'draw_one' || feature === 'popular') {
      selectEntry('weekly')
      if (feature === 'calendar') setAssistantCalendarDate({ date, request: Date.now() })
      setAssistantWeeklyTarget(feature === 'calendar' ? undefined : { page: feature, seed: Date.now() })
      return
    }
    selectEntry('home')
    switch (feature) {
      case 'import': openImport(); return
      case 'library': setTab('library'); setQ(''); return
      case 'manual_create':
        if (title) setAssistantManualTitle(title)
        else { setQ(''); requestAnimationFrame(() => searchRef.current?.focus()) }
        return
      case 'theme': requestAnimationFrame(() => themeButton.current?.focus()); return
      case 'doctor': setAssistantAudit(undefined); setDoctorOpen(true); return
      case 'trash': setAssistantTrash(undefined); setTrashOpen(true); return
      case 'history': case 'stats': setAssistantHistoryTarget({ review: feature === 'stats' }); setHistoryOpen(true); return
      case 'move_send': setMoveStart('export'); return
      case 'pair': setAssistantDataOperation(undefined); setAssistantDataTarget('sync'); openSettings('data'); return
      case 'move_receive': setMoveStart('receive'); return
      case 'shortcuts': openSettings('shortcuts'); return
      case 'assistant_settings': openSettings('assistant'); return
      case 'import_settings': case 'backup': case 'export': case 'sync': case 'refresh': case 'settings':
        setAssistantDataTarget(feature === 'backup' || feature === 'export' ? 'backup' : feature === 'refresh' || feature === 'sync' ? feature : feature === 'import_settings' ? 'import' : undefined)
        openSettings('data'); return
    }
  }

  return <AskContext.Provider value={showAssistant}>
    {switches.messages && <AssistantSubscriptionsMonitor rows={rows} />}
    <div className={`assistant-host${dock ? ' has-dock' : ''}`} data-layout={layout}>
    {entryView === 'bangumi'  ? <BangumiPage onBack={() => selectEntry('home')} /> :
    <div
      className={`app${weekly ? ' weekly-app' : `${wide ? ' split-layout' : ''}${selectMode ? ' selecting' : ''}`}`}
    >
      {weekly ? (
        <WeeklyCalendar
          onAsk={scope => showAssistant(scope)}
          rows={rows}
          requestedDate={assistantCalendarDate}
          requestedPanel={assistantWeeklyTarget}
          onPanelHandled={seed => setAssistantWeeklyTarget(current => current?.seed === seed ? undefined : current)}
          loading={!works || !seasons}
          onSelectEntry={selectEntry}
          onOpen={(row) => openWork(row.work.id, row.season.id)}
          onAdvance={(row) => commit(row, 1)}
          onCollect={(item) => {
            setCollectError(null)
            setCollectionPreview({ items: [item], initialKey: itemKey(item), series: false })
          }}
          onNotice={(message) => setToast({ message, logId: null })}
        />
      ) : <>
      <div className="library-pane">
      <div className="library-scroll" ref={libraryScrollRef}>
      {dbError && (
        <div className="db-error" role="alert">
          <b>本地数据库读不出来</b>
          <span>{dbError}</span>
          <i>先别录入新数据，点「设置 → 数据」导出一份备份。</i>
          <button onClick={clearLiveError}>知道了</button>
        </div>
      )}
      <div className="topbar">
        <EntryTabs
          activeKey="home"
          onSelect={selectEntry}
        />
        <div className="stats">
          <span>在追 <b key={counts.watching}>{counts.watching}</b></span>
          <i className="split" aria-hidden="true" />
          <button className="head-link" aria-pressed={selectMode} onClick={() => {
            if (selectMode) { endSelection(); return }
            pickAnchor.current = null
            setSelectMode(true)
            // 墙上没有勾选框：点了「选择」就切回列表，别让人对着一屏封面找勾
            if (view === 'wall') setView('list')
          }}>
            {selectMode ? '取消' : '选择'}
          </button>
          {/* 导入、数据都收进了这一枚里，窄屏顶栏不再挤三个入口 */}
          <button className="head-link" onClick={() => openSettings('shortcuts')} title={`设置：快捷键、数据、导入（${shortcutLabel('help')}）`}>设置</button>
          {(wide || fullscreen) && document.fullscreenEnabled && (
            <button className="head-link" onClick={() => void toggleFullscreen()}>
              {fullscreen ? '退出全屏' : '进入全屏'}
            </button>
          )}
          <button
            ref={themeButton}
            className="theme-btn"
            onClick={cycle}
            title={`主题：${THEME_LABEL[mode]}`}
            aria-label={`主题：${THEME_LABEL[mode]}，点击切换`}
          >
            {THEME_ICON[mode]}
          </button>
        </div>

        <div className="searchwrap">
          <input
            ref={searchRef}
            className="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={
              tab === 'library'
                ? '搜全库，不分状态'
                : '搜番名，例如「葬送的芙莉莲」'
            }
            enterKeyHint="search"
            onFocus={() => setSearchFocus(true)}
            onBlur={() => setSearchFocus(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && q.trim()) remember(q)
            }}
          />
          {q && (
            <button className="search-clear" onClick={() => setQ('')} aria-label="清空">×</button>
          )}
          {searchFocus && !q && history.length > 0 && (
            <div className="suggest hist">
              <div className="hist-head">
                <span>最近搜过</span>
                <button
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setHistory(clearHistory())}
                >
                  清空
                </button>
              </div>
              <div className="hist-chips">
                {history.map((h) => (
                  <button
                    key={h}
                    className="hist-chip"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setQ(h)}
                  >
                    {h}
                  </button>
                ))}
              </div>
            </div>
          )}
          {searching && !suggestHidden && (
            <div className="suggest">
              {/*
               * 库内结果放最上面。
               *
               * 搜索本来就是「我库里有没有这部」和「要不要收录新的」两件事，
               * 以前只做后者：浮层盖住列表，库内匹配全被挡住。
               * 这里给一条明确的路——看到就点，直接进详情。
               */}
              {visible.length > 0 && (
                <div className="suggest-lib">
                  <div className="suggest-lib-head">
                    <span>库内找到 {visible.length} 部</span>
                    {visible.length > 2 && (
                      <button className="suggest-lib-more" onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setSuggestHidden(true)}>
                        看下面的列表 ↓
                      </button>
                    )}
                  </div>
                  {/*
                   * 只列 2 条。
                   *
                   * 这是浮层，最多 320px，而下面每张外部候选卡片就要 60px。
                   * 库内列 3 条时实测占掉 130px（四成高度），候选只剩一条半——
                   * 搜索的主用途是「找到并收录」，库内只是顺手确认，
                   * 所以宁可少列一条，也别把候选挤出视野。
                   */}
                  {visible.slice(0, 2).map((r) => (
                    <button
                      key={r.season.id}
                      className="suggest-lib-row"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setQ('')
                        openWork(r.work.id, r.season.id)
                      }}
                    >
                      <span className="suggest-lib-title">{r.work.title}</span>
                      <span className="suggest-lib-meta">
                        {r.multi ? r.season.label : STATUS_LABEL[r.season.status]}
                        {r.season.totalEps ? ` · ${r.season.watchedEps}/${r.season.totalEps}` : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {allRemote.length > 0 && (remoteLoading || bgmTrying || iqTrying || qqTrying) && (
                <div className="suggest-hint" role="status">已显示部分结果，仍在检索…</div>
              )}
              {remoteLoading && !allRemote.length && (
                <div className="suggest-hint">正在 B 站搜索…</div>
              )}
              {!remoteLoading && remoteUsed && remoteUsed !== q.trim() && (
                <div className="suggest-hint">
                  原名搜不到，已按「{remoteUsed}」放宽
                </div>
              )}
              {bgmTrying && !allRemote.length && <div className="suggest-hint">正在 Bangumi 搜索…</div>}
              {iqTrying && !allRemote.length && <div className="suggest-hint">正在外站搜索…</div>}
              {qqTrying && !allRemote.length && <div className="suggest-hint">正在腾讯视频搜索…</div>}
              {!qqTrying && qqUsed && qqUsed !== q.trim() && <div className="suggest-hint">腾讯视频按「{qqUsed}」找到 {qqItems.length} 条</div>}
              {!bgmTrying && bgmUsed && bgmUsed !== q.trim() && (
                <div className="suggest-hint">Bangumi 按「{bgmUsed}」找到 {bgmItems.length} 条</div>
              )}
              {[
                { name: 'B 站', error: remoteError, cooldown: biliCooldown, retry: retryBili },
                { name: 'Bangumi', error: bgmError, cooldown: bgmCooldown, retry: retryBgm },
                { name: '外站', error: iqError, cooldown: iqCooldown, retry: retryIq },
                { name: '腾讯视频', error: qqError, cooldown: qqCooldown, retry: retryQq },
              ].filter((source) => source.cooldown || source.error).map((source) => (
                <div className="suggest-hint" key={source.name}>
                  {source.name}：{source.cooldown ? '暂时冷却，稍后自动重试' : source.error}
                  <button className="retry-btn" onClick={source.retry} aria-label={`立即重试 ${source.name}`}>立即重试</button>
                </div>
              ))}
              {remoteRows.map((row) => {
                if (row.kind === 'block') {
                  return (
                    <div key={`b-${itemKey(row.groups[0].items[0])}`} className="series-block">
                      {row.groups.map((g) => {
                        const collectableItems = seriesCollectionItems(g.items)
                        const allIn = collectableItems.every(inLibrary)
                        return (
                          <div className="series-head" key={itemKey(g.items[0])}>
                            <span className="series-add-name">「{g.key}」系列 · {g.items[0].site ?? sourceName(sourceOf(g.items[0]))}</span>
                            <button className="series-collect" disabled={allIn || collectBusy} onClick={() => {
                              setCollectError(null)
                              setCollectionPreview({ items: checkedItems(collectableItems), initialKey: '', series: true })
                            }}>
                              {allIn ? '已收齐' : '选择季度'}
                            </button>
                          </div>
                        )
                      })}
                      {row.entries.map((entry) => renderSearchEntry(entry, true))}
                    </div>
                  )
                }

                return renderSearchEntry(row.entry)
              })}
              {/* 自动都无果时才让手动兜底 */}
              {!exists && !remoteLoading && !bgmTrying && !iqTrying && !qqTrying && allRemote.length === 0 && (
                <button className="suggest-add" onClick={() => void handleCreate()}>
                  ＋ 手动添加「{q.trim()}」
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {cursorRow && view === 'list' && !anyOverlay && !selectMode && (
        <div className="kbd-hint">
          <b>
            {cursorRow.work.title}
            {cursorRow.multi && ` · ${cursorRow.season.label}`}
          </b>
          <i>{shortcutLabel('previous')}/{shortcutLabel('next')} 换行 · {shortcutLabel('increment')}/{shortcutLabel('decrement')} 记集 · {shortcutLabel('open')} 打开 · {shortcutLabel('help')} 快捷键</i>
        </div>
      )}

      <div className="list">
        {rows.length > 0 && (
        <div className="listtools">
          <div className="lt-scroll">
          <div className="lt-group">
            {SORT_ORDER.map((k) => (
              <button
                key={k}
                className={`lt-chip${sortKey === k ? ' on' : ''}`}
                onClick={() => setSortKey(k)}
              >
                {SORT_LABEL[k]}
              </button>
            ))}
          </div>
          <i className="lt-sep" aria-hidden="true" />
          <div className="lt-group">
            <button
              className={`lt-chip${typeFilter === 'all' ? ' on' : ''}`}
              onClick={() => setTypeFilter('all')}
            >
              全部
            </button>
            {TYPE_ORDER.map((t) => (
              <button
                key={t}
                className={`lt-chip${typeFilter === t ? ' on' : ''}`}
                onClick={() => setTypeFilter(t)}
              >
                {TYPE_LABEL[t]}
              </button>
            ))}
          </div>
          </div>
          <button
            className="lt-view"
            onClick={() => setView(view === 'list' ? 'wall' : 'list')}
            aria-label={view === 'list' ? '切换到封面墙' : '切换到列表'}
            title={view === 'list' ? '封面墙' : '列表'}
          >
            {view === 'list' ? '▦' : '☰'}
          </button>
        </div>
        )}

        {tab === 'library' && !searching && (
          <div className="libhead">
            <span>
              全库 · {(works ?? []).length} 部作品 · {rows.length} 个季度
            </span>
            <button className="libhead-trash" onClick={() => setTrashOpen(true)}>
              回收站{trashCount > 0 && <b>{trashCount}</b>}
            </button>
          </div>
        )}

        {/*
         * 产地筛选只放在「全库」这一页，不塞进上面的工具行。
         *
         * 工具行已经有 10 个 chip（排序 4 + 类型 6），横向只能显示 364px，
         * 再挂 5 个产地，实测 scrollWidth 773px——「国产」「日本」全在屏幕外，
         * 做了跟没做一样。单独一行放得下，也正好对应「全库」这个浏览场景。
         */}
        {tab === 'library' && !searching && (
          <div className="regionbar" role="group" aria-label="按产地筛选">
            <button
              className={`rb-chip${regionFilter === 'all' ? ' on' : ''}`}
              onClick={() => setRegionFilter('all')}
            >
              全部 <b>{rows.length ? new Set(rows.map((r) => r.work.id)).size : 0}</b>
            </button>
            {(['cn', 'jp', 'other'] as const).map((r) => (
              <button
                key={r}
                className={`rb-chip${regionFilter === r ? ' on' : ''}${regionCounts[r] === 0 ? ' zero' : ''}`}
                onClick={() => setRegionFilter(r)}
              >
                {REGION_LABEL[r]} <b>{regionCounts[r]}</b>
              </button>
            ))}
            <button
              className={`rb-chip${regionFilter === 'none' ? ' on' : ''}${regionCounts.none === 0 ? ' zero' : ''}`}
              onClick={() => setRegionFilter('none')}
            >
              未标注 <b>{regionCounts.none}</b>
            </button>
            {autoRegion && (
              <span className="rb-auto" role="status">
                {autoRegion.phase === 'id' ? '正在补条目' : '正在归类'} {autoRegion.done}/{autoRegion.total || '…'}
              </span>
            )}
          </div>
        )}

        {tab === 'library' && !searching && emptyWorks.length > 0 && (
          <div className="empty-works">
            <div className="merge-bar">
              <span>有 {emptyWorks.length} 部作品没有季度</span>
              <span>删空的作品仍留在库里</span>
            </div>
            {emptyWorks.map((w) => (
              <div className={`season-row${doctorTarget?.workId === w.id ? ' doctor-located' : ''}`} key={w.id}
                data-doctor-work={w.id} tabIndex={doctorTarget?.workId === w.id ? -1 : undefined}>
                <span className="season-name">{w.title}</span>
                <div className="season-ops">
                  <button
                    className={`season-btn danger${confirmEmptyId === w.id ? ' armed' : ''}`}
                    onClick={async () => {
                      if (confirmEmptyId !== w.id) {
                        setConfirmEmptyId(w.id)
                        return
                      }
                      await softDeleteWork(w.id)
                      setConfirmEmptyId(null)
                      setToast({ message: `已把「${w.title}」移入回收站`, logId: null })
                    }}
                    aria-label={`删除空作品 ${w.title}`}
                  >
                    {confirmEmptyId === w.id ? '确认' : '删作品'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {!searching && dupSeries.length > 0 && (
          <div className="merge-bar">
            <span>有 {dupSeries.length} 组作品其实是同一个系列</span>
            <button onClick={handleMergeAll}>选着合并</button>
          </div>
        )}

        {searching && (
          <div className="grouphead">
            <span>
              {visible.length ? `找到 ${visible.length} 部` : '没有匹配'}
              {/* 搜索是跨分类的：不写清楚的话，在「在追」里搜出「看完」的条目会让人以为分错了组 */}
              {tab !== 'library' && ' · 全库（不限分类）'}
            </span>
          </div>
        )}

        {view === 'wall' && (
          <div className="wall">
            {grouped.map((g) => {
              const first = g.rows[0]
              const cover = first.season.coverUrl ?? g.work.coverUrl
              // 分母按季累加，连载番退到已播集数——和列表行同一套规则
              const wp = workProgress(g.rows.map((r) => progressBitsForSeason(r.season, g.work.type)))
              const { watched, denom, totalKnown } = wp
              // 剧场版按「看没看」：没填集数也应该是 0/100，而不是「算不出来」
              const percent = workPercent(wp, g.work.type)
              const movie = g.work.type === 'movie'
              const tileDone = movie ? percent === 100 : wp.done
              // 番外不算季：三季正片 + 两条番外，角标写「3 季」不是「5 季」
              const tileSeasons = seasonCountByWork.get(g.work.id) ?? 0
              const tileExtras = extraCountByWork.get(g.work.id) ?? 0

              return (
                <button
                  key={g.work.id}
                  className="tile"
                  aria-current={wide && openWorkId === g.work.id ? true : undefined}
                  onClick={() => {
                    openWork(g.work.id, first.season.id)
                  }}
                >
                  <span
                    className="tile-cover"
                    style={{ '--h': hueOf(g.work.coverSeed) } as CSSProperties}
                  >
                    {cover ? (
                      <img
                        src={coverSrc(cover, first.season.source, 240, 320) ?? undefined}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      initialOf(g.work.title)
                    )}
                    {tileDone ? (
                      <i className="tile-badge">完结</i>
                    ) : tileSeasons > 1 ? (
                      <i className="tile-badge">
                        {tileSeasons} 季{tileExtras ? ` +${tileExtras}` : ''}
                      </i>
                    ) : null}
                  </span>
                  <span className="tile-title">{g.work.title}</span>
                  <span className="tile-prog">
                    {movie ? Number(tileDone) : watched}
                    <i>
                      /{movie ? 1 : denom ?? '?'}
                      {!movie && totalKnown == null && denom != null ? '+' : ''}
                    </i>
                    {percent != null && (
                      <em>{tileDone ? '完成' : `${Math.round(percent)}%`}</em>
                    )}
                  </span>
                  {/* 轨道常驻：算不出百分比时留一条虚线空槽，别把整条进度条抽掉 */}
                  <span className={`tile-track${percent == null ? ' unknown' : ''}${tileDone ? ' done' : ''}`}>
                    <i style={{ width: percent != null ? `${percent}%` : '100%' }} />
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {view === 'list' && (
        <div
          className="rows-anim"
          key={tab}
          ref={listRef}
          {...swipePick}
          style={{ '--slide': slideDir } as CSSProperties}
        >
        {grouped.map((g) => {
          /*
           * 组头写的是「这一部作品有几季」，不是这一屏筛出几行。
           * 番外单独计数：它在同一组里，但不占季号——写成「5 季」等于把
           * 两条番外说成了第四、第五季，正是这次要修的那个错。
           */
          const mainCount = seasonCountByWork.get(g.work.id) ?? 0
          const extraCount = extraCountByWork.get(g.work.id) ?? 0
          const totalSeasons = mainCount + extraCount
          const countText =
            mainCount === 0
              ? `${extraCount} 条番外`
              : extraCount
                ? `${mainCount} 季 · ${extraCount} 条番外`
                : `${mainCount} 季`
          /** 有组头就按组排版（compact 季行），标题才不会在组头和行里各写一遍 */
          const grouped = g.rows.length > 1 || totalSeasons > 1
          const [head, ...rest] = g.rows
          // 只剩一季可见时「收起」没有可收的东西，按钮留着只会点了个寂寞
          const canFold = rest.length > 0
          /*
           * 多选时一律展开：收起的行还在 DOM 里但不占高度，
           * 这时候允许折叠的话「全选」会把看不见的行也勾进去。
           */
          const folded = canFold && !selectMode && collapsedIds.has(g.work.id)
          const renderRow = (r: SeasonRow) => (
            <Row
              key={r.season.id}
              row={r}
              compact={grouped}
              selectMode={selectMode}
              picked={pickedRows.has(r.season.id)}
              onPickToggle={pickRow}
              onOpen={openWork}
              onCommit={commit}
              cursor={cursorRow?.season.id === r.season.id}
              located={doctorTarget?.seasonId === r.season.id}
              current={wide && activeSeason?.id === r.season.id}
              stale={r.season.status === 'watching' && r.season.lastWatchedAt != null && r.season.lastWatchedAt < staleBefore}
              // 产地标签在所有分类下都显示：之前只给「全库」，在「在追」里完全看不出
              // 哪部是国漫，归类写进去了却像没生效。筛选只在全库，显示不该分页
              showRegion={regionFilter === 'all'}
            />
          )
          return (
            <div key={g.work.id} data-key={g.work.id} data-doctor-work={g.work.id}
              tabIndex={doctorTarget?.workId === g.work.id ? -1 : undefined}
              className={`sgroup${grouped ? ' multi' : ''}${doctorTarget?.workId !== g.work.id ? '' : doctorTarget.seasonId ? ' doctor-locating' : ' doctor-located'}`}>
              {grouped && (
                <div className="sgroup-head">
                  {canFold ? (
                    <button
                      className={`sgroup-fold${folded ? ' closed' : ''}`}
                      onClick={() => toggleCollapsed(g.work.id)}
                      aria-expanded={!folded}
                      aria-label={`${folded ? '展开' : '收起'} ${g.work.title}`}
                    >
                      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                        <path
                          d="M2 3.6 L5 6.4 L8 3.6"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  ) : (
                    <span className="sgroup-fold-gap" aria-hidden="true" />
                  )}
                  <button
                    className="sgroup-title"
                    onClick={() => setOvWorkId(g.work.id)}
                    aria-label={`打开「${g.work.title}」季度总览`}
                  >
                    <span className="sgroup-name">{g.work.title}</span>
                    <span className="sgroup-count">{countText}</span>
                  </button>
                  <button
                    className="sgroup-btn"
                    onClick={() => {
                      setConfirmGroupDelete(null)
                      setMenuWorkId(menuWorkId === g.work.id ? null : g.work.id)
                    }}
                    aria-label="这个系列的操作"
                  >
                    ⋯
                  </button>
                </div>
              )}

                {menuWorkId === g.work.id && (
                  <div className="sgroup-menu">
                    <button
                      onClick={async () => {
                        setMenuWorkId(null)
                        await handleRelinkPreview(g.work)
                      }}
                    >
                      刷新所有季的资料
                    </button>
                    <button
                      onClick={async () => {
                        setMenuWorkId(null)
                        await handleAppendSeries(g.work.id, g.work.title)
                      }}
                    >
                      补齐缺的季度
                    </button>
                    <button
                      onClick={() => {
                        setMenuWorkId(null)
                        handleMergeOne(g.work)
                      }}
                    >
                      合并同系列
                    </button>
                    <button
                      onClick={() => {
                        setMenuWorkId(null)
                        setEditWorkId(g.work.id)
                      }}
                    >
                      编辑资料
                    </button>
                    <button
                      onClick={() => {
                        setMenuWorkId(null)
                        setSeasonWorkId(g.work.id)
                      }}
                    >
                      管理季度
                    </button>
                    {/*
                     * 分组这一层的删除：整个系列（所有季）一起进回收站。
                     * 作品那一层（详情页）删的只是当前这一季，两边不能混。
                     */}
                    <button
                      className="danger"
                      onClick={async () => {
                        if (confirmGroupDelete !== g.work.id) {
                          setConfirmGroupDelete(g.work.id)
                          return
                        }
                        setConfirmGroupDelete(null)
                        setMenuWorkId(null)
                        await handleDelete(g.work)
                      }}
                    >
                      {confirmGroupDelete === g.work.id
                        ? `确认删除 · 全部 ${g.rows.length} 季`
                        : `删除这个系列（${g.rows.length} 季）`}
                    </button>
                  </div>
                )}
              {/* 第一季常驻：收起时它就是这一组的代表 */}
              {renderRow(head)}
              {rest.length > 0 && (
                /*
                 * 剩下的季放在可折叠的壳里。用 grid-template-rows 1fr → 0fr 做高度动画，
                 * 不用先量 scrollHeight；文字行数变了也不会算出错的高度。
                 */
                <div className={`sgroup-more${folded ? ' closed' : ''}`} inert={folded}>
                  <div className="sgroup-more-in">{rest.map(renderRow)}</div>
                </div>
              )}
            </div>
          )
        })}
        </div>
        )}

        {!searching && visible.length === 0 && (
          <div className="empty">
            {rows.length === 0 ? (
              <>
                <h2>三步开始</h2>
                <ol className="onb-steps">
                  <li>
                    <b>搜番名</b>
                    <span>在上面输入「葬送的芙莉莲」，从结果里点一条加进来。B 站没有的会自动去 Bangumi 找。</span>
                  </li>
                  <li>
                    <b>点 +1</b>
                    <span>看完一集点一下，按住可以连加；点错了点 − 退回来。</span>
                  </li>
                  <li>
                    <b>每周来看</b>
                    <span>「在追」可以按最近观看排序，置顶的钉在最上面。</span>
                  </li>
                </ol>
                <button
                  className="onb-go"
                  onClick={() => {
                    setQ('葬送的芙莉莲')
                    searchRef.current?.focus()
                  }}
                >
                  试试搜「葬送的芙莉莲」
                </button>
                {works?.length === 0 && seasons !== undefined && !dbError && !q.trim() &&
                  regionFilter === 'all' && typeFilter === 'all' && (
                  <button className="onb-go onb-restore" onClick={() => setMoveStart('receive')}>
                    从备份恢复
                  </button>
                )}
              </>
            ) : (
              <>
                <h2>
                  {regionFilter !== 'all'
                    ? `${regionFilter === 'none' ? '未标注产地' : REGION_LABEL[regionFilter]}的番一部都没有`
                    : typeFilter !== 'all'
                      ? `${TYPE_LABEL[typeFilter]}一部都没有`
                      : tab === 'library'
                        ? '全库是空的'
                        : `「${STATUS_LABEL[tab as Status]}」是空的`}
                </h2>
                <p>
                  {regionFilter !== 'all' && regionCounts.none > 0
                    ? `还有 ${regionCounts.none} 部没标注产地，去「设置 → 数据 → 检修 → 补全产地」跑一遍，才知道它们属不属于这里。`
                    : regionFilter !== 'all' || typeFilter !== 'all'
                      ? '点上面的「全部」看看。'
                      : '切到别的分类看看。'}
                </p>
              </>
            )}
          </div>
        )}
      </div>

      </div>

      <TabBar
        active={tab}
        counts={counts}
        libraryCount={(works ?? []).length}
        onChange={changeTab}
      />

      {selectMode && (
        <div className="pickbar" ref={pickbarRef}>
          <div className="pickbar-top">
            <span className="pickbar-count">
              已选 <b className={pickedSeasonIds.length ? undefined : 'zero'}>{pickedSeasonIds.length}</b>
              <i className="pickbar-total">/ 本页 {visible.length}</i>
            </span>
            <div className="pickbar-tools">
              {pickReturn ? <><button onClick={() => finishPicking(true)}>完成选择</button><button onClick={() => finishPicking(false)}>取消</button></> : pickedSeasonIds.length > 0 && <button onClick={() => showAssistant(selectionScope)}>问 AI</button>}
              {tab === 'library' && (
                <button disabled={pickedWorkIds.length < 2} onClick={() => setBatchMode('merge')}>合并作品</button>
              )}
              <button onClick={toggleSelectAll}>
                {allVisiblePicked ? '取消全选' : '全选'}
              </button>
              {!pickReturn && <button onClick={endSelection}>退出</button>}
            </div>
          </div>
          <div className="pickbar-hint">
            <span>Shift＋点击扩选 · {shortcutLabel('pick')} 勾选 · {shortcutLabel('selectAll')} 全选</span>
            <span>从封面勾选圈起手，上下滑动连续勾选</span>
          </div>
          <div className="pickbar-pills">
            <button disabled={!pickedSeasonIds.length} onClick={() => setBatchMode('status')}>状态</button>
            <button disabled={!pickedSeasonIds.length} onClick={() => setBatchMode('progress')}>进度</button>
            <button disabled={!pickedSeasonIds.length} onClick={() => setBatchMode('total')}>总集数</button>
            <button disabled={!pickedSeasonIds.length} onClick={() => setBatchMode('type')}>类型</button>
            <button disabled={!pickedWorkIds.length} onClick={() => setBatchMode('region')}>产地</button>
            <button
              className="danger"
              disabled={!pickedSeasonIds.length}
              onClick={() => setBatchMode('delete')}
            >
              删除
            </button>
          </div>
        </div>
      )}

      </div>

      {wide && (
        <aside className="split-detail" aria-label="作品详情">
          {detail || <p className="split-empty">从左侧选择一部作品，在这里查看和记录进度。</p>}
        </aside>
      )}
      </>}

      <Presence open={!!batchMode}>
        {batchMode && (
          <BatchSheet
            mode={batchMode}
            count={pickedSeasonIds.length}
            initialChange={assistantBatchValue}
            targets={visible.filter(row => pickedRows.has(row.season.id)).map(row => `${row.work.title} · ${displayLabel(row.season)}`)}
            workCount={pickedWorkIds.length}
            seasonTotal={pickedSeasonTotal}
            onClose={() => setBatchMode(null)}
            onStatus={runBatchStatus}
            onProgress={runBatchProgress}
            onTotal={runBatchTotal}
            onType={runBatchType}
            onRegion={runBatchRegion}
            mergePrimary={libPrimary}
            mergeWorks={batchMode === 'merge' ? (works ?? []).filter((w) => pickedWorkIds.includes(w.id)) : []}
            onMergePrimary={setLibPrimaryChoice}
            onMerge={handleLibMerge}
            onDelete={runBatchDelete}
          />
        )}
      </Presence>
      <ImportJobPill job={importJob} />
      <Toast toast={toast} onUndo={handleUndo} onClose={() => setToast(null)} />

      {collectionPreview && (
        <CollectionPreview {...collectionPreview} libraryMatch={libraryMatch} inLibrary={inLibrary} busy={collectBusy} error={collectError}
          onClose={() => { if (!collecting.current) setCollectionPreview(null) }}
          onConfirm={confirmCollection} />
      )}

      {(!wide || weekly) && <Presence open={!!detail}>{detail}</Presence>}

      <Presence open={!!editWorkId}>
        {editWorkId && (() => {
          const w = (works ?? []).find((x) => x.id === editWorkId)
          if (!w) return null
          return (
            <EditSheet
              work={w}
              onClose={() => setEditWorkId(null)}
              onSave={async (patch: WorkInfoPatch) => {
                await updateWorkInfo(w.id, patch)
                setEditWorkId(null)
                setToast({ message: `资料已更新 · ${patch.title ?? w.title}`, logId: null })
              }}
            />
          )
        })()}
      </Presence>

      <Presence open={!!seasonWorkId}>
        {seasonWorkId && (() => {
          const w = (works ?? []).find((x) => x.id === seasonWorkId)
          if (!w) return null
          return (
            <SeasonSheet
              workId={w.id}
              title={w.title}
              initialTarget={assistantSeasonTarget}
              onClose={() => { setSeasonWorkId(null); setAssistantSeasonTarget(undefined) }}
              onToast={(message) => setToast({ message, logId: null })}
            />
          )
        })()}
      </Presence>

      <Presence open={trashOpen}>
        {trashOpen && (
          <TrashSheet
            requested={assistantTrash}
            onClose={() => { setTrashOpen(false); setAssistantTrash(undefined) }}
            onToast={(message) => setToast({ message, logId: null })}
          />
        )}
      </Presence>

      <Presence open={!!ovWorkId}>
        {ovWorkId && (() => {
          const w = (works ?? []).find((x) => x.id === ovWorkId)
          if (!w) return null
          // 全部季（不受当前分类、筛选、搜索影响），否则在「在追」里打开就只剩在追那几季
          const all = rows.filter((r) => r.work.id === ovWorkId)
          return (
            <SeasonOverview
              work={w}
              rows={all}
              onClose={() => setOvWorkId(null)}
              onOpenSeason={(seasonId) => {
                setOvWorkId(null)
                openWork(w.id, seasonId)
              }}
              onSetProgress={(row, ep) => {
                setOvWorkId(null)
                commit(row, ep, true)
              }}
            />
          )
        })()}
      </Presence>

      <Presence open={historyOpen}>
        {historyOpen && (
          <HistorySheet
            initialSeasonId={assistantHistoryTarget?.seasonId}
            initialReview={assistantHistoryTarget?.review}
            onClose={() => { setHistoryOpen(false); setAssistantHistoryTarget(undefined) }}
            onToast={(message) => setToast({ message, logId: null })}
            onOpenSeason={(seasonId) => {
              const s = seasons?.find((x) => x.id === seasonId)
              if (!s) return
              setHistoryOpen(false)
              openWork(s.workId, s.id)
            }}
          />
        )}
      </Presence>

      <Presence open={!!review}>
        {review && (
          <ReviewSheet
            plan={review}
            busy={reviewBusy}
            onClose={() => setReview(null)}
            onConfirm={confirmReview}
          />
        )}
      </Presence>

      <Presence open={doctorOpen}>
        {doctorOpen && (
          <DoctorSheet
            requestedIssue={assistantAudit}
            onClose={() => { setDoctorOpen(false); setAssistantAudit(undefined) }}
            onToast={(message) => setToast({ message, logId: null })}
            onLocate={locateIssue}
          />
        )}
      </Presence>

      {/*
       * 逐条确认面板。补季、合并同系列、体检里各类「修」都走它——
       * 清单没确认之前一条都不写库。挂在上面那个 Presence 里，退场也有动画。
       */}

      {/*
       * 设置：快捷键 / 数据 / 导入 三页。
       * 数据页里那些「去检修」「看记录」按下去就关掉设置、开对应的独立面板——
       * 检修、观看记录各自还有自己的确认清单，留作独立层比塞进 tab 更清楚。
       */}
      {settingsOpen && (
        <SettingsSheet
          rows={rows}
          onOpenCalendar={date=>{returnFromSettings.current=false;setAssistantCalendarDate({date,request:Date.now()});setAssistantOpen(false);selectEntry('weekly')}}
          tab={settingsTab}
          dataSection={assistantDataTarget}
          dataOperation={assistantDataOperation}
          requestedShortcut={assistantShortcut}
          onTabChange={setSettingsTab}
          onClose={() => { setAssistantDataTarget(undefined); setAssistantDataOperation(undefined); setAssistantShortcut(undefined); closeSettings() }}
          shortcuts={shortcuts}
          onShortcutsChange={changeShortcuts}
          onToast={(message) => setToast({ message, logId: null })}
          onOpenMove={setMoveStart}
          onOpenDoctor={() => {
            setSettingsOpen(false)
            setDoctorOpen(true)
          }}
          onOpenHistory={() => {
            setSettingsOpen(false)
            setHistoryOpen(true)
          }}
          onReviewRegion={(suggestions) => {
            const plan = planRegionReview(suggestions)
            if (plan) {
              setSettingsOpen(false)
              setReview(plan)
            }
          }}
          importKey={importSession}
          importWriting={importWriting}
          onSubmitImport={startImport}
          onImportDone={(seasons, works) => {
            setSettingsOpen(false)
            setToast({ message: `导入完成 · ${works} 部作品 / ${seasons} 条记录`, logId: null })
          }}
          inLibrary={inLibrary}
        />
      )}

      {moveStart && (
        <MoveWizard start={moveStart} onClose={() => setMoveStart(null)} onOpenLibrary={(target) => {
          setMoveStart(null)
          setSettingsOpen(false)
          setEntryView('home')
          setQ('')
          setRegionFilter('all')
          setTypeFilter('all')
          changeTab('library')
          if (target) openWork(target.workId, target.seasonId)
        }} />
      )}
      {dragOver && !settingsOpen && !moveStart && (
        <div className="drop-hint">松手导入番名列表</div>
      )}
    </div>}
    {assistantManualTitle && <dialog ref={assistantManualDialog} aria-labelledby="assistant-manual-title" className="merge-confirm" style={{ position: 'fixed', inset: '0', margin: 'auto' }}
        onCancel={event => { event.preventDefault(); if (!assistantManualBusy) setAssistantManualTitle(undefined) }}>
        <h3 id="assistant-manual-title">手动添加作品</h3>
        <p>《{assistantManualTitle}》 · 加入想看</p>
        <p className="merge-confirm-hint">复用番账的同名检查；不会覆盖已有条目或观看进度。</p>
        <div className="data-actions">
          <button type="button" className="data-btn" autoFocus disabled={assistantManualBusy} onClick={() => setAssistantManualTitle(undefined)}>取消</button>
          <button type="button" className="data-btn primary" disabled={assistantManualBusy} onClick={async () => {
            setAssistantManualBusy(true)
            try { await handleCreate(assistantManualTitle); setAssistantManualTitle(undefined) }
            catch (error) { setToast({ message: error instanceof Error ? error.message : '手动添加失败', logId: null }) }
            finally { setAssistantManualBusy(false) }
          }}>确认手动添加</button>
        </div>
    </dialog>}
    </div>
    {assistantEntry && <AssistantPanel switches={switches} open={assistantOpen} entry={assistantEntry} layout={layout} workCount={works?.length ?? 0}
      scopes={[allScope,...(entryView === 'home' ? [listScope,...(selectMode ? [selectionScope] : []),...(seasonScope ? [seasonScope] : [])] : []),...(assistantEntry.scope ? [assistantEntry.scope] : [])]}
      pageScope={pageScope} onPick={entryView === 'home' && !assistantEntry.modal ? () => {
        setPickReturn({selected:pickedRows,mode:selectMode,view}); setAssistantOpen(false); setSelectMode(true); setView('list')
      } : undefined} rows={rows} onProgressSaved={scheduleProgressCompletion}
      onClose={() => setAssistantOpen(false)}
      onOpenDestination={openAssistantDestination}
      onOpenSettings={() => { returnFromSettings.current = true; setAssistantOpen(false); if (entryView === 'bangumi') selectEntry('home'); openSettings('assistant') }}
      onOpenWork={(row) => { setAssistantOpen(false); selectEntry('home'); openWork(row.work.id, row.season.id) }}
      onSearch={(title) => { setAssistantOpen(false); selectEntry('home'); setQ(title); setSuggestHidden(false) }}
      onOpenCalendar={(date) => { setAssistantCalendarDate({ date, request: Date.now() }); setAssistantOpen(false); selectEntry('weekly') }}
    />}
  </AskContext.Provider>
}
