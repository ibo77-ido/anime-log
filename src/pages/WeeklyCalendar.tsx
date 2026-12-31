import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Dices, ListVideo, Search, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import CandidateCover from '@/components/CandidateCover'
import { calendarScope, dayAgenda, readWeekPlans, validPlanDay, weekTargets, type AgendaItem } from '@/lib/r7Week'
import { useLive } from '@/lib/useLive'
import { categories, type Category, type LocalKey } from '@/lib/r7'
import { mediaLabels, positionLabel, type ShelfRecord } from '@/lib/mediaShelf'
import { setAiringWeekday } from '@/lib/seasonSchedule'
import { DOMESTIC_SOURCES, SCHEDULE_NAMES, useBiliCompletionChecks, useDomesticSchedule, useYoukuShowIds, type ScheduleSource } from '@/lib/domesticSchedule'
import { seasonProgressType } from '@/lib/runstate'
import { readCalendarCache, writeCalendarCache } from '@/lib/bgmCache'
import { fetchBgmCalendarSnapshot, type BgmCalendarDay } from '@/lib/bgmDiscover'
import { searchableNames } from '@/lib/libraryIdentity'
import { bangumiSubjectUrl, primarySourceKey, slotOf } from '@/lib/source'
import { readList, writeList, writePref } from '@/lib/prefs'
import { solidChars } from '@/lib/text'
import { BILI_TIMELINE_CACHE, BiliTimelineUnavailable, beijingDate, dateInWeek, fetchBiliTimeline, readBiliTimeline, scheduleOwners, scheduleStatus, shiftDate, weekdayOf, type ScheduleEntry } from '@/lib/updateCalendar'
import { automaticWeekday, calendarIndex, calendarPosition, calendarProgress, isWeekday, WEEKDAYS, WEEKDAY_NAMES } from '@/lib/weeklyCalendar'
import type { BiliItem, SeasonRow, Weekday } from '@/types'
import { createScheduleView, domesticCoverage, scheduleRowName as rowName } from '@/lib/scheduleView'
import WatchPlanner from '@/components/WatchPlanner'
import MediaLaunch from '@/components/MediaLaunch'
import { calendarLaunch } from '@/lib/mediaLaunch'
import { displayLabel } from '@/lib/series'
import './weeklyCalendar.css'
import './r7Week.css'

import type { QueueOp } from '../../shared/assistant-app-actions.mjs'

interface Props {
  onAsk: (scope:import('@/lib/assistantContext').PageScope) => void
  rows: SeasonRow[]
  requestedDate?: { date?: string; request: number }
  onPanelHandled?: (seed: number) => void
  requestedPanel?: { page: 'month_plan' | 'draw' | 'draw_one' | 'popular' | 'picker'; seasonId?: string; operation?: QueueOp; seed: number }
  loading: boolean
  onSelectEntry?: (key: string) => void
  shelf?: ShelfRecord[]
  onOpenTarget?: (id: LocalKey) => void
  onPlan?: (id: LocalKey, day?: string) => void
  onOpen: (row: SeasonRow) => void
  onAdvance: (row: SeasonRow) => Promise<void>
  onNotice: (message: string) => void
  onCollect: (item: BiliItem) => void
}

const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', timeZone: 'UTC' })
function mayBeAiring({ season, work }: SeasonRow): boolean {
  const { airedEps, totalEps } = season
  return seasonProgressType(work.type, season) !== 'movie' && airedEps != null &&
    (totalEps == null ? airedEps > 0 : airedEps < totalEps)
}

const weekdayLabel = (day: Weekday) => WEEKDAY_NAMES[day - 1]
const rangeDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', timeZone: 'UTC' })

const checkedTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })
const calendarDate = (date: string) => new Date(`${date}T12:00:00Z`)

// 部分平台在集号后拼接分集标题。列表只显示集号，完整原文保留在详情里。
function episodeLabel(episode?: string) {
  if (typeof episode !== 'string') return
  const value = episode.trim()
  return value.match(/^(?:更新至\s*)?(?:第\s*)?\d+(?:\.\d+)?(?:\s*[-~至、]\s*\d+)?\s*[集话期]/)?.[0]
    ?? value.match(/^(?:EP\.?|SP|OVA|PV)\s*\d+|^\d+$/i)?.[0]
}

function timeOf(entry: ScheduleEntry) {
  return entry.bili?.delayed ? null : entry.bili?.time ?? entry.domestic?.time ?? null
}

function timeOfFirst(item: AgendaItem) {
  return item.entries.length ? timeOf(item.entries[0]) : null
}

function datedEntry(entry: ScheduleEntry) {
  return !!(entry.bili || entry.domestic?.date || entry.notice || entry.local)
}

