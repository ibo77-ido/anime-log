import AskAssistant from './AskAssistant'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { uid } from '@/db'
import { canReviewFallback, type ImportRow, type ParsedRow } from '@/lib/importer'
import { commitImport } from '@/lib/commitImport'
import { clearImportDraft, loadImportDraft, replaceImportDraft, saveImportDraft, type ImportDraft, type SavedImportRow } from '@/lib/importDraft'
import { parseImportList, readImportFile, MAX_IMPORT_ROWS } from '@/lib/importFile'
import { checkImportRow, matchImportDraft } from '@/lib/importMatch'
import { STATUS_LABEL, STATUS_ORDER, type BiliItem, type Status } from '@/types'
import CandidateCover from './CandidateCover'
import { readLibrary } from '@/lib/libraryIdentity'
import { sourceItemKey } from '@/lib/source'

interface Props {
  writing: RefObject<boolean>
  onClose: () => void
  onDone: (seasons: number, works: number) => void
  /** 交一批解析好的番名给后台去检索 + 自动收录；面板随即关闭 */
  onSubmit: (list: ParsedRow[]) => void
  /** 这个条目是不是已经在库里了；命中的行直接呈现「已在库」，不参与导入 */
  inLibrary: (item: BiliItem) => boolean
  /**
   * 嵌进「设置」里时用：去掉那层自带的全屏 imp-mask，
   * 只保留导入流程本身。拖拽监听仍挂在最外层，拖文件进来照样能收。
   */
  embedded?: boolean
}

const validEpisodes = (s: string) => /^\d+$/.test(s) && Number.isSafeInteger(Number(s))

type Stage = 'loading' | 'pick' | 'resume' | 'run' | 'result' | 'writing'

/**
 * 批量导入。
 *
 * 结果页只回答一件事：这一批到底导哪些。
 * 所以默认只列「要你定」的行——已在库的另收一处，统计收成一句话；
 * 来源顺序是全局偏好，挪去设置的数据页，不在这里占两行工具条。
 *
 * 逐行交互：勾选框管导不导，点名字那半行展开换来源 / 状态 / 集数。
 * 两件事不再抢同一个点击。
 */
