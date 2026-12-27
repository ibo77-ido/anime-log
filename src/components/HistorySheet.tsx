import { useId, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChevronRight, History, Pencil } from 'lucide-react'
import AskAssistant from '@/components/AskAssistant'
import { db } from '@/db'
import { applicableBackfills, prepareBackfill } from '@/lib/backfill'
import { applyProgress, setLogWatchDate } from '@/lib/progress'
import { displayLabel } from '@/lib/series'
import { monthEpisodes } from '@/lib/stats'
import { buildReview } from '@/lib/review'
import {
  clockOf,
  filterLogs,
  groupTimeline,
  sortLogs,
  SOURCE_LABEL,
  type LogRange,
} from '@/lib/timeline'
import { compactDate, dateKeyOf, parseWatchDate, toInputValue, watchDateOf } from '@/lib/watchdate'
import { useLive } from '@/lib/useLive'
import DateInput from '@/components/DateInput'
import type { ProgressLog } from '@/types'
import './historySheet.css'

interface Props {
  initialSeasonId?: string
  initialReview?: boolean
  onClose: () => void
  onOpenSeason: (seasonId: string) => void
  onToast: (message: string) => void
}

const RANGE_LABEL: Record<LogRange, string> = {
  all: '全部',
  week: '近 7 天',
  month: '本月',
}

const PAGE = 60

interface BackfillRow {
  id: number
  ep: string
  date: string
}

const newRow = (id: number): BackfillRow => ({
  id,
  ep: '',
  date: toInputValue({ ts: Date.now(), precision: 'day' }),
})

const EMPTY_LOGS: ProgressLog[] = []

// 列表末尾展开编辑时，让操作区进入滚动视口。
function reveal(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' })
}

