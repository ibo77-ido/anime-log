import MediaLaunch from './MediaLaunch'
import { animeLaunch } from '@/lib/mediaLaunch'
import { readBiliTimeline } from '@/lib/updateCalendar'
import AskAssistant from '@/components/AskAssistant'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { BiliItem, ResumePoint, Season, Status, Work } from '@/types'
import { STATUS_LABEL, STATUS_ORDER, TYPE_LABEL } from '@/types'
import { coverSrc, hueOf, initialOf } from '@/lib/cover'
import { epCeiling, finishTarget, fullyAired, movieProgress, percentOf, progressDenom, progressDone, runStateOf, seasonProgressType } from '@/lib/runstate'
import { dedupeRemote, displayLabel, itemSeasonNo, seasonNoOf } from '@/lib/series'
import { bangumiSubjectUrl, externalPage, sameSourceItem, sourceIdOf, sourceItemKey, sourceName, youkuDetailPath } from '@/lib/source'
import { useBiliSearch } from '@/lib/useBiliSearch'
import { rankByRelevance } from '@/lib/query'
import { searchItemScope } from '@/lib/searchScope'
import CandidateCover from './CandidateCover'
import SeasonDataCard from './SeasonDataCard'
import ResumeEditor from './ResumeEditor'
import { formatResumeTime } from '@/lib/resume'

interface Props {
  connections?: import('react').ReactNode
  requestedSection?: { editor: 'source' | 'refresh' | 'delete' | 'related'; seasonId: string; seed: number }
  work: Work
  season: Season
  seasons: Season[]
  inline: boolean
  onSelectSeason: (id: string) => void
  onSetResume: (point: ResumePoint | null) => Promise<boolean>
  /** 这部作品有多个季时为 true，标题要把季名带上 */
  multi: boolean
  onClose: () => void
  onStatus: (s: Status) => void
  onSetProgress: (n: number) => void
  onSetTotalEps: (n: number) => void
  onAdoptSourceTotal: () => void
  onRelink: (item: BiliItem) => void
  onEdit: () => void
  /** 单季作品的组头是收起的，管理季度只能从详情页进 */
  onManageSeasons: () => void
  /**
   * 单季作品没有组头菜单，够不到「刷新所有季的资料」那张核对清单。
   * 这里给一个同款入口：先按数据源核对、弹清单确认，再写库。
   */
  onCheckSeason: () => void
  onRefreshDetails?: () => Promise<boolean>
  /** 这部作品下面有几季——删除要写清代价 */
  seasonCount: number
  /** 只删当前这一季（进回收站）；整个系列请走列表的分组菜单 */
  onDeleteSeason: () => void
  onTogglePin: () => void
}