export default function ImportSheet({ writing, onClose, onDone, onSubmit, inLibrary, embedded = false }: Props) {
  const [stage, setStage] = useState<Stage>('loading')
  const [draft, setDraft] = useState<ImportDraft | null>(null)
  const [savedRows, setSavedRows] = useState<SavedImportRow[]>([])
  const [saveFailed, setSaveFailed] = useState(false)
  const [rows, setRows] = useState<ImportRow[]>([])
  const [done, setDone] = useState(0)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [paste, setPaste] = useState('')
  const [bulkStatus, setBulkStatus] = useState<Status | ''>('')
  const [bulkEps, setBulkEps] = useState('')
  const [bulkOpen, setBulkOpen] = useState(false)
  const [allOpen, setAllOpen] = useState(false)
  const [openRow, setOpenRow] = useState<number | null>(null)
  const search = useRef<AbortController | null>(null)

  // 不拦的话，文件拖歪了浏览器会直接打开它，把页面顶掉
  useEffect(() => {
    const block = (e: DragEvent) => e.preventDefault()
    window.addEventListener('dragover', block)
    window.addEventListener('drop', block)
    return () => {
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', block)
    }
  }, [])

  const close = () => {
    if (writing.current) return
    search.current?.abort()
    onClose()
  }

  const beginSearch = () => {
    search.current?.abort()
    const controller = new AbortController()
    search.current = controller
    return controller
  }

  const changePaste = (text: string) => {
    setPaste(text)
    if (!draft && !text.trim()) return
    const next = { id: draft?.id ?? uid('import_'), text, list: null, preferred: '' }
    setDraft(next)
    const save: Promise<unknown> = draft ? saveImportDraft(draft.id, [], next) : replaceImportDraft(next)
    void save.catch(() => setSaveFailed(true))
  }

  const handleFile = async (file: File) => {
    setError(null)
    try {
      await matchList(await readImportFile(file))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 文件内容和粘贴进来的文本走同一条路：
   * 解析成功就交给后台，面板立刻关掉——检索几百行要跑一阵，没必要盯着。
   * 解析失败留在原地报错，别把人赶走再让他自己找原因。
   */
  const submitText = (text: string, format?: 'list' | 'csv') => {
    setError(null)
    const parsed = parseImportList(text, format)
    if (!parsed.length) {
      setError('没解析出番名，检查一下分隔符（空格 / 逗号 / 分号 / 顿号 / 回车）')
      return
    }
    onSubmit(parsed)
  }

  /**
   * 先匹配再确认：留在面板里逐行看，确认后才写库。
   *
   * 后台自动导入是默认路径，但「先看看它到底匹配到了什么」仍然要留一条：
   * 换来源、把某一行点掉，都只在这个界面里做得了。
   */
  const runManual = async (text: string, format?: 'list' | 'csv') => {
    setError(null)
    const parsed = parseImportList(text, format)
    if (!parsed.length) {
      setError('没解析出番名，检查一下分隔符（空格 / 逗号 / 分号 / 顿号 / 回车）')
      return
    }
    await matchList(parsed)
  }

  const matchList = async (list: ParsedRow[]) => {
    const next: ImportDraft = { id: uid('import_'), text: '', list, preferred: '' }
    setDraft(next)
    setSaveFailed(false)
    setStage('run')
    setDone(0)
    setTotal(list.length)
    setBulkOpen(false)
    setAllOpen(false)
    setOpenRow(null)
    await replaceImportDraft(next).catch(() => setSaveFailed(true))
    await matchDraft(next, [])
  }

  /** 上次检索被打断（刷新、关了页面）时接着搜；这一路留在面板里，方便逐行确认 */
  const matchDraft = async (current: ImportDraft, saved: SavedImportRow[], controller = beginSearch()) => {
    const list = current.list ?? []
    setTotal(list.length)
    setDone(saved.length)
    setError(null)
    setStage('run')
    setOpenRow(null)
    try {
      const out = await matchImportDraft({
        draft: current,
        saved,
        signal: controller.signal,
        inLibrary,
        onProgress: (n) => { if (!controller.signal.aborted) setDone(n) },
        onSaveFailed: () => setSaveFailed(true),
      })
      if (controller.signal.aborted) return
      setRows(out)
      setStage('result')
    } catch {
      if (controller.signal.aborted) return
      setError('检索中断了，再试一次')
      setStage('resume')
    }
  }

  useEffect(() => {
    const controller = beginSearch()
    void loadImportDraft().catch(() => {
      if (!controller.signal.aborted) setSaveFailed(true)
      return null
    }).then(async (saved) => {
      if (controller.signal.aborted) return
      const current = saved?.draft
      setStage('pick')
      if (current) {
        setDraft(current)
        setPaste(current.text)
        if (current.list && saved) {
          setTotal(current.list.length)
          setDone(saved.rows.length)
          if (saved.rows.length === current.list.length) {
            const { index } = await readLibrary()
            if (controller.signal.aborted) return
            setRows(saved.rows.map(({ row }) => checkImportRow(row, index)))
            setStage('result')
          } else {
            setSavedRows(saved.rows)
            setStage('resume')
          }
        }
      }
    })
    return () => { search.current?.abort() }
    // 只在挂载时读草稿，关闭时取消查询。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const discard = async () => {
    if (!draft || !window.confirm('确定放弃这份导入草稿？')) return
    setStage('loading')
    try {
      await clearImportDraft(draft.id)
    } catch {
      setError('未能删除草稿，请重试')
      setStage(stage)
      return
    }
    if (search.current?.signal.aborted) return
    setDraft(null)
    setPaste('')
    setSavedRows([])
    setRows([])
    setError(null)
    setSaveFailed(false)
    setBulkOpen(false)
    setAllOpen(false)
    setOpenRow(null)
    setStage('pick')
  }

  const updateRows = (change: (row: ImportRow, index: number) => ImportRow, nextDraft?: ImportDraft) => {
    const changed: SavedImportRow[] = []
    setRows(rows.map((row, key) => {
      const next = change(row, key)
      if (next !== row) changed.push({ key, row: next })
      return next
    }))
    if (nextDraft) setDraft(nextDraft)
    if (draft) void saveImportDraft(draft.id, changed, nextDraft).catch(() => setSaveFailed(true))
  }

  /** 勾选框：默认全导，点一下取消；没有选定条目的行不给勾 */
  const toggleRow = (idx: number) => {
    if (stage === 'writing' || !rows[idx]?.picked) return
    updateRows((r, i) => i === idx ? { ...r, excluded: !r.excluded } : r)
  }

  const selected = rows.filter((r) => r.picked && !r.excluded)
  /* 已在库的单独收起来，不混进「要你定」的名单 */
  const pendingRows = rows.flatMap((r, i) => (r.status === 'library' ? [] : [{ r, i }]))
  const libraryRows = rows.flatMap((r, i) => (r.status === 'library' ? [{ r, i }] : []))
  const libCount = libraryRows.length
  /** 还没有选定条目、这次写不进去的行 */
  const blockedCount = rows.filter((r) => r.status !== 'library' && !r.picked).length
  const reviewable = rows.map((r) => r.status === 'notfound'
    ? r.candidates.filter((candidate) => canReviewFallback(r.input, candidate)) : r.candidates)

  const write = async () => {
    if (!selected.length || writing.current) return
    writing.current = true
    setStage('writing')
    setError(null)
    try {
      const payload = selected.map((r) => ({ item: r.picked as BiliItem, separate: r.separate, watchedEps: r.watchedEps, watchStatus: r.watchStatus }))
      const res = await commitImport(payload, undefined, draft?.id)
      if (res.review?.length) {
        const { index } = await readLibrary()
        updateRows(row => {
          const problem = row.picked && res.review?.find(x => x.key === sourceItemKey(row.picked!))
          return problem ? { ...row, status: 'review', picked: null, manual: true, reason: problem.reason, canSeparate: problem.canSeparate } : checkImportRow(row, index)
        })
        setError(`新增 ${res.seasons} 条，另有 ${res.review.length} 条需要核对，草稿已保留`)
        setStage('result')
        return
      }
      onDone(res.seasons, res.works)
    } catch (e) {
      setError(String(e))
      setStage('result')
    } finally {
      writing.current = false
    }
  }

  return (
    <div
      className={embedded ? 'imp-inline' : 'imp-mask'}
      onClick={embedded ? undefined : close}
      onDragOver={(e) => {
        if (stage !== 'pick') return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        const to = e.relatedTarget as Node | null
        if (!to || !e.currentTarget.contains(to)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (stage !== 'pick') return
        const f = e.dataTransfer.files?.[0]
        if (f) handleFile(f)
      }}
    >
      <div className="imp-sheet" onClick={(e) => e.stopPropagation()}>
        {dragging && stage === 'pick' && (
          <div className="imp-drag-tip">松手后开始匹配</div>
        )}
        <div className="imp-head">
          <h2>批量导入</h2>
          <div className="imp-head-actions">
            <AskAssistant modal scope={{kind:'native',label:`导入草稿 · ${rows.length} 行`,ids:[]}}/>
            {draft && (stage === 'pick' || stage === 'resume' || stage === 'result') && (
              <button className="imp-close" onClick={discard}>放弃草稿</button>
            )}
            <button className="imp-close" onClick={close} disabled={stage === 'writing'}>关闭</button>
          </div>
        </div>

        {stage === 'loading' && <p className="imp-hint imp-run" role="status">正在读取草稿…</p>}

        {stage === 'pick' && (
          <div className="imp-pick">
            <label className="imp-drop">
              <input
                type="file"
                accept=".txt,.csv,.md,text/plain,text/csv,text/markdown"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) handleFile(f)
                }}
              />
              <span>点这里选，或把文件拖进来</span>
            </label>
            <ul className="imp-tips">
              <li>支持 .txt / .csv / .md。多行名单每行一个完整番名</li>
              <li>进度写成「芙莉莲 已看 12 集」，或填在 CSV 第二列</li>
              <li>单行的两个中文片段按完整片名处理。多部作品请用换行或顿号分开</li>
              <li>选文件后先匹配，再设置状态和进度；粘贴名单也可直接后台导入</li>
              <li>没对上的行会留着，提示条上点「查看」可以再挑</li>
              <li>一次最多 {MAX_IMPORT_ROWS} 行</li>
            </ul>

            <div className="imp-paste">
              <textarea
                className="imp-textarea"
                value={paste}
                onChange={(e) => changePaste(e.target.value)}
                placeholder={'每行一个番名，例如：\n葬送的芙莉莲\n命运石之门 0\n孤独摇滚 已看 12 集'}
                rows={4}
              />
              <button
                className="imp-go"
                disabled={!paste.trim()}
                onClick={() => submitText(paste)}
              >
                后台导入这 {paste.split('\n').filter((l) => l.trim()).length} 行
              </button>
              <button
                className="imp-manual"
                disabled={!paste.trim()}
                onClick={() => void runManual(paste)}
              >
                先匹配再确认
              </button>
            </div>

          </div>
        )}

        {(stage === 'run' || stage === 'resume') && (
          <div className="imp-run">
            <div className="imp-count">
              <b>{done}</b>
              <span>/ {total}</span>
            </div>
            <div className="imp-bar">
              <i style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
            </div>
            <p className="imp-hint">
              {stage === 'resume' ? '上次的检索已暂停' : '正在检索 B 站、Bangumi 和外站…'}
            </p>
            {stage === 'resume' && draft && (
              <button className="imp-go imp-resume" onClick={() => void matchDraft(draft, savedRows)}>继续检索</button>
            )}
          </div>
        )}

        {(stage === 'result' || stage === 'writing') && (
          <>
            <p className="imp-summary-line">
              {rows.length} 部里，<b>{pendingRows.length} 部要你定</b>
              {libCount > 0 && `；${libCount} 部已在库，不重复收`}
            </p>

            <div className="imp-list">
              {pendingRows.map(({ r, i: idx }) => {
                const item = r.picked
                const on = !!item && !r.excluded
                const candidates = reviewable[idx]
                const canOpen = candidates.length > 0
                const open = openRow === idx && canOpen
                const tag = item
                  ? (r.status === 'auto' ? '已匹配' : '待确认')
                  : (candidates.length ? '要你选' : '跳过')
                const tagClass = item
                  ? (r.status === 'auto' ? 'match' : 'review')
                  : (candidates.length ? 'review' : 'skip')
                const src = item
                  ? (item.source === 'bgm' ? 'Bangumi' : item.source === 'iqiyi' ? (item.site ?? '外站') : 'B 站')
                  : ''
                const meta = item
                  ? `${src}${item.indexShow ? ` · ${item.indexShow}` : ''}` +
                    (r.ambiguous && !r.manual ? ' · 同作品多源，已替你挑好' : '') +
                    (r.watchedEps != null ? ` · 已看 ${r.watchedEps} 集` : '')
                  : r.reason ?? (candidates.length ? `有 ${candidates.length} 个候选，点开挑一个` : r.sourceError ? '部分来源未响应，请稍后重试' : '没有可用匹配')
                return (
                  <div className="imp-entry" key={`${r.input}-${idx}`}>
                    <div className="imp-line">
                      <button
                        className={`imp-check${on ? ' on' : ''}`}
                        aria-label={`${r.input}：${on ? '取消导入' : '加入导入'}`}
                        aria-pressed={on}
                        disabled={!item || stage === 'writing'}
                        onClick={() => toggleRow(idx)}
                      >
                        <svg viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M2 6.2l2.6 2.6L10 3.4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                      <button
                        className="imp-open"
                        aria-expanded={open}
                        onClick={() => setOpenRow(open ? null : idx)}
                      >
                        <CandidateCover className="imp-cover" item={item ?? r.inLibraryItem ?? { title: r.input, cover: null }} />
                        <span className="imp-item-body">
                          <span className="imp-item-title">{item?.title ?? r.input}</span>
                          <span className="imp-item-meta">{meta}{r.sourceError && (item || candidates.length > 0) ? ' · 部分来源未响应' : ''}</span>
                        </span>
                        <span className={`imp-tag ${tagClass}`}>{tag}</span>
                        <span className="imp-arrow">{canOpen ? (open ? '▾' : '▸') : ''}</span>
                      </button>
                    </div>

                    {open && (
                      <div className="imp-detail">
                        <div className="imp-detail-row">
                          <select
                            className="data-input"
                            aria-label={`${r.input}：选择匹配条目`}
                            disabled={stage === 'writing'}
                            value={item ? candidates.findIndex((c) => c.item === item) : ''}
                            onChange={(e) => {
                              const value = e.target.value
                              updateRows((row, i) => i === idx
                                ? { ...row, picked: value === '' ? null : candidates[Number(value)].item, separate: false, excluded: false } : row)
                            }}
                          >
                            <option value="">选择匹配条目</option>
                            {candidates.map(({ item: candidate }, i) => (
                              <option key={i} value={i}>
                                {inLibrary(candidate) ? '已在库 · ' : ''}{candidate.title} · {candidate.site ?? (candidate.source === 'bgm' ? 'Bangumi' : candidate.source === 'iqiyi' ? '外站' : 'B 站')}
                                {candidate.yearSeason ? ` · ${candidate.yearSeason}` : ''}{candidate.sourceTypeLabel ? ` · ${candidate.sourceTypeLabel}` : ''}{candidate.totalEps ? ` · ${candidate.totalEps} 集` : ''} · #{candidate.seasonId}
                              </option>
                            ))}
                          </select>
                          <select
                            className="data-input"
                            aria-label={`${r.input}：观看状态`}
                            value={r.watchStatus ?? ''}
                            disabled={stage === 'writing'}
                            onChange={(e) => updateRows((row, i) => i === idx
                              ? { ...row, watchStatus: (e.target.value as Status) || undefined } : row)}
                          >
                            <option value="">按集数推断</option>
                            {STATUS_ORDER.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                          </select>
                          <input
                            className="data-input"
                            type="number"
                            min={0}
                            step={1}
                            placeholder="已看集数"
                            aria-label={`${r.input}：已看集数`}
                            value={r.watchedEps ?? ''}
                            disabled={stage === 'writing' || r.watchStatus === 'wish' || r.watchStatus === 'dropped'}
                            onChange={(e) => {
                              const value = e.target.value
                              if (!value || validEpisodes(value)) updateRows((row, i) => i === idx
                                ? { ...row, watchedEps: value ? Number(value) : null } : row)
                            }}
                          />
                        </div>
                        {r.reason && <p className="imp-detail-hint">{r.reason}</p>}
                        {r.canSeparate && <label className="imp-detail-hint">
                          <input type="checkbox" checked={!!r.separate} onChange={e => updateRows((row, i) => i === idx
                            ? { ...row, separate: e.target.checked } : row)} /> 已核对为不同版本，单独收录
                        </label>}
                        <p className="imp-detail-hint">填了集数会按集数推断状态；想看 / 弃番从 0 算，看完至少补到已播上限。</p>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {allOpen && libraryRows.length > 0 && (
              <div className="imp-all">
                <div className="imp-all-head">{libCount} 部已在库 · 不会重复收录</div>
                <div className="imp-all-body">
                  {libraryRows.map(({ r, i: idx }) => {
                    const it = r.inLibraryItem
                    const src = it?.source === 'bgm' ? 'Bangumi' : it?.source === 'iqiyi' ? (it.site ?? '外站') : 'B 站'
                    return (
                      <div className="imp-all-row" key={`lib-${idx}`}>
                        <CandidateCover className="imp-cover sm" item={it ?? { title: r.input, cover: null }} />
                        <span className="imp-all-title">{it?.title ?? r.input}</span>
                        <span className="imp-all-meta">{src} · {r.reason ?? '已在库'}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {bulkOpen && (
              <div className="imp-bulk">
                <span className="imp-bulk-title">给勾选的作品统一设</span>
                <div className="imp-bulk-row">
                  <select
                    className="data-input"
                    aria-label="批量观看状态"
                    value={bulkStatus}
                    disabled={stage === 'writing'}
                    onChange={(e) => setBulkStatus(e.target.value as Status | '')}
                  >
                    <option value="">不改状态</option>
                    {STATUS_ORDER.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                  </select>
                  <input
                    className="data-input"
                    type="number"
                    min={0}
                    step={1}
                    placeholder="已看集数"
                    aria-label="批量已看集数"
                    value={bulkEps}
                    disabled={stage === 'writing'}
                    onChange={(e) => setBulkEps(e.target.value)}
                  />
                  <button
                    className="data-btn"
                    disabled={stage === 'writing' || !selected.length ||
                      (!bulkStatus && !bulkEps) || (bulkEps !== '' && !validEpisodes(bulkEps))}
                    onClick={() => updateRows((r) => r.picked && !r.excluded ? {
                      ...r,
                      watchStatus: bulkStatus || r.watchStatus,
                      watchedEps: bulkEps === '' ? r.watchedEps : Number(bulkEps),
                    } : r)}
                  >
                    应用
                  </button>
                </div>
                <p className="imp-bulk-hint">留空表示不改。填了集数会按集数推断状态。</p>
              </div>
            )}

            <div className="imp-foot">
              <button className="imp-foot-link" aria-expanded={bulkOpen} onClick={() => setBulkOpen((v) => !v)}>
                批量设置 {bulkOpen ? '▴' : '▾'}
              </button>
              {libCount > 0 && (
                <button className="imp-foot-link" aria-expanded={allOpen} onClick={() => setAllOpen((v) => !v)}>
                  {allOpen ? '收起已在库' : `看全部 ${rows.length} 部 ›`}
                </button>
              )}
              <span className="imp-foot-spacer" />
              <button
                className="imp-go imp-go-inline"
                onClick={write}
                disabled={stage === 'writing' || selected.length === 0}
              >
                {stage === 'writing' ? '正在写入…' : `导入 ${selected.length} 部`}
              </button>
            </div>
            {blockedCount > 0 && (
              <p className="imp-foot-note">另 {blockedCount} 部还没有选定条目，不会导入</p>
            )}
          </>
        )}
        {error && <p className="imp-error" role="alert">{error}</p>}
        {saveFailed && <p className="imp-error" role="alert">本地草稿未能完整保存，关闭后可能无法恢复。</p>}
      </div>
    </div>
  )
}