/** 观看记录可改日期、补记进度，不在这里撤销历史操作。 */
export default function HistorySheet({ onClose, onOpenSeason, onToast, initialSeasonId, initialReview }: Props) {
  // 这里用全量作品（含回收站），免得删掉的作品在记录里变成空白
  const loadedWorks = useLive(() => db.works.toArray())
  const loadedSeasons = useLive(() => db.seasons.toArray())
  const loadedLogs = useLive(() => db.logs.toArray())
  const ready = !!(loadedLogs && loadedWorks && loadedSeasons)
  const works = loadedWorks ?? []
  const seasons = loadedSeasons ?? []
  const logs = loadedLogs ?? EMPTY_LOGS
  const titleId = useId()
  const list = useRef<HTMLDivElement>(null)
  const dateButton = useRef<HTMLButtonElement>(null)
  const [view, setView] = useState<'log' | 'review'>(initialReview ? 'review' : 'log')
  const [range, setRange] = useState<LogRange>('all')
  const [limit, setLimit] = useState(PAGE)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [editError, setEditError] = useState('')
  const [saving, setSaving] = useState<'edit' | 'backfill' | null>(null)

  const [backfillOpen, setBackfillOpen] = useState(false)
  const [bfSeasonId, setBfSeasonId] = useState('')
  const [bfRows, setBfRows] = useState<BackfillRow[]>([newRow(1)])
  const [bfError, setBfError] = useState('')
  const rowSeq = useRef(1)
  const lastEpisode = useRef<HTMLInputElement>(null)

  const scoped = useMemo(() => initialSeasonId ? logs.filter(log => log.seasonId === initialSeasonId) : logs, [logs, initialSeasonId])
  const filtered = useMemo(() => filterLogs(scoped, range), [scoped, range])
  const monthly = useMemo(() => monthEpisodes(logs), [logs])
  const scopeIds = useMemo(() => [...new Set(filtered.map(log => log.seasonId))], [filtered])
  /*
   * 先按观看日期排好再切页。直接 slice 原数组切到的是「写入顺序」的下一段——
   * 补记或改过日期的记录会错位，「再显示 60 条」看到的可能不是最新的那些。
   */
  const ordered = useMemo(() => sortLogs(filtered), [filtered])
  const page = useMemo(() => ordered.slice(0, limit), [ordered, limit])
  const nextDate = ordered[limit] && dateKeyOf(watchDateOf(ordered[limit]))
  const days = useMemo(
    () => groupTimeline(page, works, seasons),
    [page, works, seasons]
  )

  const review = useMemo(
    () => view === 'review' ? buildReview(logs, seasons, works) : [],
    [view, logs, seasons, works]
  )
  const workById = useMemo(() => new Map(works.map((w) => [w.id, w])), [works])
  const pickable = useMemo(
    () => !backfillOpen ? [] : seasons
      .filter((s) => !workById.get(s.workId)?.deletedAt)
      .sort((a, b) => {
        const ta = workById.get(a.workId)?.title ?? ''
        const tb = workById.get(b.workId)?.title ?? ''
        return ta.localeCompare(tb, 'zh-CN') || a.order - b.order
      }),
    [backfillOpen, seasons, workById]
  )

  const changeRange = (next: LogRange) => {
    setRange(next)
    setLimit(PAGE)
    setEditingId(null)
    if (list.current) list.current.scrollTop = 0
  }

  const toggleBackfill = () => {
    setBackfillOpen(!backfillOpen)
    setBfError('')
    if (!backfillOpen && list.current) list.current.scrollTop = 0
  }

  const startEdit = (log: ProgressLog) => {
    setDraft(toInputValue(watchDateOf(log)))
    setEditingId(log.id)
    setEditError('')
  }

  const cancelEdit = () => {
    setEditingId(null)
    dateButton.current?.focus({ preventScroll: true })
  }

  const saveEdit = async (log: ProgressLog) => {
    if (saving) return
    const wd = parseWatchDate(draft)
    if (!wd) {
      setEditError('日期没认出来，换一个试试')
      return
    }
    setSaving('edit')
    setEditError('')
    try {
      await setLogWatchDate(log.id, wd.ts, wd.precision)
      setEditingId(null)
      onToast('观看日期已改')
    } catch {
      setEditError('观看日期未能保存，请重试。')
    } finally {
      setSaving(null)
    }
  }

  const addRow = () => {
    const row = newRow(++rowSeq.current)
    setBfRows((rows) => [...rows, row])
    setBfError('')
    requestAnimationFrame(() => {
      lastEpisode.current?.focus({ preventScroll: true })
      lastEpisode.current?.scrollIntoView({ block: 'center' })
    })
  }

  const updateRow = (id: number, patch: Partial<Pick<BackfillRow, 'ep' | 'date'>>) => {
    setBfRows(rows => rows.map(r => r.id === id ? { ...r, ...patch } : r))
    setBfError('')
  }

  const saveBackfill = async () => {
    if (saving) return
    const s = pickable.find((x) => x.id === bfSeasonId)
    if (!s) {
      setBfError('先选作品 / 季')
      return
    }

    // 先全部校验并排序，避免写了一半才报错留下脏日志
    const prepared = prepareBackfill(bfRows)
    if (prepared.error) {
      setBfError(prepared.error)
      return
    }
    const { apply, skipped } = applicableBackfills(prepared.items, s.watchedEps)
    if (!apply.length) {
      setBfError(`当前已经记到第 ${s.watchedEps} 集，补记要填更大的集数`)
      return
    }

    let current = s.watchedEps
    let saved = 0
    setSaving('backfill')
    setBfError('')
    try {
      for (const p of apply) {
        const res = await applyProgress({
          seasonId: s.id,
          toEp: p.ep,
          source: 'backfill',
          watchedAt: p.wd.ts,
          datePrecision: p.wd.precision,
        })
        if (res) {
          current = res.to
          saved += 1
        }
      }
    } catch {
      setBfError(saved ? `已补记 ${saved} 笔，其余未能保存，请核对进度后重试。` : '补记未能保存，请重试。')
      return
    } finally {
      setSaving(null)
    }

    if (!saved) {
      setBfError('进度没有变化，请检查当前进度和已播集数。')
      return
    }
    setBackfillOpen(false)
    setBfRows([newRow(++rowSeq.current)])
    if (list.current) list.current.scrollTop = 0
    onToast(
      `补记了 ${saved} 笔 · 到第 ${current} 集` +
      (skipped.length ? ` · 跳过 ${skipped.length} 笔重复集数` : '')
    )
  }

  const rangeEmpty = range !== 'all' && scoped.length > 0
  const canBackfill = seasons.some(s => !workById.get(s.workId)?.deletedAt)

  return (
    <div className="merge-confirm-mask hist-mask" onClick={onClose}>
      <div
        className="merge-confirm hist-sheet"
        role="dialog"
        aria-labelledby={titleId}
        data-compact={ready && view === 'log' && !scoped.length && !backfillOpen}
        onClick={e => e.stopPropagation()}
      >
        <div className="trash-head">
          <h3 id={titleId}><History size={20} aria-hidden="true" />观看记录</h3>
          <AskAssistant modal scope={{ kind: 'native', label: `观看记录 · ${range}`, ids: scopeIds }} />
          <button type="button" className="merge-close" onClick={onClose} aria-label="关闭" autoFocus>×</button>
        </div>
        {ready && (
          <p className="merge-confirm-hint">
            {initialSeasonId && '全库'}共 <b>{logs.length}</b> 条 · 本月看了 <b>{monthly}</b> 集
          </p>
        )}

        <div className="hist-tabs" role="group" aria-label="观看记录视图">
          <button
            className={`hist-tab${view === 'log' ? ' on' : ''}`}
            aria-pressed={view === 'log'}
            onClick={() => setView('log')}
          >
            <span>记录</span>
          </button>
          <button
            className={`hist-tab${view === 'review' ? ' on' : ''}`}
            aria-pressed={view === 'review'}
            onClick={() => setView('review')}
          >
            <span>回顾</span>
          </button>
        </div>

        {!ready ? (
          <p className="hist-empty" role="status">正在读取观看记录…</p>
        ) : view === 'log' ? (
          <>
            <div className="hist-filters" role="group" aria-label="观看日期范围">
              {(Object.keys(RANGE_LABEL) as LogRange[]).map(k => (
                <button
                  key={k}
                  className={`lt-chip${range === k ? ' on' : ''}`}
                  aria-pressed={range === k}
                  disabled={saving === 'edit'}
                  onClick={() => changeRange(k)}
                >
                  {RANGE_LABEL[k]}
                </button>
              ))}
              <button
                className={`lt-chip hist-backfill-btn${backfillOpen ? ' on' : ''}`}
                aria-expanded={backfillOpen}
                disabled={saving === 'backfill'}
                onClick={toggleBackfill}
              >
                ＋ 补记
              </button>
            </div>

            <div className="hist-list" ref={list}>
              {backfillOpen && (pickable.length ? (
                <fieldset className="hist-backfill" disabled={!!saving} aria-label="补记观看进度">
                  <p>按观看日期从早到晚补记，只记录超过当前进度的集数。</p>
                  <select aria-label="选作品 / 季" value={bfSeasonId} onChange={e => { setBfSeasonId(e.target.value); setBfError('') }}>
                    <option value="">选作品 / 季</option>
                    {pickable.map(s => (
                      <option key={s.id} value={s.id}>
                        {workById.get(s.workId)?.title} · {displayLabel(s)}（记到 {s.watchedEps}）
                      </option>
                    ))}
                  </select>
                  {bfRows.map((row, i) => (
                    <div key={row.id} className="bf-row" role="group" aria-label={`第 ${i + 1} 笔观看进度与日期`}>
                      <div className="bf-row-head">
                        <span>第 {i + 1} 笔</span>
                        {bfRows.length > 1 && (
                          <button
                            className="bf-remove"
                            onClick={() => {
                              setBfRows(rows => rows.filter(r => r.id !== row.id))
                              setBfError('')
                            }}
                          >
                            删掉
                          </button>
                        )}
                      </div>
                      <input
                        ref={i === bfRows.length - 1 ? lastEpisode : undefined}
                        type="number"
                        min="1"
                        inputMode="numeric"
                        aria-label={`第 ${i + 1} 笔看到第几集`}
                        value={row.ep}
                        placeholder="看到第几集"
                        onChange={e => updateRow(row.id, { ep: e.target.value })}
                      />
                      <DateInput value={row.date} onChange={date => updateRow(row.id, { date })} />
                    </div>
                  ))}
                  <button className="bf-add" onClick={addRow}>＋ 再加一笔</button>
                  {bfError && <p ref={reveal} className="hist-err" role="alert">{bfError}</p>}
                  <button className="hist-save" onClick={saveBackfill}>
                    {saving === 'backfill' ? '补记中…' : `记上这 ${bfRows.length} 笔`}
                  </button>
                </fieldset>
              ) : (
                <p className="hist-empty" role="status">还没有可补记的作品，请先在番库添加作品。</p>
              ))}

              {initialSeasonId && filtered.length > 0 && <p className="hist-scope">仅显示本季 · {filtered.length} 条</p>}
              {days.map(day => (
                <section key={day.key} className="hist-day">
                  <h4 className="hist-day-head">
                    <CalendarDays size={15} aria-hidden="true" />
                    <time dateTime={day.key}>{day.label}</time>
                    <span className="hist-count">{day.key === nextDate ? '已显示 ' : ''}{day.entries.length} 条</span>
                    {day.gained > 0 && day.key !== nextDate && <span className="hist-gained">+{day.gained} 集</span>}
                  </h4>
                  {day.entries.map(e => {
                    const { log, date, title, sub, delta } = e
                    const editing = editingId === log.id
                    const progress = `${log.fromEp} → ${log.toEp} 集`
                    return (
                      <div key={log.id} className="hist-item">
                        <button
                          className="hist-time"
                          ref={editing ? dateButton : undefined}
                          aria-label={`修改观看日期：${day.label}，${title} ${sub} ${progress}`}
                          aria-expanded={editing}
                          disabled={saving === 'edit'}
                          title="修改观看日期"
                          onClick={() => editing ? cancelEdit() : startEdit(log)}
                        >
                          <Pencil size={13} aria-hidden="true" />{compactDate(date)}
                        </button>
                        <button className="hist-entry" disabled={editing} onClick={() => onOpenSeason(log.seasonId)}>
                          <span className="hist-main">
                            <b title={title}>{title}</b>
                            <i>
                              {sub && <span>{sub}</span>}
                              <span>{progress}</span>
                              <span>{SOURCE_LABEL[log.source]}</span>
                              {log.source === 'backfill' && <span>记于 {clockOf(log.at)}</span>}
                            </i>
                          </span>
                          <span className={`hist-delta${delta <= 0 ? ' down' : ''}`}>
                            {log.source === 'reset' ? '清零' : delta > 0 ? `+${delta}` : delta}
                          </span>
                          <ChevronRight size={16} aria-hidden="true" />
                        </button>
                        {editing && (
                          <fieldset className="hist-edit" ref={reveal} disabled={!!saving} aria-label="修改观看日期">
                            <p>修改观看日期，不改变集数。</p>
                            <DateInput value={draft} onChange={v => { setDraft(v); setEditError('') }} quick />
                            {editError && <p ref={reveal} className="hist-err" role="alert">{editError}</p>}
                            <div className="hist-edit-actions">
                              <button onClick={() => saveEdit(log)}>{saving === 'edit' ? '保存中…' : '保存'}</button>
                              <button onClick={cancelEdit}>取消</button>
                            </div>
                          </fieldset>
                        )}
                      </div>
                    )
                  })}
                </section>
              ))}
              {!filtered.length && !backfillOpen && (
                <div className="hist-empty" role="status">
                  <CalendarDays size={30} aria-hidden="true" />
                  <b>{rangeEmpty ? `${RANGE_LABEL[range]}没有观看记录` : `${initialSeasonId ? '本季' : ''}还没有观看记录`}</b>
                  {rangeEmpty ? (
                    <button onClick={() => changeRange('all')}>查看全部记录</button>
                  ) : (
                    <>
                      <p>{canBackfill ? '在番库点「+1」，这里就会记下观看进度。' : '先在番库添加作品，再点「+1」记录进度。'}</p>
                      {canBackfill && <button onClick={toggleBackfill}>补记以前看的</button>}
                    </>
                  )}
                </div>
              )}
              {filtered.length > limit && (
                <button className="hist-more" onClick={() => setLimit(n => n + PAGE)}>
                  再显示 {Math.min(PAGE, filtered.length - limit)} 条
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="hist-review">
            {review.map((r) => (
              <section key={r.key} className="rv-card">
                <div className="rv-head">
                  <b>{r.label}</b>
                  <span className="rv-sub">{r.sub}</span>
                </div>
                <div className="rv-stats">
                  <div className="rv-stat"><b>{r.episodes}</b><span>看了几集</span></div>
                  <div className="rv-stat"><b>{r.finished}</b><span>看完</span></div>
                  <div className="rv-stat"><b>{r.added}</b><span>新收</span></div>
                  <div className="rv-stat"><b>{r.activeDays}</b><span>活跃天数</span></div>
                </div>
                {r.top.length > 0 && (
                  <div className="rv-top">
                    {r.top.map((t, i) => (
                      <div key={i} className="rv-top-row">
                        <i className={`rv-rank${i === 0 ? ' first' : ''}`}>{i + 1}</i>
                        <span className="rv-top-title">{t.title}</span>
                        <span className="rv-top-eps">{t.episodes} 集</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