export default function WeeklyCalendar({ onAsk, rows, requestedDate, requestedPanel, onPanelHandled, loading, shelf, onOpenTarget, onPlan, onOpen, onAdvance, onNotice, onCollect }: Props) {
  const [selectedCategory, setCategory] = useState<Category>('all')
  const [picksOpen, showPicks] = useState(false)
  const [filterOpen, showFilter] = useState(false)
  const [planRetry, setPlanRetry] = useState(0)
  const handledDate = useRef<number | undefined>(undefined)
  const [now, setNow] = useState(Date.now)
  const [view, setView] = useState<'mine' | 'plans' | 'platform'>('mine')
  const [scope, setScope] = useState<'library' | 'picked'>('library')
  const [source, setSource] = useState<ScheduleSource>('all')
  const [picked, setPicked] = useState(() => readList('anime-log-calendar-picked'))
  const [draft, setDraft] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [timeline, setTimeline] = useState(readBiliTimeline)
  const [biliStatus, setBiliStatus] = useState<'loading' | 'ready' | 'stale' | 'unavailable'>('loading')
  const [biliError, setBiliError] = useState('')
  const [selectedEntry, setSelectedEntry] = useState<ScheduleEntry | null>(null)
  const pickerDialog = useRef<HTMLDialogElement>(null)
  const handledPanel = useRef<number | undefined>(undefined)
  const entryDialog = useRef<HTMLDialogElement>(null)
  const [chosenDate, setChosenDate] = useState<string | null>(null)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [days, setDays] = useState<BgmCalendarDay[]>([])
  const [calendarFetchedAt, setCalendarFetchedAt] = useState<number | null>(null)
  const [calendarStatus, setCalendarStatus] = useState<'loading' | 'ready' | 'stale' | 'unavailable'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [showUnscheduled, setShowUnscheduled] = useState<boolean | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const recordingLocks = useRef(new Set<string>())
  const [recording, setRecording] = useState<string[]>([])
  const aheadDialog = useRef<HTMLDialogElement>(null)
  const scheduleDialog = useRef<HTMLDialogElement>(null)
  const cardNodes = useRef(new Map<string, HTMLElement>())
  const requestedCard = useRef<string | null>(null)
  const dateToday = beijingDate(now)
  const todayAt = Date.parse(`${dateToday}T00:00:00+08:00`)
  const today = weekdayOf(dateToday)
  const date = chosenDate ?? dateToday
  const day = weekdayOf(date)
  const currentWeek = dateInWeek(dateToday, 1)
  const visibleWeek = dateInWeek(date, 1)
  const thisWeek = visibleWeek === currentWeek
  const weekDate = (weekday: Weekday) => calendarDate(dateInWeek(date, weekday))
  const [online, setOnline] = useState(() => navigator.onLine !== false)
  useEffect(() => {
    const check = () => setOnline(navigator.onLine !== false)
    check()
    window.addEventListener('online', check)
    window.addEventListener('offline', check)
    return () => {
      window.removeEventListener('online', check)
      window.removeEventListener('offline', check)
    }
  }, [])
  const domestic = useDomesticSchedule(attempt, dateToday, online)
  const identityRevision = useYoukuShowIds(rows, attempt, online)
  const domesticEvents = useMemo(() => DOMESTIC_SOURCES.flatMap((platform) => domestic[platform].data?.items ?? []), [domestic])

  useEffect(() => {
    if (!requestedDate || handledDate.current === requestedDate.request) return
    handledDate.current = requestedDate.request
    // 从计划编辑器或助手带日期进入时，不能让先前的手选范围或平台页遮住目标。
    showPicks(false)
    showFilter(false)
    setView('mine')
    setScope('library')
    setCategory('all')
    setChosenDate(requestedDate.date && validPlanDay(requestedDate.date) ? requestedDate.date : null)
  }, [requestedDate])
  useEffect(() => {
    if (requestedPanel?.page !== 'picker' || handledPanel.current === requestedPanel.seed || loading) return
    handledPanel.current = requestedPanel.seed
    onPanelHandled?.(requestedPanel.seed)
    const target = rows.find(row => row.season.id === requestedPanel.seasonId)
    if (requestedPanel.seasonId && !target) { onNotice('目标季度已不在番库，手动追更未更改'); return }
    showFilter(true)
    setView('mine')
    setScope('picked')
    setCategory('all')
    const current = readList('anime-log-calendar-picked')
    const wanted = target && requestedPanel.operation === 'calendar_add' ? [...new Set([...current, target.season.id])] :
      target && requestedPanel.operation === 'calendar_remove' ? current.filter(id => id !== target.season.id) : current
    setDraft(wanted)
    setQuery(target?.work.title ?? '')
    if (!pickerDialog.current?.open) pickerDialog.current?.showModal()
  }, [requestedPanel, loading, rows, onNotice, onPanelHandled])

  useEffect(() => {
    const refreshToday = () => setNow(Date.now())
    const timer = window.setInterval(refreshToday, 60_000)
    const refresh = window.setInterval(() => {
      if (document.visibilityState === 'visible') setAttempt((value) => value + 1)
    }, 5 * 60_000)
    window.addEventListener('focus', refreshToday)
    return () => {
      window.clearInterval(timer)
      window.clearInterval(refresh)
      window.removeEventListener('focus', refreshToday)
    }
  }, [])

  useEffect(() => {
    const request = new AbortController()
    const load = async () => {
      const cache = await readCalendarCache()
      if (request.signal.aborted) return
      const cached = cache?.days ?? []
      if (cached.length) {
        setDays(cached)
        setCalendarFetchedAt(cache?.sourceFetchedAt ?? null)
      }
      if (!online) {
        setCalendarStatus(cached.length ? 'stale' : 'unavailable')
        return
      }
      if (cache?.fresh && cached.length && attempt === 0) {
        setCalendarStatus('ready')
        return
      }
      setCalendarStatus(cached.length ? 'stale' : 'loading')
      try {
        const latest = await fetchBgmCalendarSnapshot(request.signal)
        if (request.signal.aborted) return
        if (!latest.days.some((entry) => isWeekday(entry.id))) throw new Error('没有可用的排期数据')
        setDays(latest.days)
        setCalendarFetchedAt(latest.fetchedAt)
        setCalendarStatus('ready')
        void writeCalendarCache(latest.days, latest.fetchedAt)
      } catch {
        if (!request.signal.aborted) setCalendarStatus(cached.length ? 'stale' : 'unavailable')
      }
    }
    void load().catch(() => { if (!request.signal.aborted) setCalendarStatus('unavailable') })
    return () => request.abort()
  }, [attempt, dateToday, online])

  useEffect(() => {
    const request = new AbortController()
    const cached = readBiliTimeline()
    if (!online) {
      setBiliStatus(cached ? 'stale' : 'unavailable')
      setBiliError('当前离线，联网后自动更新')
      return
    }
    setBiliStatus(cached ? 'stale' : 'loading')
    setBiliError('')
    fetchBiliTimeline(request.signal).then((latest) => {
      if (request.signal.aborted) return
      setTimeline(latest)
      setBiliStatus(latest.stale ? 'stale' : 'ready')
      writePref(BILI_TIMELINE_CACHE, JSON.stringify(latest))
    }).catch((error) => {
      if (request.signal.aborted) return
      setBiliStatus(cached ? 'stale' : 'unavailable')
      setBiliError(error instanceof BiliTimelineUnavailable ? error.message : '')
    })
    return () => request.abort()
  }, [attempt, dateToday, online])

  const index = useMemo(() => calendarIndex(days), [days])
  const owners = useMemo(() => scheduleOwners(rows), [rows, identityRevision])
  const cards = useMemo(() => rows.map((row) => ({
    row,
    weekday: row.season.airingWeekday ?? automaticWeekday(row.season, index),
    ...calendarProgress(row),
  })).sort(({ row: a }, { row: b }) => a.work.title.localeCompare(b.work.title, 'zh-CN') || a.season.order - b.season.order), [rows, index])
  const announcements = useMemo(() => DOMESTIC_SOURCES.flatMap((platform) => domestic[platform].data?.notices ?? []), [domestic])
  const { confirmed, notices, entriesFor } = useMemo(() => createScheduleView({
    rows, now, timeline, days, owners, domesticEvents, announcements,
  }), [rows, now, timeline, days, owners, domesticEvents, announcements])
  const includes = (row: SeasonRow) => scope === 'library' || picked.includes(row.season.id)
  const pickedOnly = view === 'mine' && scope === 'picked' ? picked : undefined
  const showPlans = view !== 'platform'
  const category = showPlans && shelf && !pickedOnly ? selectedCategory : 'all'
  const mineUpdates = view === 'mine' && (category === 'all' || category === 'anime')
  const targets = useMemo(() => weekTargets(rows, shelf, category, pickedOnly), [rows, shelf, category, pickedOnly])
  const planData = useLive(async () => {
    try { return { targets, ...await readWeekPlans(visibleWeek, targets) } }
    catch { return null }
  }, [visibleWeek, targets, planRetry])
  // useLive 在订阅切换时保留上个结果。切周或关闭试用时不能沿用上个范围的计划。
  const planWeek = planData?.start === visibleWeek && planData.targets === targets ? planData : undefined
  const coverageDates = [dateToday, ...timeline?.dates ?? [], ...DOMESTIC_SOURCES.flatMap((platform) => domestic[platform].data?.dates ?? []),
    ...announcements.flatMap(({ nextDate }) => nextDate ? [nextDate] : [])].sort()
  const useCoverage = mineUpdates || view === 'platform'
  const weekEnd = shiftDate(visibleWeek, 6)
  const canGoBack = (useCoverage && coverageDates[0] < visibleWeek) || dateToday < visibleWeek || (showPlans && !!planWeek?.before)
  const canGoForward = (useCoverage && coverageDates.at(-1)! > weekEnd) || dateToday > weekEnd || (showPlans && !!planWeek?.after)
  const personalToday = [...new Set(entriesFor(dateToday, 'all', true).flatMap(({ row }) => row ? [row.season.id] : []))]
  const libraryWeek = WEEKDAYS.map((weekday) => entriesFor(dateInWeek(date, weekday), 'all', true))
  const week = WEEKDAYS.map(weekday => {
    const dayKey = dateInWeek(date, weekday)
    const entries = view === 'platform' ? entriesFor(dayKey, source, false) : libraryWeek[weekday - 1]
    return dayAgenda(dayKey, entries, planWeek?.plans ?? [], targets, view)
  })
  const scheduled = week[day - 1]
  // 日期统计的是按目标归并后的事项，不是更新集数；私人计划也不等于平台排期。
  const agendaLabel = view === 'plans' ? '计划' : view === 'platform' ? '排期' : '日程'
  const { count: askCount, ...askScope } = calendarScope(scheduled)
  const askDay = () => {
    if (!askCount) return
    const context = view === 'platform' ? '平台 · ' + SCHEDULE_NAMES[source]
      : (view === 'plans' ? '我的计划' : scope === 'picked' ? '手动追更' : '我的周历') + ' · ' + categories[category]
    onAsk({ kind: 'calendar', date, label: date + ' · ' + context + ' · ' + askCount + ' 项动画', ...askScope })
  }
  const showBili = view === 'platform' && (source === 'all' || source === 'bili')
  const showBgm = mineUpdates || (view === 'platform' && (source === 'all' || source === 'bgm'))
  const activeDomestic = DOMESTIC_SOURCES.filter(platform => mineUpdates || (view === 'platform' && (source === 'all' || source === platform)))
  const domesticWarnings = activeDomestic.flatMap((platform) => {
    const { data, status } = domestic[platform]
    const name = SCHEDULE_NAMES[platform]
    if (status === 'loading') return [`正在读取 ${name} 排期…`]
    if (status === 'stale') return [`${name} 排期使用上次记录`]
    if (status === 'unavailable') return [`暂时读不到 ${name} 排期`]
    if (data?.partial) return [`${name} 部分日期暂不可用`]
    if (view === 'platform' && source === platform && data && domesticCoverage(data, date, dateToday) === 'unannounced') return [`${name} 尚未公布这一天的排期`]
    return []
  })
  const warnings = [...domesticWarnings]
  if (showBgm && calendarStatus !== 'ready') warnings.unshift(calendarStatus === 'loading' ? '正在读取 Bangumi 排期…'
    : calendarStatus === 'stale' ? 'Bangumi 排期可能过期，正在使用上次记录' : '暂时读不到 Bangumi 排期')
  if ((mineUpdates || showBili) && biliStatus !== 'ready') warnings.unshift(biliStatus === 'loading' ? '正在读取 B 站国创排期…'
    : biliStatus === 'stale' ? 'B 站国创排期使用上次记录' : biliError || '暂时读不到 B 站国创排期')
  const sourceWarning = warnings.length > 0
  const warningLabel = warnings.every(message => message.startsWith('正在读取')) ? '正在读取排期'
    : warnings.some(message => message.includes('上次记录')) ? '排期不全，含上次记录' : '排期暂不完整'
  const retrySources = !online ? <span role="status">离线 · 保留本机计划，联网后更新排期</span> : sourceWarning && <button type="button" className="weekly-text-button r7-week-retry"
    onClick={() => setAttempt(n => n + 1)}>重试</button>
  const biliDays = new Set(timeline?.items.map((item) => item.date))
  const biliCovered = timeline?.dates.includes(date)
  const biliEmpty = showBili && biliStatus === 'ready' && biliCovered && !biliDays.has(date)
  const otherDays = [...WEEKDAYS.slice(day), ...WEEKDAYS.slice(0, day - 1).reverse()]
  const otherBiliDay = otherDays.find((weekday) => biliDays.has(dateInWeek(date, weekday)))
  const otherDay = otherDays.find((weekday) => week[weekday - 1].length > 0)
  const biliEmptyNotice = date === dateToday ? 'B 站国创今天没有排期' : 'B 站国创这一天没有排期'
  const biliLink = otherBiliDay && <button type="button" className="weekly-text-button" onClick={() => selectDay(otherBiliDay)}>查看周{weekdayLabel(otherBiliDay)}的 B 站更新</button>
  const byTime = (a: ScheduleEntry, b: ScheduleEntry) => (timeOf(a) ?? '99:99').localeCompare(timeOf(b) ?? '99:99')
  for (const item of scheduled) item.entries.sort(byTime)
  const dated = scheduled.filter(item => item.planned || item.entries.some(datedEntry))
    .sort((a, b) => (timeOfFirst(a) ?? '99:99').localeCompare(timeOfFirst(b) ?? '99:99'))
  const daily = scheduled.filter(item => !item.planned && !item.entries.some(datedEntry))
  const hasTime = dated.some(timeOfFirst)
  const libraryDays = new Map<string, Weekday[]>()
  for (const weekday of WEEKDAYS) {
    for (const { row } of libraryWeek[weekday - 1]) {
      if (!row) continue
      const id = row.season.id
      const dates = libraryDays.get(id)
      if (!dates) libraryDays.set(id, [weekday])
      else if (dates.at(-1) !== weekday) dates.push(weekday)
    }
  }
  const biliId = (row: SeasonRow) => {
    const key = primarySourceKey(row.season)
    return key?.startsWith('bili:') ? Number(key.slice(5)) : null
  }
  const needsDate = cards.filter(({ row }) => !libraryDays.has(row.season.id))
  const finishedBili = useBiliCompletionChecks(rows.flatMap((row) => {
    const id = biliId(row)
    return id && mayBeAiring(row) ? [id] : []
  }), attempt)
  const unplaced = needsDate.filter(({ row }) => {
    const { season } = row
    const id = biliId(row)
    return includes(row) && (scope === 'picked' || notices.has(season.id) ||
      (mayBeAiring(row) && (!id || !finishedBili.has(id))) ||
      (season.airedEps == null && (season.status === 'watching' || (season.status === 'wish' && !!primarySourceKey(season))) &&
        seasonProgressType(row.work.type, season) !== 'movie'))
  })
  const watching = cards.filter(({ row }) => row.season.status === 'watching' && seasonProgressType(row.work.type, row.season) !== 'movie')
  const pending = watching.filter(card => card.pending != null && card.pending > 0)
  const pendingCount = pending.reduce((sum, card) => sum + (card.pending ?? 0), 0)
  const unknown = watching.filter(card => card.aired === null).length
  const detailRow = selectedEntry?.row && !selectedEntry.provisional && rows.find(row => row.season.id === selectedEntry.row?.season.id)
  const unplacedOpen = showUnscheduled ?? false
  const editingCard = cards.find(({ row }) => row.season.id === editing)
  const providerStatus = { bili: biliStatus, bgm: calendarStatus, iqiyi: domestic.iqiyi.status, tencent: domestic.tencent.status, youku: domestic.youku.status }
  const destination = selectedEntry && calendarLaunch(selectedEntry, biliStatus === 'ready' ? timeline : null)
  const detailSource = selectedEntry?.bili ? 'bili' : selectedEntry?.domestic?.source ?? selectedEntry?.notice?.source ?? (selectedEntry?.bgmId ? 'bgm' : null)
  const checkedAt = detailSource === 'bili' ? timeline?.fetchedAt : detailSource === 'bgm' ? calendarFetchedAt
    : detailSource ? domestic[detailSource].data?.fetchedAt : null
  const missingReason = (row: SeasonRow) => {
    if (!primarySourceKey(row.season) && !row.season.sourceLinks?.length) return '尚未关联播出来源'
    const provider = slotOf(row.season)
    if (providerStatus[provider] === 'unavailable') return `${SCHEDULE_NAMES[provider]} 暂不可核对`
    if (row.season.airedEps == null) return '连载状态待核对'
    return thisWeek ? '本周暂无可核对的排期' : '所选周暂无可核对的排期'
  }

  useEffect(() => {
    const id = requestedCard.current
    const node = id && cardNodes.current.get(id)
    if (!node) return
    requestedCard.current = null
    node.querySelector('button')?.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'nearest' })
  }, [cards, week, day, unplacedOpen])

  const selectDate = (target: string) => setChosenDate(target === dateToday ? null : target)
  const selectDay = (weekday: Weekday) => selectDate(dateInWeek(date, weekday))
  const editSchedule = (row: SeasonRow) => {
    setEditing(row.season.id)
    scheduleDialog.current?.showModal()
  }
  const saveSchedule = async (weekday: Weekday | null) => {
    if (!editingCard || saving) return
    const { season } = editingCard.row
    setSaving(true)
    try {
      await setAiringWeekday(season.id, weekday)
      const next = weekday ?? automaticWeekday(season, index)
      requestedCard.current = season.id
      scheduleDialog.current?.close()
      if (next) selectDate(dateInWeek(dateToday, next))
      else setShowUnscheduled(true)
      onNotice(weekday ? `已设为每周${WEEKDAY_NAMES[weekday - 1]}更新` : '已恢复自动排期')
    } catch {
      onNotice('更新日未保存，请重试')
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    if (requestedPanel?.page === 'popular') showPicks(true)
  }, [requestedPanel])

  const openEntry = (entry: ScheduleEntry) => {
    setSelectedEntry(entry)
    setSelectedDate(date)
    entryDialog.current?.showModal()
  }
  const recordEpisode = async (row: SeasonRow) => {
    const id = row.season.id
    if (recordingLocks.current.has(id)) return
    recordingLocks.current.add(id)
    setRecording((ids) => [...ids, id])
    try {
      // 同一季可能有多条排期。只锁住这一季，写入和短暂的双击窗口都结束后再解锁。
      await Promise.all([onAdvance(row), new Promise((resolve) => window.setTimeout(resolve, 350))])
    } catch {
      onNotice('进度未保存，请重试')
    } finally {
      recordingLocks.current.delete(id)
      setRecording((ids) => ids.filter((item) => item !== id))
    }
  }
  const advanceButton = (row: SeasonRow) => <button type="button" className="weekly-advance"
    aria-label={`${rowName(row)}：记录一集，当前 ${row.season.watchedEps}`}
    title={`记录一集（第 ${row.season.watchedEps + 1} 集）`} aria-disabled={recording.includes(row.season.id)}
    onClick={() => void recordEpisode(row)}><span aria-hidden="true">已看</span>+1</button>
  const renderEntry = (item: AgendaItem, entry: ScheduleEntry, index: number) => {
    const { row, bili, bgmId, domestic, notice } = entry
    const { planned, target } = item
    const status = scheduleStatus(entry, date, now)
    const isPublished = status === '已更新'
    const eventSource = bili ? 'bili' : domestic?.source ?? notice?.source ?? (bgmId ? 'bgm' : null)
    const episode = bili?.episode || domestic?.episode
    const lastAired = !episode && domestic?.note?.trim().match(/^更新至\s*第?\s*(\d+)\s*[集话]$/)?.[1]
    const progress = showPlans && row && !entry.provisional ? calendarProgress(row) : null
    const canRecord = row && progress?.canAdvance && isPublished && row.season.status !== 'done' && row.season.status !== 'dropped' &&
      (!domestic?.episode || Number(domestic.episode.match(/\d+/)?.[0]) > row.season.watchedEps)
    const isRecording = !!progress && isPublished && !!row && recording.includes(row.season.id)
    const metadata = [
      episodeLabel(episode) || (lastAired && `已更至第 ${lastAired} 集`),
      eventSource && (showPlans || source === 'all') && SCHEDULE_NAMES[eventSource],
      domestic?.tier,
      status === '计划更新' ? showPlans && '平台排期' : status === '周期参考' ? planned && '周期参考'
        : entry.local === 'manual' ? '个人提醒' : status,
    ].filter((label): label is string => typeof label === 'string' && label.length > 0)
    const title = row ? rowName(row) : entry.title
    return <div className="weekly-card r7-week-fact" key={`${entry.key}:${index}`}>
      <div className="weekly-event-main">
        {index === 0 ? <button type="button" className="weekly-name" onClick={() => openEntry(entry)}>{title}</button>
          : <button type="button" className="r7-week-evidence" aria-label={`${title}：${episodeLabel(episode) ?? '更多排期'}，核对来源`} onClick={() => openEntry(entry)}>
            {timeOf(entry) ?? '更多排期'} · 核对来源<ChevronRight size={13} aria-hidden="true" />
          </button>}
        {(metadata.length > 0 || (item.planned && index === 0)) && <div className="weekly-event-meta" aria-label="排期信息">
          {item.planned && index === 0 && <span className="r7-week-tag">计划</span>}
          {metadata.map((label) => <span key={label} className={label === '已更新' ? 'weekly-event-published' : undefined}>{label}</span>)}
        </div>}
        {index === 0 && planned && target && onPlan && <button type="button" className="r7-week-edit"
          aria-label={`管理计划：${title}`} onClick={() => onPlan(target, date)}>管理日程</button>}
        {index === 0 && row && progress && (progress.aired && seasonProgressType(row.work.type, row.season) !== 'movie' ? <div className="weekly-progress">
          <span>已看 {row.season.watchedEps} · 已播 {progress.aired}</span>
          <div aria-hidden="true"><i style={{ width: `${Math.min(100, row.season.watchedEps / progress.aired * 100)}%` }} /></div>
          <span className="weekly-remaining">待看 {progress.pending} 集</span>
        </div> : <small className="r7-week-position">{calendarPosition(row)}</small>)}
      </div>
      {canRecord ? advanceButton(row) : <button type="button" className="weekly-row-action" disabled={isRecording} onClick={() => openEntry(entry)} aria-label={`${entry.title}：详情`}>详情</button>}
    </div>
  }

  const renderItem = (item: AgendaItem, showTime: boolean) => {
    const { row, record, target, entries } = item
    const first = entries[0]
    const title = row ? rowName(row) : record?.title ?? first?.title ?? '未命名作品'
    const libraryCover = row?.season.coverUrl ?? row?.work.coverUrl
    const openTarget = target && onOpenTarget ? () => onOpenTarget(target) : row ? () => onOpen(row) : undefined
    // 一行只画一次封面、标题和进度；同季多次发布仍各自保留证据与动作。
    return <li className={`weekly-event r7-week-item${showTime ? '' : ' weekly-event--untimed'}`} key={item.key}
      data-target={target} ref={node => {
        if (!target || !row) return
        if (node) cardNodes.current.set(row.season.id, node)
        else cardNodes.current.delete(row.season.id)
      }}>
      {showTime && <span className="weekly-event-time" data-published={entries.some(e => scheduleStatus(e, date, now) === '已更新')}>
        {timeOfFirst(item) ?? (item.planned ? '未定时' : '待定')}
      </span>}
      <CandidateCover className="weekly-cover" cacheBili item={{ title,
        source: libraryCover ? row?.season.source : !first?.bili && first?.bgmId ? 'bgm' : undefined,
        cover: libraryCover ?? first?.cover ?? null }} />
      <div className="r7-week-facts">
        {entries.map((entry, index) => renderEntry(item, entry, index))}
        {!first && target && <div className="weekly-card r7-week-fact">
          <div className="r7-week-manual">
            {openTarget ? <button type="button" className="weekly-name" onClick={openTarget}>{title}</button>
              : <strong>{title}</strong>}
            <div className="weekly-event-meta">
              <span className="r7-week-tag">计划</span><span>{record ? mediaLabels[record.kind] : '动画'}</span>
              {record && (record.edition || record.author || record.year) && <span>{[record.edition, record.author, record.year].filter(Boolean).join(' · ')}</span>}
            </div>
            <small>{record ? positionLabel(record.position) : row && calendarPosition(row)}</small>
          </div>
          {row && item.planned && date <= dateToday && row.season.status === 'watching' && calendarProgress(row).canAdvance && advanceButton(row)}
          {onPlan && <button type="button" className="weekly-row-action" aria-label={`管理计划：${title}`}
            onClick={() => onPlan(target, date)}>管理</button>}
        </div>}
      </div>
    </li>
  }

  const showPicker = () => {
    setDraft(picked)
    setQuery('')
    pickerDialog.current?.showModal()
  }
  const toggleDraft = (id: string) => setDraft((list) => list.includes(id) ? list.filter((item) => item !== id) : [...list, id])
  const pendingDay = (id: string) => {
    const weekdays = libraryDays.get(id)
    return weekdays?.includes(day) ? day : thisWeek && confirmed.has(id) ? today : weekdays?.[0]
  }
  const jumpToCard = ({ row }: typeof cards[number]) => {
    const id = row.season.id
    aheadDialog.current?.close()
    if (!libraryDays.has(id) && !unplaced.some((entry) => entry.row.season.id === id) && includes(row)) {
      onOpen(row)
      return
    }
    const node = view === 'mine' && includes(row) && targets.has(`season:${id}`) ? cardNodes.current.get(id) : undefined
    if (node) {
      node.querySelector('button')?.focus({ preventScroll: true })
      node.scrollIntoView({ block: 'nearest' })
      return
    }
    requestedCard.current = id
    setView('mine')
    if (!includes(row)) setScope('library')
    setCategory('all')
    const next = pendingDay(id)
    if (next) selectDay(next)
    else setShowUnscheduled(true)
  }

  const pendingTitle = unknown && !pendingCount ? '待看 · 待核实'
    : <>{unknown ? '已知待看' : '待看'} <strong>{pendingCount}</strong> 集</>
  const renderPendingList = () => pending.length ? (
    <ul className="weekly-ahead-list">{pending.map((card) => {
      const id = card.row.season.id
      const weekday = pendingDay(id)
      return <li key={id}><button type="button" onClick={() => jumpToCard(card)}>
        <span>{rowName(card.row)}<small>{weekday ? `周${weekdayLabel(weekday)}` : '未排入周历'}</small></span>
        <strong>{card.pending} 集</strong><ChevronRight size={16} aria-hidden="true" />
      </button></li>
    })}</ul>
  ) : (
    <p className="weekly-ahead-empty"><CircleCheck size={18} aria-hidden="true" />{unknown > 0 ? '暂无可确认的待看集数' : '暂无待看的集数'}</p>
  )

  const limit = view === 'platform' ? (source === 'all' ? '' : SCHEDULE_NAMES[source])
    : pickedOnly ? '已手选' : category === 'all' ? '' : categories[category]
  return (
    <main className="weekly-page r7-week" data-picks={picksOpen}>
      <header className="weekly-header">
        <div><h1>我的周历</h1><span>{rangeDate.format(calendarDate(dateToday))} · 北京时间</span></div>
        <button type="button" className="r7-week-disclosure r7-week-choose" aria-controls="r7-recommendations" aria-expanded={picksOpen}
          onClick={() => showPicks(!picksOpen)}><Dices size={16} aria-hidden="true"/>帮我选<ChevronDown size={13} aria-hidden="true"/></button>
        <button type="button" className="weekly-pending" onClick={() => aheadDialog.current?.showModal()}>
          <ListVideo size={16} aria-hidden="true" />{pendingTitle}<ChevronRight size={15} aria-hidden="true" />
        </button>
      </header>
      <WatchPlanner key={todayAt} requestedPanel={requestedPanel?.page !== 'picker' ? requestedPanel : undefined} loading={loading} onPanelHandled={onPanelHandled} todayAt={todayAt} month={dateToday.slice(0, 7)} rows={rows} days={days} fetchedAt={calendarFetchedAt}
        calendarStatus={calendarStatus} confirmedToday={confirmed} scheduledToday={personalToday}
        onOpen={onOpen} onCollect={onCollect} onNotice={onNotice} />
      <div className="weekly-days" role="group" aria-label={'一周' + agendaLabel}>
        {WEEKDAYS.map((weekday) => {
          const count = week[weekday - 1].length
          const label = WEEKDAY_NAMES[weekday - 1]
          const display = shortDate.format(weekDate(weekday))
          const isToday = thisWeek && weekday === today
          return <button type="button" key={weekday} className="weekly-day" aria-pressed={weekday === day}
            aria-current={isToday ? 'date' : undefined}
            aria-label={`周${label}${isToday ? '，今天' : ''}，${display}，${count} 条${agendaLabel}`} onClick={() => selectDay(weekday)}>
            <span className="weekly-day-name">{isToday ? '今天' : `周${label}`}</span>
            <span className="weekly-day-date">{weekDate(weekday).getUTCDate()}</span>
            <span className="weekly-day-count" aria-hidden="true">
              {count > 0 && <span className="weekly-day-dot" />}<span>{count ? `${count} 条` : '—'}</span>
            </span>
          </button>
        })}
      </div>
      <div className="weekly-controls">
        <div className="weekly-view" role="group" aria-label="日历视图">
          <button type="button" aria-pressed={view === 'mine'} onClick={() => setView('mine')}>我的追更</button>
          <button type="button" aria-pressed={view === 'plans'} onClick={() => setView('plans')}>我的计划</button>
          <button type="button" aria-pressed={view === 'platform'} onClick={() => setView('platform')}>平台排期</button>
        </div>
        <button className="r7-week-disclosure r7-week-options" type="button" aria-controls="r7-week-settings"
          aria-label={limit ? '日程筛选：' + limit : '日程筛选'} aria-expanded={filterOpen} data-limited={!!limit}
          onClick={() => showFilter(!filterOpen)}><SlidersHorizontal size={17} aria-hidden="true"/>{limit && <span>{limit}</span>}</button>
        <div id="r7-week-settings" data-open={filterOpen}>
        {showPlans && !pickedOnly && shelf && <select className="r7-week-filter" aria-label="日程分类" value={category}
          onChange={event => setCategory(event.currentTarget.value as Category)}>
          {(Object.keys(categories) as Category[]).map(key => <option key={key} value={key}>{categories[key]}</option>)}
        </select>}
        <div className="weekly-tools">
          {view === 'mine' ? <>
            <div role="group" aria-label="追更范围">
              <button type="button" aria-pressed={scope === 'library'} onClick={() => setScope('library')}>全库作品</button>
              <button type="button" aria-pressed={scope === 'picked'} onClick={() => { setScope('picked'); setCategory('all') }}>手动选择</button>
            </div>
            {scope === 'picked' && <button type="button" className="weekly-text-button" onClick={showPicker}>选作品</button>}
          </> : view === 'plans' ? <span className="r7-week-note">计划不等于已完成</span> : <div role="group" aria-label="排期来源">
            {(['all', 'bili', 'bgm', ...DOMESTIC_SOURCES] as const).map((platform) =>
              <button key={platform} type="button" aria-pressed={source === platform} onClick={() => setSource(platform)}>{SCHEDULE_NAMES[platform]}</button>)}
          </div>}
        </div>
        </div>
        <button className="r7-week-ask" type="button" onClick={askDay} disabled={!askCount}
          aria-label={`当日问助手，${askCount} 项动画`} title="只包含所选日期可核对的动画，不包含书架版本">
          <Sparkles size={15} aria-hidden="true" /><span>问助手 · {askCount}</span>
        </button>
      </div>
      <section className="weekly-section weekly-agenda" aria-labelledby="weekly-selected">
        <div className="weekly-section-head">
          <h2 id="weekly-selected" aria-live="polite">{date === dateToday ? '今天' : `${date.slice(0, 4) === dateToday.slice(0, 4) ? '' : date.slice(0, 4) + '年'}${rangeDate.format(weekDate(day))} · 周${WEEKDAY_NAMES[day - 1]}`}{agendaLabel}</h2>
          <span>{hasTime ? '北京时间' : `${scheduled.length} 条`}</span>
          {showPlans && date === dateToday && dated.some(item => item.entries.some(entry => scheduleStatus(entry, date, now) === '已更新')) && <h3 className="weekly-confirmed">含今天已确认更新</h3>}
          {date !== dateToday && <button type="button" className="weekly-text-button weekly-return" onClick={() => selectDate(dateToday)}>回今天</button>}
          <div className="weekly-week-nav" role="group" aria-label="切换周次">
            <span className="weekly-range">{shortDate.format(weekDate(1))} — {shortDate.format(weekDate(7))}</span>
            <button type="button" className="weekly-icon" aria-label="上一周" disabled={!canGoBack} onClick={() => selectDate(shiftDate(date, -7))}><ChevronLeft size={16} aria-hidden="true" /></button>
            <button type="button" className="weekly-icon" aria-label="下一周" disabled={!canGoForward} onClick={() => selectDate(shiftDate(date, 7))}><ChevronRight size={16} aria-hidden="true" /></button>
          </div>
        </div>
        {dated.length > 0 && <div className="weekly-release-group">
          <ul className="weekly-list weekly-event-list">{dated.map(item => renderItem(item, hasTime))}</ul>
        </div>}
        {daily.length > 0 && <div className="weekly-release-group"><h3>周期参考</h3><ul className="weekly-list weekly-event-list">{daily.map(item => renderItem(item, false))}</ul></div>}
        {showPlans && planData === null && <div role="alert" className="weekly-source">
          计划读取失败，不能确认本周安排。<button type="button" className="weekly-text-button" onClick={() => setPlanRetry(n => n + 1)}>重读计划</button>
        </div>}
        {!scheduled.length && <div className="weekly-empty">
          <CalendarDays size={24} aria-hidden="true" />
          <span>{showPlans && loading ? '正在读取番库…'
            : showPlans && planData === null ? '个人计划暂不可用'
            : showPlans && !mineUpdates && !planWeek ? '正在读取计划…'
            : showPlans && !mineUpdates ? '这一天还没有计划，可从作品详情安排。'
            : pickedOnly && !rows.some(includes) ? '还没选作品，点「选作品」添加。'
            : showBili && source === 'bili' && biliEmpty ? biliEmptyNotice
              : showBili && source === 'bili' && timeline && !biliCovered ? 'B 站国创尚未公布这一天的排期'
                : view === 'platform' && (showBili && biliStatus === 'loading' || (source === 'all' || source === 'bgm') && calendarStatus === 'loading' || activeDomestic.some((platform) => domestic[platform].status === 'loading')) ? '正在读取平台排期…'
                  : view === 'platform' && source === 'bili' && biliStatus === 'unavailable' ? 'B 站排期暂不可用'
                    : '所选日期暂无更新条目'}
          </span>
          {retrySources}
          {showBili && source === 'bili' && biliEmpty ? biliLink : !loading && otherDay && (
            <button type="button" className="weekly-text-button" onClick={() => selectDay(otherDay)}>查看周{weekdayLabel(otherDay)}{agendaLabel}</button>
          )}
        </div>}
        {showPlans && !scheduled.length && !otherDay && planWeek && (planWeek.before || planWeek.after) && (
          <div className="r7-week-nearby">
            {[planWeek.before, planWeek.after].map(d => d && <button key={d} type="button" className="weekly-text-button"
              onClick={() => selectDate(d)}>查看 {d} 计划</button>)}
          </div>
        )}
        {sourceWarning && <div className="weekly-source" role="status">
          {warnings.length === 1 ? <span>{warnings[0]}</span> : <details className="r7-source-issues">
            <summary>{warningLabel} · {warnings.length} 个来源</summary>
            {warnings.map(message => <span key={message}>{message}</span>)}
          </details>}
          {scheduled.length > 0 && retrySources}
        </div>}
        {showBili && source === 'all' && (biliEmpty || (timeline && !biliCovered)) && <p className="weekly-source">
          <span>{biliEmpty ? biliEmptyNotice : 'B 站国创尚未公布这一天的排期'}</span>{biliEmpty && biliLink}
        </p>}
      </section>
      {mineUpdates && unplaced.length > 0 && <section className="weekly-section weekly-unplaced">
        <h2><button type="button" aria-expanded={unplacedOpen} aria-controls="weekly-unplaced-list" onClick={() => setShowUnscheduled(!unplacedOpen)}>
          {thisWeek ? '本周无日期' : '所选周无日期'} · 更新待核对 <span>{unplaced.length} 季</span><ChevronDown size={17} aria-hidden="true" />
        </button></h2>
        {unplacedOpen && <ul id="weekly-unplaced-list" className="weekly-list weekly-event-list">{unplaced.map(({ row }) => {
          const notice = notices.get(row.season.id)
          const nextDate = notice?.nextDate
          const entry: ScheduleEntry = { key: `unplaced:${row.season.id}`, title: rowName(row), row, notice, undated: true }
          return <li key={row.season.id} className="weekly-card weekly-event" ref={(node) => { if (node) cardNodes.current.set(row.season.id, node); else cardNodes.current.delete(row.season.id) }}>
            <span className="weekly-event-time">{notice ? '停更' : '待定'}</span>
            <CandidateCover className="weekly-cover" cacheBili item={{ title: row.work.title, source: row.season.source, cover: row.season.coverUrl ?? row.work.coverUrl }} />
            <div><button type="button" className="weekly-name" onClick={() => openEntry(entry)}>{entry.title}</button>
              <small>{notice ? `${SCHEDULE_NAMES[notice.source]} · ${nextDate ? `${rangeDate.format(calendarDate(nextDate))}复播` : '复播日期待公布'}` : missingReason(row)}</small></div>
            {nextDate ? <button type="button" className="weekly-row-action" onClick={() => {
              requestedCard.current = row.season.id
              selectDate(nextDate)
            }}>看复播<span className="weekly-sr"> · {entry.title}</span></button>
              : <button type="button" className="weekly-row-action" onClick={() => openEntry(entry)}>详情<span className="weekly-sr"> · {entry.title}</span></button>}
          </li>
        })}</ul>}
      </section>}
      <dialog className="weekly-dialog weekly-editor" aria-labelledby="weekly-picker-title" ref={pickerDialog}>
        <div className="weekly-dialog-body">
          <header className="weekly-dialog-head"><h2 id="weekly-picker-title">选择追更作品</h2><button type="button" className="weekly-icon" aria-label="关闭作品选择" onClick={() => pickerDialog.current?.close()}><X size={19} aria-hidden="true" /></button></header>
          <label className="weekly-search"><Search size={16} aria-hidden="true" /><input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="搜索番库季度" placeholder="搜索番名、季名或别名" /></label>
          <ul className="weekly-picker-list">{cards.filter(({ row }) => !solidChars(query) || searchableNames(row.work, row.season).some((name) => solidChars(name).includes(solidChars(query)))).map(({ row }) => <li key={row.season.id}>
            <label><input type="checkbox" checked={draft.includes(row.season.id)} onChange={() => toggleDraft(row.season.id)} />{rowName(row)}</label>
          </li>)}</ul>
          <footer className="weekly-picker-footer"><span>已选 {draft.length} 季</span><button type="button" className="weekly-advance" onClick={() => { setPicked(draft); writeList('anime-log-calendar-picked', draft); pickerDialog.current?.close() }}>保存选择</button></footer>
        </div>
      </dialog>
      <dialog className="weekly-dialog weekly-editor" aria-labelledby="weekly-entry-title" ref={entryDialog}>
        <div className="weekly-dialog-body">
          <header className="weekly-dialog-head"><h2 id="weekly-entry-title">{selectedEntry?.row ? rowName(selectedEntry.row) : selectedEntry?.title}</h2><button type="button" className="weekly-icon" aria-label="关闭排期详情" onClick={() => entryDialog.current?.close()}><X size={19} aria-hidden="true" /></button></header>
          {selectedEntry && <>
            {detailRow && <p>{calendarPosition(detailRow)}</p>}
            {selectedEntry.undated
              ? <p>{selectedEntry.notice ? '正片停更' : selectedEntry.row && missingReason(selectedEntry.row)}</p>
              : <p>{scheduleStatus(selectedEntry, selectedDate ?? date, now)}</p>}
            {checkedAt && detailSource && <p>{providerStatus[detailSource] === 'stale' ? '上次记录' : '排期核对时间'} · {checkedTime.format(checkedAt)}（北京时间）</p>}
            {selectedEntry.notice && <p>{SCHEDULE_NAMES[selectedEntry.notice.source]} · {selectedEntry.notice.note}</p>}
            {selectedEntry.row?.season.airingWeekday && <p>手动更新日：每周{weekdayLabel(selectedEntry.row.season.airingWeekday)}</p>}
            {selectedEntry.bili && <p>B 站国创 · {selectedEntry.bili.date}{selectedEntry.bili.time && !selectedEntry.bili.delayed ? ` ${selectedEntry.bili.time}（北京时间）` : ''}{selectedEntry.bili.episode && ` · ${selectedEntry.bili.episode}`}{selectedEntry.bili.delayed && ` · ${selectedEntry.bili.delayReason || '已改期'}`}</p>}
            {selectedEntry.bgmId && <p>Bangumi · 周{weekdayLabel(weekdayOf(selectedDate ?? date))}放送参考</p>}
            {selectedEntry.domestic && <p>{SCHEDULE_NAMES[selectedEntry.domestic.source]}
              {selectedEntry.domestic.date && ` · ${selectedEntry.domestic.date}`}
              {selectedEntry.domestic.time && ` ${selectedEntry.domestic.time}（北京时间）`}
              {selectedEntry.domestic.episode && ` · ${selectedEntry.domestic.episode}`}
              {selectedEntry.domestic.tier && ` · ${selectedEntry.domestic.tier}`}
              {selectedEntry.domestic.note && ` · ${selectedEntry.domestic.note}`}
              {selectedEntry.provisional && ' · 专辑待核对'}</p>}
            {selectedEntry.bili && (() => {
              const current = selectedEntry.bili
              const events = timeline?.items.filter((item) => item.seasonId === current.seasonId && !item.delayed) ?? []
              const next = events.filter((item) => item.key !== current.key && !item.published &&
                (item.date > current.date || (item.date === current.date && item.at !== null && current.at !== null && item.at > current.at)) &&
                (item.at !== null ? item.at > now : item.date >= dateToday))
                .sort((a, b) => a.date.localeCompare(b.date) || (a.at ?? Infinity) - (b.at ?? Infinity))[0]
              const sample = events.filter((item) => item.key !== current.key && item.time && item.time === current.time &&
                Math.abs(Date.parse(item.date) - Date.parse(current.date)) === 7 * 86_400_000)
              return <>{sample.length > 0 && <p>周期参考：近两次同周{WEEKDAY_NAMES[(new Date(`${current.date}T00:00:00Z`).getUTCDay() + 6) % 7]} {current.time}，以平台排期为准</p>}
                <p>下次排期：{next ? `${next.date}${next.time ? ` ${next.time}` : ''} ${next.episode}` : '平台暂未公布'}</p></>
            })()}
            <div className="weekly-entry-actions">
              {destination && <MediaLaunch key={destination.launch.workKey} kind="anime" {...destination.launch}
                edition={selectedEntry.row && !selectedEntry.provisional ? displayLabel(selectedEntry.row.season) : undefined} />}
              {destination?.biliUrl && <a className="weekly-row-action" href={destination.biliUrl} target="_blank" rel="noopener noreferrer">打开 B 站</a>}
              {selectedEntry.notice && <a className="weekly-row-action" href={selectedEntry.notice.pageUrl} target="_blank" rel="noopener noreferrer">打开{SCHEDULE_NAMES[selectedEntry.notice.source]}</a>}
              {selectedEntry.domestic?.pageUrl && <a className="weekly-row-action" href={selectedEntry.domestic.pageUrl} target="_blank" rel="noopener noreferrer">打开{SCHEDULE_NAMES[selectedEntry.domestic.source]}</a>}
              {selectedEntry.bgmId && <a className="weekly-row-action" href={bangumiSubjectUrl(selectedEntry.bgmId) ?? undefined} target="_blank" rel="noopener noreferrer">打开 Bangumi</a>}
              {(selectedEntry.undated || selectedEntry.provisional) && <a className="weekly-row-action" href="https://donghua.news/schedule" target="_blank" rel="noopener noreferrer">查国漫排期参考</a>}
              {selectedEntry.row ? <>
                <button type="button" className="weekly-row-action" onClick={() => {
                  entryDialog.current?.close()
                  if (onOpenTarget && !selectedEntry.provisional) onOpenTarget(`season:${selectedEntry.row!.season.id}`)
                  else onOpen(selectedEntry.row!)
                }}>查看番库进度</button>
                {onPlan && !selectedEntry.provisional && <button type="button" className="weekly-row-action" onClick={() => {
                  entryDialog.current?.close()
                  onPlan(`season:${selectedEntry.row!.season.id}`, selectedDate ?? date)
                }}>安排计划</button>}
                {showPlans && <button type="button" className="weekly-row-action" onClick={() => { entryDialog.current?.close(); editSchedule(selectedEntry.row!) }}>设置更新日</button>}
              </> : (selectedEntry.bili || selectedEntry.bgmId) && <button type="button" className="weekly-row-action" onClick={() => {
                const bili = selectedEntry.bili
                entryDialog.current?.close()
                onCollect({ source: bili ? 'bili' : 'bgm', seasonId: bili?.seasonId ?? selectedEntry.bgmId!, title: selectedEntry.title,
                  cover: selectedEntry.cover ?? null, type: 'tv', totalEps: null, airedEps: null, yearSeason: null, indexShow: '', styles: '' })
              }}>预览收录</button>}
            </div>
          </>}
        </div>
      </dialog>
      <dialog className="weekly-dialog weekly-drawer" aria-labelledby="weekly-ahead-title" ref={aheadDialog} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close() }}>
        <div className="weekly-dialog-body">
          <header className="weekly-dialog-head">
            <h2 id="weekly-ahead-title">{pendingTitle}</h2>
            <button type="button" className="weekly-icon" aria-label="关闭待看列表" onClick={() => aheadDialog.current?.close()}><X size={19} aria-hidden="true" /></button>
          </header>
          <p>含上周及更早漏看的集数{unknown > 0 && `。另有 ${unknown} 季的已播集数待核对。`}</p>
          {renderPendingList()}
        </div>
      </dialog>
      <dialog className="weekly-dialog weekly-editor" aria-labelledby="weekly-schedule-title" ref={scheduleDialog}
        onClick={(e) => { if (e.target === e.currentTarget && !saving) e.currentTarget.close() }}
        onCancel={(e) => { if (saving) e.preventDefault() }} onClose={() => { if (!scheduleDialog.current?.open) setEditing(null) }}>
        <div className="weekly-dialog-body">
          <header className="weekly-dialog-head">
            <h2 id="weekly-schedule-title">设置更新日</h2>
            <button type="button" className="weekly-icon" aria-label="关闭更新日设置" disabled={saving} onClick={() => scheduleDialog.current?.close()}><X size={19} aria-hidden="true" /></button>
          </header>
          {editingCard && <>
            <p>{rowName(editingCard.row)}</p>
            <div className="weekly-edit-days" role="group" aria-label="指定每周更新日">
              {WEEKDAYS.map((weekday) => (
                <button type="button" key={weekday} aria-pressed={editingCard.row.season.airingWeekday === weekday}
                  disabled={saving} onClick={() => void saveSchedule(weekday)}>周{WEEKDAY_NAMES[weekday - 1]}</button>
              ))}
            </div>
            <button type="button" className="weekly-auto" disabled={saving} onClick={() => void saveSchedule(null)}>
              {editingCard.row.season.airingWeekday == null ? '使用自动排期' : '恢复自动排期'}
            </button>
          </>}
        </div>
      </dialog>
    </main>
  )
}
