import { useMemo, useState } from 'react'
import { progressBitsForSeason, seasonProgressType } from '@/lib/runstate'
import { youkuDetailPath } from '@/lib/source'
import MediaLaunch from './MediaLaunch'
import { animeLaunch } from '@/lib/mediaLaunch'
import { readBiliTimeline } from '@/lib/updateCalendar'
import { displayLabel } from '@/lib/series'
import type { SeasonRow, Work } from '@/types'

interface Props {
  work: Work
  /** 这部作品的所有季（不受当前分类/筛选影响） */
  rows: SeasonRow[]
  onClose: () => void
  onOpenSeason: (seasonId: string) => void
  onSetProgress: (row: SeasonRow, ep: number) => void
}

/**
 * 季度总览：把一部作品的每一季、每一集摊开在一屏里。
 *
 * 详情页只看得到当前那一季的分集；多季作品想知道「第三季第 12 集叫什么、
 * 各季分别记到哪里」，得来回切三次。这里一次给全。
 * 季名一定带「第 N 季」——label 可能叫「柱训练篇」，光看篇名不知道是第几季。
 */
export default function SeasonOverview({
  work,
  rows,
  onClose,
  onOpenSeason,
  onSetProgress,
}: Props) {
  const [timeline] = useState(readBiliTimeline)
  const seasons = useMemo(
    () => [...rows].sort((a, b) => a.season.order - b.season.order),
    [rows]
  )

  const sum = useMemo(() => {
    let updated = 0
    let planned = 0
    let watched = 0
    let unknown = 0
    let main = 0
    let extra = 0
    for (const r of seasons) {
      // 番外不占季号，单独计数：三季正片 + 两条番外不是「5 季」
      if (r.season.kind === 'extra') extra += 1
      else main += 1
      const progress = progressBitsForSeason(r.season, work.type)
      watched += progress.watchedEps
      // 已播未知时不能用预计总集数代替；不改变进度计算或记集上限。
      if (progress.airedEps == null) unknown += 1
      else updated += progress.airedEps
      planned += progress.totalEps ?? 0
    }
    return { updated, planned, watched, unknown, main, extra }
  }, [seasons, work.type])

  return (
    <div className="merge-confirm-mask" onClick={onClose}>
      <div className="merge-confirm ov-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="trash-head">
          <h3>{work.title}</h3>
          <button className="merge-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="merge-confirm-hint">
          共 {sum.main} 季
          {sum.extra > 0 ? ` · ${sum.extra} 条番外` : ''}
          {sum.unknown < seasons.length ? ` · 已播 ${sum.updated} 集` : ''}
          {sum.planned > 0 && sum.planned !== sum.updated ? ` · 已知总集数 ${sum.planned} 集` : ''}
          {sum.unknown > 0 ? ` · ${sum.unknown} 条已播未知` : ''}
          {' · '}已看 {sum.watched} 集
        </p>

        <div className="ov-list">
          {seasons.map((r) => {
            const s = r.season
            const eps = s.episodes ?? []
            const movie = seasonProgressType(work.type, s) === 'movie'
            const progress = progressBitsForSeason(s, work.type)
            const planned = !movie && s.totalEps != null && (s.airedEps == null || s.airedEps < s.totalEps) ? s.totalEps : null
            // label 有时是「柱训练篇」这种篇名，季号单独标出来才不含糊；
            // 空名（数据源标题里就没有季名）和纯序号都只显示「第 N 季」
            const plainLabel = !s.label?.trim() || /^第\s*\d+\s*季$/.test(s.label.trim())
            /*
             * 番外不叫「第 4 季」：它跟正片在同一组，但不占季号，
             * 直接显示自己的名字（元初山番外篇），没名字才退回「番外」。
             */
            const isExtra = s.kind === 'extra'
            return (
              <section key={s.id} className="ov-season">
                <div className="ov-season-head">
                  <button className="ov-season-name" onClick={() => onOpenSeason(s.id)}>
                    <b>{isExtra ? s.label?.trim() || '番外' : s.source === 'iqiyi' && youkuDetailPath(s.pageUrl) ? '优酷平台编号' : `第 ${s.order} 季`}</b>
                    {!isExtra && !plainLabel && s.label && <span className="ov-label">{s.label}</span>}
                    <span className="ov-meta">
                      {movie ? (progress.watchedEps ? '已看' : '已收录') : `已播 ${s.airedEps ?? '?'} 集 · 已看 ${progress.watchedEps} 集`}
                      {planned != null && ` · 预期 ${planned} 集`}
                    </span>
                  </button>
                  <button
                    className="ov-go"
                    onClick={() => onOpenSeason(s.id)}
                    aria-label={`打开${isExtra ? s.label?.trim() || '番外' : `第 ${s.order} 季`}详情`}
                  >
                    详情 ›
                  </button>
                </div>

                <MediaLaunch kind="anime" {...animeLaunch(s, work, timeline)} edition={displayLabel(s)} />

                {eps.length > 0 ? (
                  <div className="ep-list">
                    {eps.map((e) => {
                      const seen = e.no <= s.watchedEps
                      return (
                        <button
                          key={e.no}
                          className={`ep-row${seen ? ' seen' : ''}`}
                          disabled={seen}
                          onClick={() => onSetProgress(r, e.no)}
                        >
                          <span className="ep-no">{e.no}</span>
                          <span className="ep-name">{e.title || '暂无标题'}</span>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="ep-empty">暂无分集资料。</p>
                )}
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
}
