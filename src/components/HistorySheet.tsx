import AskAssistant from '@/components/AskAssistant'
import { useMemo, useRef, useState } from 'react'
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
import { compactDate, parseWatchDate, toInputValue, watchDateOf } from '@/lib/watchdate'
import { useLive } from '@/lib/useLive'
import DateInput from '@/components/DateInput'
import type { ProgressLog } from '@/types'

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

/** 观看记录：把已经在写的 logs 变成能回看、能补录的东西。只读历史，不提供撤销。 */
export default function HistorySheet({ onClose, onOpenSeason, onToast, initialSeasonId, initialReview }: Props) {
  // 这里用全量作品（含回收站），免得删掉的作品在记录里变成空白
  const works = useLive(() => db.works.toArray()) ?? []
  const seasons = useLive(() => db.seasons.toArray()) ?? []
  const loadedLogs = useLive(() => db.logs.toArray())
  const logs = loadedLogs ?? EMPTY_LOGS
  const [view, setView] = useState<'log' | 'review'>(initialReview ? 'review' : 'log')
  const [range, setRange] = useState<LogRange>('all')
  const [limit, setLimit] = useState(PAGE)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [err, setErr] = useState('')

  const [backfillOpen, setBackfillOpen] = useState(false)
  const [bfSeasonId, setBfSeasonId] = useState('')
  const [bfRows, setBfRows] = useState<BackfillRow[]>([newRow(1)])
  const rowSeq = useRef(1)

  const filtered = useMemo(() => filterLogs(initialSeasonId ? logs.filter(log => log.seasonId === initialSeasonId) : logs, range), [logs, range, initialSeasonId])
  /*
   * 先按观看日期排好再切页。直接 slice 原数组切到的是「写入顺序」的下一段——
   * 补记或改过日期的记录会错位，「再显示 60 条」看到的可能不是最新的那些。
   */
  const ordered = useMemo(() => sortLogs(filtered), [filtered])
  const page = useMemo(() => ordered.slice(0, limit), [ordered, limit])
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

  const startEdit = (log: ProgressLog) => {
    setDraft(toInputValue(watchDateOf(log)))
    setEditingId(log.id)
    setErr('')
  }

  const saveEdit = async (log: ProgressLog) => {
    const wd = parseWatchDate(draft)
    if (!wd) {
      setErr('日期没认出来，换一个试试')
      return
    }
    await setLogWatchDate(log.id, wd.ts, wd.precision)
    setEditingId(null)
    setErr('')
    onToast('观看日期已改')
  }

  const addRow = () => {
    rowSeq.current += 1
    setBfRows((rows) => [...rows, newRow(rowSeq.current)])
  }

  const saveBackfill = async () => {
    const s = seasons.find((x) => x.id === bfSeasonId)
    if (!s) {
      setErr('先选作品 / 季')
      return
    }

    // 先全部校验并排序，避免写了一半才报错留下脏日志
    const prepared = prepareBackfill(bfRows)
    if (prepared.error) {
      setErr(prepared.error)
      return
    }
    const { apply, skipped } = applicableBackfills(prepared.items, s.watchedEps)

    let current = s.watchedEps
    let saved = 0
    for (const p of apply) {
      const res = await applyProgress({
        seasonId: s.id,
        toEp: p.ep,
        source: 'backfill',
        watchedAt: p.wd.ts,
        datePrecision: p.wd.precision,
      })
      if (res) {
        current = p.ep
        saved += 1
      }
    }

    if (!saved) {
      setErr(`当前已经记到第 ${s.watchedEps} 集，补记要填更大的集数`)
      return
    }
    setBackfillOpen(false)
    setBfRows([newRow(++rowSeq.current)])
    setErr('')
    onToast(
      `补记了 ${saved} 笔 · 到第 ${current} 集` +
      (skipped.length ? ` · 跳过 ${skipped.length} 笔重复集数` : '')
    )
  }

  return (
    <div className="merge-confirm-mask" onClick={onClose}>
      <div className="merge-confirm hist-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="trash-head">
          <h3>观看记录</h3><AskAssistant modal scope={{kind:'native',label:`观看记录 · ${range}`,ids:[...new Set(filtered.map(log => log.seasonId))]}} />
          <button className="merge-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="merge-confirm-hint">
          共 {logs.length} 条 · 本月看了 {monthEpisodes(logs)} 集。点一条直达作品，点日期可以改。
        </p>

        <div className="hist-tabs">
          <button
            className={`hist-tab${view === 'log' ? ' on' : ''}`}
            onClick={() => setView('log')}
          >
            记录
          </button>
          <button
            className={`hist-tab${view === 'review' ? ' on' : ''}`}
            onClick={() => setView('review')}
          >
            回顾
          </button>
        </div>

        {view === 'log' ? (
        <>
        <div className="hist-filters">
          {(Object.keys(RANGE_LABEL) as LogRange[]).map((k) => (
            <button
              key={k}
              className={`lt-chip${range === k ? ' on' : ''}`}
              onClick={() => { setRange(k); setLimit(PAGE); setEditingId(null) }}
            >
              {RANGE_LABEL[k]}
            </button>
          ))}
          <button
            className={`lt-chip hist-backfill-btn${backfillOpen ? ' on' : ''}`}
            onClick={() => { setBackfillOpen((v) => !v); setErr('') }}
          >
            ＋ 补记
          </button>
        </div>

        {backfillOpen && (
          <div className="hist-backfill">
            <select value={bfSeasonId} onChange={(e) => setBfSeasonId(e.target.value)}>
              <option value="">选作品 / 季</option>
              {pickable.map((s) => (
                <option key={s.id} value={s.id}>
                  {workById.get(s.workId)?.title} · {displayLabel(s)}（记到 {s.watchedEps}）
                </option>
              ))}
            </select>
            {bfRows.map((row, i) => (
              <div key={row.id} className="bf-row">
                <div className="bf-row-head">
                  <span>第 {i + 1} 笔</span>
                  {bfRows.length > 1 && (
                    <button
                      className="bf-remove"
                      onClick={() => setBfRows((rows) => rows.filter((r) => r.id !== row.id))}
                    >
                      删掉
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  min="1"
                  value={row.ep}
                  placeholder="看到第几集"
                  onChange={(e) => setBfRows((rows) => rows.map((r) =>
                    r.id === row.id ? { ...r, ep: e.target.value } : r
                  ))}
                />
                <DateInput
                  value={row.date}
                  onChange={(v) => setBfRows((rows) => rows.map((r) =>
                    r.id === row.id ? { ...r, date: v } : r
                  ))}
                />
              </div>
            ))}
            <button className="bf-add" onClick={addRow}>＋ 再加一笔</button>
            {err && <p className="hist-err">{err}</p>}
            <button className="hist-save" onClick={saveBackfill}>记上这 {bfRows.length} 笔</button>
          </div>
        )}

        <div className="hist-list">
          {days.map((day) => (
            <section key={day.key} className="hist-day">
              <div className="hist-day-head">
                <span>{day.label}</span>
                {day.gained > 0 && <span className="hist-gained">+{day.gained} 集</span>}
              </div>
              {day.entries.map((e) => (
                <div key={e.log.id} className="hist-item">
                  <button
                    className="hist-entry"
                    onClick={() => {
                      if (editingId === e.log.id) return
                      onOpenSeason(e.log.seasonId)
                    }}
                  >
                    <span
                      className="hist-time"
                      onClick={(ev) => { ev.stopPropagation(); startEdit(e.log) }}
                    >
                      {compactDate(e.date)}
                    </span>
                    <span className="hist-main">
                      <b>{e.title}</b>
                      <i>
                        {[e.sub, `${e.log.fromEp} → ${e.log.toEp} 集`, SOURCE_LABEL[e.log.source]]
                          .filter(Boolean)
                          .join(' · ')}
                        {e.log.source === 'backfill' && ` · 记于 ${clockOf(e.log.at)}`}
                      </i>
                    </span>
                    <span className={`hist-delta${e.delta <= 0 ? ' down' : ''}`}>
                      {e.log.source === 'reset' ? '清零' : e.delta > 0 ? `+${e.delta}` : e.delta}
                    </span>
                  </button>
                  {editingId === e.log.id && (
                    <div className="hist-edit">
                      <DateInput key={e.log.id} value={draft} onChange={setDraft} quick />
                      <div className="hist-edit-actions">
                        <button onClick={() => saveEdit(e.log)}>保存</button>
                        <button onClick={() => { setEditingId(null); setErr('') }}>取消</button>
                      </div>
                      {err && <p className="hist-err">{err}</p>}
                    </div>
                  )}
                </div>
              ))}
            </section>
          ))}
          {!loadedLogs ? <p className="merge-empty" role="status">正在读取观看记录…</p> : filtered.length === 0 && (
            <p className="merge-empty">这个范围还没有记录。点一次 +1，或者用「补记」把以前看的补上。</p>
          )}
          {filtered.length > limit && (
            <button className="hist-more" onClick={() => setLimit((n) => n + PAGE)}>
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
