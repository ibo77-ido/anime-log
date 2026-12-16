import { memo, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { Season, SeasonRow } from '@/types'
import { REGION_LABEL, TYPE_LABEL } from '@/types'
import { epCeiling, movieProgress, percentOf, progressDenom, progressDone, runStateOf, seasonProgressType } from '@/lib/runstate'
import { coverSrc, hueOf, initialOf } from '@/lib/cover'
import { displayLabel } from '@/lib/series'
import Odometer from './Odometer'

interface Props {
  row: SeasonRow
  onOpen: (workId: string, seasonId: string) => void
  onCommit: (row: SeasonRow, delta: number) => void
  /** 多季分组时作品名已经在组头上，行内只显示季名 */
  compact?: boolean
  selectMode?: boolean
  picked?: boolean
  onPickToggle?: (seasonId: string, range: boolean) => void
  /** 键盘光标停在这一行 */
  cursor?: boolean
  located?: boolean
  current?: boolean
  /** 在追且超过 30 天没有观看 */
  stale?: boolean
  /**
   * 显示产地标签。
   * 只在「不分产地」时传 true：已经筛了国产，每行再写一遍「国产」是噪音。
   */
  showRegion?: boolean
}

/** 长按后每 150ms 自动走一格；＋ 和 − 用同一套 */
const HOLD_DELAY = 320
const HOLD_INTERVAL = 150

type Dir = 1 | -1

export default memo(function Row({ row, onOpen, onCommit, compact = false, selectMode = false, picked = false, onPickToggle, cursor = false, located = false, current = false, stale = false, showRegion = false }: Props) {
  const { work, season, multi } = row
  const coverUrl = season.coverUrl ?? work.coverUrl
  const [burst, setBurst] = useState(0)
  const burstRef = useRef(0)
  const holdTimer = useRef<number | null>(null)
  const repeatTimer = useRef<number | null>(null)
  const [popping, setPopping] = useState(false)
  const [coverBroken, setCoverBroken] = useState(false)
  /** 缩略图 404 时退回原图再试一次 */
  const [thumbFailed, setThumbFailed] = useState(false)
  /** 按下时往外扩的圈，可以叠着来 */
  const [ripples, setRipples] = useState<number[]>([])
  /** 落库后往上飘的 +N */
  const [pops, setPops] = useState<{ id: number; n: number }[]>([])
  const fxSeq = useRef(0)

  const spawnRipple = () => {
    fxSeq.current += 1
    const id = fxSeq.current
    setRipples((r) => [...r.slice(-2), id])
    window.setTimeout(() => setRipples((r) => r.filter((x) => x !== id)), 660)
  }

  const spawnPop = (n: number) => {
    fxSeq.current += 1
    const id = fxSeq.current
    setPops((p) => [...p, { id, n }])
    window.setTimeout(() => setPops((p) => p.filter((x) => x.id !== id)), 840)
  }

  const clearTimers = () => {
    if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null }
    if (repeatTimer.current) { clearInterval(repeatTimer.current); repeatTimer.current = null }
  }

  const detachRef = useRef<(() => void) | null>(null)

  useEffect(() => () => {
    clearTimers()
    detachRef.current?.()
  }, [])

  const setBurstBoth = (n: number) => {
    burstRef.current = n
    setBurst(n)
  }

  /** 每个方向最多能走几格：加看剩余集数，减看已看集数 */
  /** 能记到第几集：已播优先，其次总集数（和写库时的钳制同源） */
  const progressType = seasonProgressType(work.type, season)
  const isMovie = progressType === 'movie'
  const watched = isMovie ? movieProgress(season, season.watchedEps) : season.watchedEps
  const ceilingOf = (): number | null => isMovie ? 1 : epCeiling(season)

  const capOf = (dir: Dir): number => {
    if (dir < 0) return watched
    const ceil = ceilingOf()
    return ceil != null ? Math.max(0, ceil - watched) : Number.POSITIVE_INFINITY
  }

  /** 手势结束：commit 为 true 才落库 */
  const endGesture = (commitIt: boolean) => {
    clearTimers()
    detachRef.current?.()
    detachRef.current = null
    const n = burstRef.current
    setBurstBoth(0)
    if (!commitIt || n === 0) return
    if (n > 0) {
      setPopping(true)
      spawnPop(n)
      window.setTimeout(() => setPopping(false), 240)
    }
    onCommit(row, n)
  }

  /** dir=1 连加，dir=-1 连减。按住不放就一直走，到头为止 */
  const startHold = (e: React.PointerEvent, dir: Dir) => {
    e.stopPropagation()
    if (!e.isPrimary || e.button !== 0) return
    if (season.status === 'dropped') return
    if (detachRef.current) return

    const cap = capOf(dir)
    if (cap <= 0) return

    spawnRipple()
    setBurstBoth(dir)
    holdTimer.current = window.setTimeout(() => {
      repeatTimer.current = window.setInterval(() => {
        const next = burstRef.current + dir
        setBurstBoth(dir > 0 ? Math.min(next, cap) : Math.max(next, -cap))
      }, HOLD_INTERVAL)
    }, HOLD_DELAY)

    // 手指可能滑出按钮范围，所以把抬起监听到 window 上，确保一定能收到
    const up = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) endGesture(true) }
    const cancelEv = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) endGesture(false) }
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancelEv)
    detachRef.current = () => {
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancelEv)
    }
  }

  const clickStep = (e: React.MouseEvent, dir: Dir) => {
    e.stopPropagation()
    if (e.detail === 0) onCommit(row, dir) // 键盘或辅助技术没有 pointerdown
  }

  const shown = isMovie ? Math.min(1, watched + burst) : Math.max(0, watched + burst)
  const total = isMovie ? 1 : season.totalEps
  const ceiling = ceilingOf()
  /** 已经记到能记的最上限（播完就是看完，没播完就是追平） */
  const atMax = ceiling != null && watched >= ceiling
  const caughtUp = !isMovie && atMax && (total == null || season.watchedEps < total)
  /** 长按到满集时立刻转金色，不用等落库 */
  const done = progressDone(season, progressType, shown)

  /** TV / 连载中 · 5/50 这类标签，和详情页共用同一套文案；分母是实际已更新集数 */
  const run = runStateOf({
    type: progressType,
    totalEps: total,
    airedEps: season.airedEps,
    watchedEps: watched,
  })

  /** 分母：知道总集数用总集数，连载中终点未知就退到已播集数 */
  const denom = isMovie ? 1 : progressDenom(season)
  const percent = percentOf(season, progressType, shown)
  /** 源里的总集数原样做成标签；连载中不混进进度数字 */
  const showTotal = !isMovie && total != null && (season.airedEps == null || season.airedEps < total)

  return (
    <div
      aria-current={current || undefined}
      data-pick-row={season.id}
      role={selectMode ? 'checkbox' : undefined}
      aria-checked={selectMode ? picked : undefined}
      tabIndex={selectMode ? 0 : located ? -1 : undefined}
      className={`row${work.pinned ? ' pinned' : ''}${selectMode ? ' picking' : ''}${picked ? ' picked' : ''}${cursor ? ' cursor' : ''}${located ? ' doctor-located' : ''}${stale ? ' stale' : ''}${done ? ' done' : ''}`}
      onClick={(e) => {
        if (selectMode) {
          onPickToggle?.(season.id, e.shiftKey)
          return
        }
        onOpen(work.id, season.id)
      }}
    >
      <div className="coverwrap">
        <div
          className="cover"
          style={{ '--h': hueOf(work.coverSeed) } as CSSProperties}
        >
          {coverUrl && !coverBroken
            ? (
              <img
                src={
                  // 缩略参数（@240w_320h）在部分图上会 404，失败一次就退回原图
                  (thumbFailed ? coverUrl : coverSrc(coverUrl, season.source)) ?? undefined
                }
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => {
                  if (!thumbFailed && coverSrc(coverUrl, season.source) !== coverUrl) {
                    setThumbFailed(true)
                  } else {
                    setCoverBroken(true)
                  }
                }}
              />
            )
            : initialOf(work.title)}
        </div>
        {/* 勾选圈浮在封面角上：不占栅格列，进出多选态整行不会横移 */}
        {selectMode && (
          <span className={`row-check${picked ? ' on' : ''}`} aria-hidden="true">
            {picked ? '✓' : ''}
          </span>
        )}
      </div>

      <div className="body">
        <div className="title">
          {/*
            季名是纯序号（「第 3 季」）时按当前季号显示：序号是位置，位置变了它就该跟着变。
            这里只在显示时算，不改库里的值——缺了中间几季时，「第 3 季」是有效信息，
            按位置改写成「第 2 季」就等于编数据了。
          */}
          {compact ? shownLabel(season) : work.title}
          {!compact && multi && <span className="season">{shownLabel(season)}</span>}
        </div>
        <div className="meta">
          <span className="tg">{TYPE_LABEL[progressType]}</span>
          {/* 没标注的不显示标签，留空比写「未知」干净 */}
          {showRegion && work.origin && (
            <span className={`tg region ${work.origin}`}>{REGION_LABEL[work.origin]}</span>
          )}
          <span className={`tg state ${run.tone}`}>{run.text}</span>
          {showTotal && (
            <span className="tg expected" title="数据源给出的总集数">预期 {total} 集</span>
          )}
        </div>
        <div className="progress">
          {/* 总集数未知时也占一条虚线轨道，数字才不会孤零零飘到最右边 */}
          {percent != null ? (
            <div className="track">
              <i style={{ width: isMovie ? `${percent}%` : `max(${percent}%, 7px)` }} />
            </div>
          ) : (
            <div className="track unknown">
              <i />
            </div>
          )}
          {denom != null && (
            <span className="num">
              <Odometer value={shown} digits={String(denom).length} />
              <span className="num-tot">/{denom}</span>
            </span>
          )}
          {!isMovie && denom == null && (
            <span className="num">
              <Odometer value={shown} />
            </span>
          )}
        </div>
      </div>

      {season.status !== 'dropped' && !selectMode && (
        <div className="stepper">
          {ripples.map((id) => (
            <i key={`r${id}`} className="step-ripple" />
          ))}
          {pops.map((f) => (
            <i key={`p${f.id}`} className="pop-num">
              +{f.n}
            </i>
          ))}
          {/* 一直在这儿，没记过时只是按住没反应；藏起来会让人以为没这功能 */}
          <button
            className="step-minus"
            disabled={watched <= 0}
            onPointerDown={(e) => startHold(e, -1)}
            onClick={(e) => clickStep(e, -1)}
            title={watched <= 0 ? '还没记过，没什么可退的' : '点一下退一集，按住可以连退'}
            aria-label="退一集"
          >
            −
          </button>
          <button
            className={`bump${popping ? ' pop' : ''}${atMax ? ' done' : ''}${caughtUp ? ' waiting' : ''}`}
            disabled={atMax}
            onPointerDown={(e) => startHold(e, 1)}
            onClick={(e) => clickStep(e, 1)}
            title={atMax ? (caughtUp ? '已经追平更新了，等下一集' : '已经是最后一集了') : '点一下记一集，按住可以连加'}
            aria-label={`记录一集，当前 ${season.watchedEps}`}
          >
            {burst > 1 ? `+${burst}` : caughtUp ? '等更新' : '+1'}
          </button>
        </div>
      )}
    </div>
  )
})

/**
 * 这一季该显示成什么名字。
 *
 * 「第 3 季」这种季名是对序号本身的复述——收录时是第 3 个、合并重排后可能排在第二，
 * 那时候再显示「第 3 季」就和左边那个「第 2 季」的粗体标题对不上了。
 *
 * 空季名同理：收录时数据源的标题里没有季名（《沧元图》就只有《沧元图》），
 * 库里就存空着，显示时才按当前季号补——写进库就变成了「数据」，再合并又要去改它。
 * 纯序号和空名一律按当前 order 显示；「柱训练篇」「第二季」这类真名字原样显示。
 */
function shownLabel(s: Season): string {
  return displayLabel(s)
}