export default function DetailSheet({
  work, season, seasons, inline, multi, seasonCount, onSelectSeason, onSetResume, connections,
  requestedSection, onClose, onStatus, onSetProgress, onSetTotalEps, onAdoptSourceTotal, onRelink, onEdit, onManageSeasons, onCheckSeason, onRefreshDetails, onDeleteSeason, onTogglePin,
}: Props) {
  const sheet = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (inline) return
    const element = sheet.current
    const opener = document.activeElement
    element?.focus({ preventScroll: true })
    return () => {
      const active = document.activeElement
      if (opener instanceof HTMLElement && opener.isConnected && (active === document.body || element?.contains(active))) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [inline])
  const [confirmingDrop, setConfirmingDrop] = useState(false)
  const [confirmingDeleteSeason, setConfirmingDeleteSeason] = useState(false)
  const [coverBroken, setCoverBroken] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [refreshRequested, setRefreshRequested] = useState(false)
  const openedSection = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!requestedSection || requestedSection.seasonId !== season.id || requestedSection.seed === openedSection.current) return
    openedSection.current = requestedSection.seed
    if (requestedSection.editor === 'delete') setConfirmingDeleteSeason(true)
    else if (requestedSection.editor === 'source') setRelinkOpen(true)
    else if (requestedSection.editor === 'refresh') setRefreshRequested(true)
  }, [requestedSection, season.id])
  useEffect(() => {
    if (!requestedSection || requestedSection.seasonId === season.id) return
    setRefreshRequested(false); setConfirmingDeleteSeason(false); setRelinkOpen(false)
  }, [requestedSection, season.id])
  const [relinkOpen, setRelinkOpen] = useState(false)
  const [relinkKw, setRelinkKw] = useState(work.title)
  /** 总集数编辑收进菜单，主进度位只显示实际更新集数 */
  const [totalOpen, setTotalOpen] = useState(false)
  const [timeline] = useState(readBiliTimeline)
  const [expanded, setExpanded] = useState(false)
  const [coverFull, setCoverFull] = useState(false)
  const [refreshState, setRefreshState] = useState<{ key: string; syncedAt: Season['syncedAt']; outcome: 'refreshing' | 'failed' } | null>(null)
  const refreshKey = `${season.id}:${season.source}:${season.sourceId ?? season.biliSeasonId}`
  const refreshOutcome = refreshState?.key === refreshKey && (refreshState.outcome === 'refreshing' || refreshState.syncedAt === season.syncedAt)
    ? refreshState.outcome : null

  const refreshDetails = async () => {
    if (!onRefreshDetails || refreshOutcome === 'refreshing') return
    const key = refreshKey
    const syncedAt = season.syncedAt
    setRefreshState({ key, syncedAt, outcome: 'refreshing' })
    const ok = await onRefreshDetails()
    setRefreshState((previous) => previous?.key !== key ? previous : ok ? null : { key, syncedAt, outcome: 'failed' })
  }

  const kw = relinkOpen ? relinkKw : ''
  const bili = useBiliSearch(kw)
  const tencent = useBiliSearch(kw, 'tencent')
  const iqiyi = useBiliSearch(kw, 'iqiyi')
  const bgm = useBiliSearch(kw, 'bgm')
  const searches = [bili, tencent, iqiyi, bgm]
  const retry = () => { for (const search of searches) search.retry() }
  /** 放宽后真正搜的那个词（跟输入不同就说明是放宽起的作用） */
  const relaxed = searches.map((search) => search.usedQuery).find(
    (u) => u && u !== relinkKw.trim()
  )

  /**
   * 候选排序：和这一季「同季号」的排最前。
   * 用户在「第 2 季」里点重新检索，想要的是第二季那一条，
   * 而不是第一季——它恰好也匹配搜索词。
   */
  const seasonNo = seasonNoOf(season)
  const fit = (it: BiliItem) => {
    if (sameSourceItem(season, it)) return -1
    const external = externalPage(it.pageUrl)
    // 外站候选需要明确季号，不能凭无季号标题猜成第一季。
    const no = external ? searchItemScope(it).season : itemSeasonNo(it)
    if (seasonNo != null && no === seasonNo) return 0
    if (no == null && !external) return 1
    return 2
  }
  const candidates = rankByRelevance(dedupeRemote(searches.flatMap((search) => search.items)), kw)
    .map((it, i) => ({ it, i, k: fit(it) }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.it)
  const searching = searches.some((search) => search.loading)
  // 所有来源都没结果时才报错，不能让某个来源的错误盖住可用候选。
  const searchError = candidates.length ? null : searches.find((search) => search.error)?.error ??
    (searches.some((search) => search.cooldown) ? '部分数据源正在冷却' : null)

  const coverUrl = season.coverUrl ?? work.coverUrl
  const total = season.totalEps
  const progressType = seasonProgressType(work.type, season)
  const isMovie = progressType === 'movie'
  /** 源里的总集数原样展示；连载中不拿它当进度分母 */
  const finishedAired = total != null && season.airedEps != null && season.airedEps >= total
  const showTotal = !isMovie && total != null && !finishedAired
  /** Bangumi 条目直达网页镜像；API 镜像不能当网页入口 */
  const bgmSourceUrl = season.source === 'bgm' ? bangumiSubjectUrl(sourceIdOf(season)) : null
  /** 记录上限和分母同源：只到实际已更新的那一集 */
  const dragMax = epCeiling(season) ?? 0
  const atMax = dragMax > 0 && season.watchedEps >= dragMax
  /** 一句话回答「这部完了没」——和列表行用同一套文案 */
  const runState = runStateOf({
    type: progressType,
    totalEps: total,
    airedEps: season.airedEps,
    watchedEps: isMovie ? movieProgress(season, season.watchedEps) : season.watchedEps,
  }).text

  const day = (t: number) => new Date(t).toLocaleDateString('zh-CN')
  const startedText = season.startedAt != null ? `${day(season.startedAt)} 开始看` : ''
  const finishedText = season.finishedAt != null ? `${day(season.finishedAt)} 看完` : ''

  /** 播到第几集——B 站给了 airedEps，不显示等于白存。「落后几集」不展示，太吵 */
  const aired = season.airedEps
  // 「播完了吗」和列表行同一口径；播完了就没有「追平」这回事
  const note = isMovie || aired == null || fullyAired(season)
    ? null
    : season.watchedEps < aired
      ? `已更新到第 ${aired} 集`
      : '已追平更新'

  const denom = isMovie ? 1 : progressDenom(season)
  const canDrag = !isMovie && dragMax > 0
  /** 落后于更新时，给一个一键追平的入口 */
  const canCatchUp = canDrag && season.watchedEps < dragMax

  /** 拖动中的预览集数，松手前不落库 */
  const [dragEp, setDragEp] = useState<number | null>(null)
  const dragRef = useRef<number | null>(null)
  const barRef = useRef<HTMLDivElement>(null)

  const shownEp = isMovie ? movieProgress(season, season.watchedEps) : dragEp ?? season.watchedEps
  const pct = percentOf(season, progressType, shownEp) ?? 0
  const done = progressDone(season, progressType, shownEp)

  /** 手指/鼠标落在条的哪个位置，就对应第几集 */
  const epAt = (clientX: number) => {
    const el = barRef.current
    if (!el || dragMax <= 0) return 0
    const r = el.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    // 条是按「总集数」画的，能记的却只到「已播」：按条长换算后再夹到上限
    return Math.min(dragMax, Math.round(ratio * (denom ?? dragMax)))
  }

  const onBarDown = (e: React.PointerEvent) => {
    if (!canDrag) return
    e.preventDefault()
    const first = epAt(e.clientX)
    dragRef.current = first
    setDragEp(first)

    // 手指拖出条外也要继续跟，所以监听挂在 window 上
    const move = (ev: PointerEvent) => {
      const v = epAt(ev.clientX)
      dragRef.current = v
      setDragEp(v)
    }
    const finish = (ev: PointerEvent | null) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      const next = ev ? epAt(ev.clientX) : dragRef.current
      dragRef.current = null
      setDragEp(null)
      if (next != null && next !== season.watchedEps) onSetProgress(next)
    }
    const up = (ev: PointerEvent) => finish(ev)
    const cancel = () => finish(null)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
  }

  const [epsText, setEpsText] = useState(total == null ? '' : String(total))
  useEffect(() => {
    setEpsText(total == null ? '' : String(total))
  }, [total])

  const commitEps = () => {
    const n = Number.parseInt(epsText, 10)
    if (Number.isFinite(n) && n > 0 && n !== total) onSetTotalEps(n)
    else setEpsText(total == null ? '' : String(total))
  }

  const step = (d: number) => {
    const next = Math.max(0, season.watchedEps + d)
    onSetProgress(dragMax > 0 ? Math.min(next, dragMax) : next)
  }

  const canFillDone = season.status === 'done' && (finishTarget(season, work.type) ?? 0) > season.watchedEps
  const handleStatus = (s: Status) => {
    if (s === season.status && !(s === 'done' && canFillDone)) return
    if (s === 'dropped' && season.watchedEps > 0 && !confirmingDrop) {
      setConfirmingDrop(true)
      return
    }
    onStatus(s)
  }

  const pickCandidate = (it: BiliItem) => {
    onRelink(it)
    setRelinkKw(it.title)
    setRelinkOpen(false)
    setCoverBroken(false)
  }

  // 把手：上拉展开、下拉收起、点一下切换
  const grabStart = useRef<number | null>(null)
  const grabDelta = useRef(0)

  const onGrabDown = (e: React.PointerEvent) => {
    grabStart.current = e.clientY
    grabDelta.current = 0
    const move = (ev: PointerEvent) => {
      if (grabStart.current == null) return
      grabDelta.current = ev.clientY - grabStart.current
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      const d = grabDelta.current
      grabStart.current = null
      if (d < -28) setExpanded(true)
      else if (d > 28) setExpanded(false)
      else setExpanded((v) => !v)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const hasCover = !!coverUrl && !coverBroken

  return (
    <div className={inline ? "inline-detail" : "sheet-mask"} onClick={inline ? undefined : onClose}>
      <div
        className={`sheet${expanded ? ' expanded' : ''}`}
        ref={sheet}
        tabIndex={inline ? undefined : -1}
        onClick={(e) => {
          e.stopPropagation()
          if (menuOpen) setMenuOpen(false)
        }}
      >
        {inline ? (
          <button className="sheet-more detail-close" onClick={onClose} aria-label="关闭详情">×</button>
        ) : (
          <div
            className="sheet-grab-area"
            onPointerDown={onGrabDown}
            role="button"
            aria-label={expanded ? '收起' : '展开'}
          >
            <div className="sheet-grab" />
          </div>
        )}

        <button
          className="sheet-more"
          onClick={() => setMenuOpen((v) => !v)}
          aria-label="更多操作"
        >
          ⋯
        </button>

        {menuOpen && (
          <div className="sheet-menu">
            <button onClick={() => { setMenuOpen(false); onTogglePin() }}>
              {work.pinned ? '取消置顶' : '置顶到最前'}
            </button>
            <button onClick={() => { setMenuOpen(false); setRelinkOpen(true) }}>
              重新检索这一季
            </button>
            <button onClick={() => { setMenuOpen(false); setTotalOpen((v) => !v) }}>
              改总集数
            </button>
            {onRefreshDetails && (
              <button onClick={() => { setMenuOpen(false); void refreshDetails() }} disabled={refreshOutcome === 'refreshing'}>刷新原条目资料</button>
            )}
            {/* 多季作品从组头菜单进，这里只补单季那一档 */}
            {!multi && (
              <button onClick={() => { setMenuOpen(false); onCheckSeason() }}>
                按数据源核对这一季
              </button>
            )}
            <button onClick={() => { setMenuOpen(false); onEdit() }}>
              编辑资料
            </button>
            <button onClick={() => { setMenuOpen(false); onManageSeasons() }}>
              管理季度
            </button>
            <button
              className="danger"
              onClick={() => { setMenuOpen(false); setConfirmingDeleteSeason(true) }}
            >
              删除这一季
            </button>
          </div>
        )}

        {/*
         * 删除按层级分：
         * 这里是「作品」这一层，只删眼前这一季；整个系列属于「分组」，在列表的 ⋯ 里。
         * 以前这个按钮一步就把整部作品（含所有季）删了，用户以为只删了正在看的这一季。
         */}
        {refreshRequested && <div className="del-confirm">
          <p className="del-confirm-text">刷新《{work.title}》· {displayLabel(season)}的原来源资料，不会切换来源。</p>
          <div className="del-confirm-actions">
            <button type="button" className="data-btn" onClick={() => setRefreshRequested(false)}>取消</button>
            <button type="button" className="data-btn primary" disabled={!onRefreshDetails || refreshOutcome === 'refreshing'} onClick={() => { setRefreshRequested(false); void refreshDetails() }}>确认刷新本季资料</button>
          </div>
          {!onRefreshDetails && <p className="del-confirm-text">当前季度没有可以刷新的来源，请先关联条目。</p>}
        </div>}
        {confirmingDeleteSeason && (
          <div className="del-confirm">
            <p className="del-confirm-text">
              只删「{displayLabel(season)}」，作品《{work.title}》还留在库里。
              {seasonCount > 1 && (
                <>
                  <br />
                  要把这个系列的 {seasonCount} 季一起删，去列表那一组的 ⋯ 菜单。
                </>
              )}
            </p>
            <div className="del-confirm-actions">
              <button className="data-btn" onClick={() => setConfirmingDeleteSeason(false)}>
                取消
              </button>
              <button
                className="data-btn danger"
                onClick={() => { setConfirmingDeleteSeason(false); onDeleteSeason() }}
              >
                删除这一季
              </button>
            </div>
          </div>
        )}

        <div className="detail-grid">
          <div className="detail-main">
            <div className="hero">
              <button
                className={`hero-cover${hasCover ? ' zoomable' : ''}`}
                style={{ '--h': hueOf(work.coverSeed) } as CSSProperties}
                onClick={() => { if (hasCover) setCoverFull(true) }}
                aria-label={hasCover ? '查看大图' : undefined}
              >
                {hasCover
                  ? (
                    <img
                      src={coverSrc(coverUrl, season.source, 320, 440) ?? undefined}
                      alt=""
                      referrerPolicy="no-referrer"
                      onError={() => setCoverBroken(true)}
                    />
                  )
                  : initialOf(work.title)}
              </button>

              <div className="hero-info">
                <h2>
                  {work.title}
                  {multi && <span className="hero-season">{displayLabel(season)}</span>}
                </h2>
                <MediaLaunch key={season.id} kind="anime" {...animeLaunch(season, work, timeline)}
                  edition={multi ? displayLabel(season) : undefined} />
                <AskAssistant scope={{kind:'season',label:`${work.title} · ${displayLabel(season)}`,ids:[season.id]}} modal={!inline} />
                <div className="hero-lines">
                  <span>
                    {TYPE_LABEL[progressType]}
                    {work.yearSeason ? ` · ${work.yearSeason}` : ''}
                    {season.source === 'iqiyi' && youkuDetailPath(season.pageUrl) ? ' · 优酷平台编号' : ''}
                    {` · ${runState}`}
                  </span>
                  {(startedText || finishedText) && (
                    <span>{[startedText, finishedText].filter(Boolean).join(' · ')}</span>
                  )}
                  {/* 源里的总集数作为「预期」标签，不占进度分母的位置 */}
                  {showTotal && (
                    <span className="hero-expected">
                      <span className="tg expected" title="数据源给出的总集数">预期 {total} 集</span>
                    </span>
                  )}
                  {bgmSourceUrl && (
                    <span className="hero-source">
                      <a
                        href={bgmSourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="在 Bangumi 镜像站打开这一条"
                      >
                        Bangumi 源站<span aria-hidden="true">↗</span>
                      </a>
                    </span>
                  )}
                </div>
                {inline && seasons.length > 1 && (
                  <label className="detail-season-picker">
                    季度
                    <select value={season.id} onChange={(e) => onSelectSeason(e.target.value)}>
                      {seasons.map((s) => <option key={s.id} value={s.id}>{displayLabel(s)}</option>)}
                    </select>
                  </label>
                )}
              </div>
            </div>

            <div className="prog">
              <div className="prog-head">
                <div className="prog-num">
                  <b>{shownEp}</b>
                  <i>/ {denom ?? '?'}</i>
                </div>
                {!isMovie && (
                  <span
                    className="prog-updated"
                    title={showTotal ? '数据源当前实际更新到的集数；预期总集数见上方标签' : '当前实际更新到的集数'}
                  >
                    {season.airedEps != null
                      ? (finishedAired
                          ? <>共 <b>{season.airedEps}</b> 集</>
                          : <>已更新 <b>{season.airedEps}</b> 集</>)
                      : '更新集数未知'}
                  </span>
                )}
              </div>

              {season.sourceTotalEps != null && season.sourceTotalEps !== total && (
                <p className="prog-note">
                  来源标注 {season.sourceTotalEps} 集
                  {season.sourceTotalEps >= season.watchedEps && (
                    <button className="catchup-btn" onClick={onAdoptSourceTotal}>采用来源集数</button>
                  )}
                </p>
              )}

              <div
                className={`prog-bar${done ? ' done' : ''}${canDrag ? ' draggable' : ''}${dragEp != null ? ' dragging' : ''}`}
                ref={barRef}
                onPointerDown={onBarDown}
                role={canDrag ? 'slider' : undefined}
                aria-label={canDrag ? '拖动调整进度' : undefined}
                aria-valuemin={canDrag ? 0 : undefined}
                aria-valuemax={canDrag ? dragMax : undefined}
                aria-valuenow={canDrag ? shownEp : undefined}
              >
                <i style={{ width: `${pct}%` }} />
                {canDrag && <span className="prog-knob" style={{ left: `${pct}%` }} />}
              </div>

              {(note || canCatchUp) && (
                <p className="prog-note">
                  {note}
                  {canCatchUp && (
                    <button className="catchup-btn" onClick={() => onSetProgress(dragMax)}>
                      追平更新
                    </button>
                  )}
                </p>
              )}

              <div className="prog-btns">
                {isMovie ? (
                  <button
                    className={`step-btn plus wide${shownEp >= 1 ? ' on' : ''}`}
                    onClick={() => onSetProgress(shownEp >= 1 ? 0 : 1)}
                  >
                    {shownEp >= 1 ? '已看' : '标为已看'}
                  </button>
                ) : (
                  <>
                    <button
                      className="step-btn minus"
                      onClick={() => step(-1)}
                      disabled={season.watchedEps <= 0}
                      aria-label="减一集"
                    >
                      −
                    </button>
                    <button
                      className="step-btn plus"
                      onClick={() => step(1)}
                      disabled={atMax}
                    >
                      {/* 连载中到顶是「追平更新」，不是「最后一集」——后面还有没播的 */}
                      {atMax ? (showTotal ? '等更新' : '已到最后一集') : '+1'}
                    </button>
                  </>
                )}
              </div>
              <ResumeEditor season={season} isMovie={isMovie} onSave={onSetResume} />
              {connections}
            </div>

            {totalOpen && (
              <div className="relink-panel total-panel">
                <div className="relink-hint">
                  总集数是这一季的终点。连载中进度仍按「源里的已更新集数」算，不会被总集数拉长。
                </div>
                <div className="relink-row">
                  <input
                    className="relink-input"
                    type="number"
                    inputMode="numeric"
                    value={epsText}
                    onChange={(e) => setEpsText(e.target.value)}
                    onBlur={commitEps}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitEps()
                        setTotalOpen(false)
                      }
                    }}
                    placeholder="总集数"
                    aria-label="总集数"
                    autoFocus
                  />
                  <button
                    className="data-btn primary"
                    onClick={() => { commitEps(); setTotalOpen(false) }}
                  >
                    保存
                  </button>
                  <button
                    className="relink-cancel"
                    onClick={() => {
                      setEpsText(total == null ? '' : String(total))
                      setTotalOpen(false)
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {relinkOpen && (
              <div className="relink-panel">
                <div className="relink-hint">
                  选中的条目会替换「{displayLabel(season)}」的资料，不影响其他季
                </div>
                <div className="relink-row">
                  <input
                    className="relink-input"
                    value={relinkKw}
                    onChange={(e) => setRelinkKw(e.target.value)}
                    placeholder="搜索番名"
                    autoFocus
                  />
                  <button className="relink-cancel" onClick={() => setRelinkOpen(false)}>取消</button>
                </div>

                {searching && candidates.length === 0 && (
                  <div className="suggest-hint">正在检索四个来源…</div>
                )}
                {!searching && relaxed && candidates.length > 0 && (
                  <div className="suggest-hint">
                    原名搜不到，已按「{relaxed}」放宽
                  </div>
                )}
                {!searching && searchError && (
                  <div className="suggest-hint">
                    {searchError}
                    <button
                      className="retry-btn"
                      onClick={retry}
                    >
                      重试
                    </button>
                  </div>
                )}
                {!searching && !searchError && candidates.length === 0 && relinkKw.trim() !== '' && (
                  <div className="suggest-hint">
                    四个来源都没找到。试试只留关键词，比如去掉「第二季」「剧场版」。
                    <button className="retry-btn" onClick={retry}>
                      重试
                    </button>
                  </div>
                )}

                {candidates.map((it) => {
                  const sameSeason = sameSourceItem(season, it)
                  return (
                    <button key={sourceItemKey(it)} className="cand" onClick={() => pickCandidate(it)}>
                      <CandidateCover item={it} />
                      <span className="cand-body">
                        <span className="cand-title">{it.title}</span>
                        <span className="cand-meta">
                          {/* 标出来源：同一部片在两个源上名字和集数都可能不一样，不标就分不清 */}
                          {it.site ?? sourceName(it.source ?? 'bili')}
                          {sameSeason ? ' · 当前条目' : ''}
                          {youkuDetailPath(it.pageUrl) ? ' · 平台编号' : ''}
                          {' · '}
                          {it.indexShow || '集数未知'}
                          {it.yearSeason ? ` · ${it.yearSeason}` : ''}
                        </span>
                      </span>
                      <span className="cand-add">用它</span>
                    </button>
                  )
                })}
              </div>
            )}

            <div className="status-row">
              {STATUS_ORDER.map((s) => (
                <button
                  key={s}
                  className={`status-pill${season.status === s ? ' on' : ''}${confirmingDrop && s === 'dropped' ? ' warn' : ''}`}
                  title={s === 'done' && canFillDone ? '补齐看完进度' : undefined}
                  onClick={() => handleStatus(s)}
                >
                  {s === 'dropped' && confirmingDrop ? '确认弃掉' : STATUS_LABEL[s]}
                </button>
              ))}
            </div>

            {confirmingDrop && (
              <p className="drop-warn">弃掉会清空进度 {season.watchedEps}，再点一次「确认弃掉」</p>
            )}
          </div>

          <SeasonDataCard season={season} outcome={refreshOutcome} onRefresh={onRefreshDetails ? () => void refreshDetails() : undefined} />
        </div>

        {(expanded || (inline && (!isMovie || !!season.episodes?.length))) && (
          <div className="ep-block">
            <div className="block-label">分集</div>
            {season.episodes && season.episodes.length > 0 ? (
              <div className="ep-list">
                {season.episodes.map((e) => {
                  const seen = e.no <= season.watchedEps
                  return (
                    <button
                      key={e.no}
                      className={`ep-row${seen ? ' seen' : ''}`}
                      disabled={seen}
                      onClick={() => onSetProgress(e.no)}
                    >
                      <span className="ep-no">{e.no}</span>
                      <span className="ep-name">{e.title || '暂无标题'}</span>
                      {!seen && season.resume?.episode === e.no && season.status !== 'done' && season.status !== 'dropped' && (
                        <span className="ep-resume">续看 {formatResumeTime(season.resume.seconds)}</span>
                      )}
                    </button>
                  )
                })}
              </div>
            ) : (
              <p className="ep-empty">
                暂无分集资料。
              </p>
            )}
          </div>
        )}
      </div>

      {coverFull && coverUrl && (
        <div
          className="cover-viewer"
          style={{ backgroundImage: `url("${coverSrc(coverUrl, season.source, 240, 320) ?? ''}")` }}
          onClick={(e) => { e.stopPropagation(); setCoverFull(false) }}
        >
          <img
            src={coverSrc(coverUrl, season.source, 1080, 1500) ?? undefined}
            alt={work.title}
            referrerPolicy="no-referrer"
          />
        </div>
      )}
    </div>
  )
}
