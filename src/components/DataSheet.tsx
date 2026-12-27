import AskAssistant from '@/components/AskAssistant'
import { useEffect, useRef, useState } from 'react'
import { db } from '@/db'
import { backfillRegion, type RegionSuggestion } from '@/lib/backfillRegion'
import { refreshAllData } from '@/lib/refreshAll'
import { sourceIdOf, sourceOf } from '@/lib/source'
import { getSourceOrder, moveSlot, setSourceOrder, SLOT_LABEL, type SourceSlot } from '@/lib/sourcePrefs'
import { saveTextFile } from '@/lib/backup'
import { downloadBackup } from '@/lib/backupFile'
import type { MoveStart } from './MoveWizard'
import { buildCsv } from '@/lib/csv'
import {
  getSyncKey,
  getSyncState,
  MIN_KEY_LEN,
  onSyncChange,
  readLastSync,
  restartAutoSync,
  setSyncKey,
  syncNow,
  syncReady,
  type SyncState,
} from '@/lib/sync'
import { useLive } from '@/lib/useLive'
import PeerSync from './PeerSync'
import { monthEpisodes, yearFinished } from '@/lib/stats'
import {
  cleanSessdata,
  clearBiliSession,
  getBiliSession,
  replaceBiliSession,
  verifyBiliSession,
  type BiliMe,
} from '@/lib/biliAuth'

import type { DataFlow } from '../../shared/assistant-app-actions.mjs'

interface Props {
  operation?: DataFlow
  section?: 'backup' | 'sync' | 'refresh' | 'import'
  onClose: () => void
  onToast: (message: string) => void
  onOpenDoctor: () => void
  onOpenMove: (start: MoveStart) => void
  onReviewRegion: (suggestions: RegionSuggestion[]) => void
  /** 本月看了多少集、今年看完多少部 —— 顶栏压缩后挪到这里显示 */
  onOpenHistory: () => void
  /**
   * 嵌进「设置」里时用：只画面板本身，不画那层全屏遮罩，
   * 背景、圆角、滚动都交给设置容器（否则遮罩会盖住整个设置弹层）。
   */
  embedded?: boolean
}

function ago(at: number | null): string {
  if (!at) return '还没同步过'
  const d = Date.now() - at
  if (d < 60_000) return '刚刚同步'
  if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前同步`
  if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前同步`
  return `${Math.floor(d / 86400_000)} 天前同步`
}

export default function DataSheet({ onClose, onToast, onOpenDoctor, onOpenMove, onOpenHistory, onReviewRegion, embedded = false, section, operation }: Props) {
  const trial = import.meta.env.MODE === 'trial'
  const works = useLive(() => db.works.filter((w) => !w.deletedAt).toArray()) ?? []
  const seasons = useLive(() => db.seasons.toArray()) ?? []
  const stats = useLive(async () => {
    const logs = await db.logs.toArray()
    return { count: logs.length, monthEps: monthEpisodes(logs) }
  })
  const yearDone = yearFinished(seasons)

  /**
   * 同一部作品在多个平台都有资料时，按什么顺序挑。
   * 这是全局偏好，不是某一批导入的设置，所以放在数据页；
   * 改完下次批量导入生效，导入结果页不再占两行工具条。
   */
  const [sourceOrder, setSourceOrderState] = useState<SourceSlot[]>(() => getSourceOrder())
  const moveSource = (from: number, delta: number) => {
    const next = moveSlot(sourceOrder, from, delta)
    if (next === sourceOrder) return
    setSourceOrder(next)
    setSourceOrderState(next)
  }

  /*
   * 产地补全。
   * 存量作品都是这次改动之前收录的，origin 是空的；界面显示「未标注」，
   * 但用户没法一条条去查——给个按钮，按数据源重问一遍。
   */
  const [regionMode, setRegionMode] = useState<'fill' | 'review' | null>(null)
  const [regionProgress, setRegionProgress] = useState<{ done: number; total: number } | null>(null)
  const regionAbort = useRef<AbortController | null>(null)
  /*
   * 未标注的作品里，有多少是真的「有条目可查」的。
   *
   * 只显示「N 部未标注」没用——如果这 N 部全都没有 sourceId（手动加的、外站聚合的），
   * 补全能查到的就是 0，用户只会觉得「点了没反应」。把可查的数量摊出来，
   * 一眼能看出是数据缺 id 还是判定没生效。
   */
  const regionPendingWorks = works.filter((w) => !w.origin && !w.originManual)
  const seasonOf = new Map<string, typeof seasons>()
  for (const s of seasons) {
    const arr = seasonOf.get(s.workId) ?? []
    arr.push(s)
    seasonOf.set(s.workId, arr)
  }
  const hasSource = (workId: string) =>
    (seasonOf.get(workId) ?? []).some((s) => sourceIdOf(s) != null && sourceOf(s) !== 'iqiyi')
  const regionPending = regionPendingWorks.length
  const reviewableRegions = works.filter((w) => !w.originManual).length
  const regionQueryable = regionPendingWorks.filter((w) => hasSource(w.id) || w.yearSeason || w.titleOriginal).length
  const regionNoId = regionPending - regionQueryable
  /**
   * 「补全」和「复核」本来就是同一个动作的两种走法：
   * 一个直接写、一个先把建议摆出来让人确认。以前拆成两行，两行各写一遍
   * 同一批计数，读起来像两个功能。合成一行之后，一个标签说清现状，
   * 两个按钮按「要不要先看」分开。
   */
  const regionSummary = regionMode === 'fill'
    ? `正在补全 ${regionProgress?.done ?? 0}/${regionProgress?.total ?? '…'} 部`
    : regionMode === 'review'
      ? `正在复核 ${regionProgress?.done ?? 0}/${regionProgress?.total ?? '…'} 部`
      : [
          regionPending
            ? `${regionPending} 部未标注（${regionQueryable} 部可查${regionNoId ? `，${regionNoId} 部缺资料` : ''}）`
            : '没有待补的',
          `${reviewableRegions} 部可复核`,
        ].join(' · ')

  /* 全库刷新：比补产地重一档，会把封面/集数/已播也重新对一遍 */
  const [refreshBusy, setRefreshBusy] = useState(false)
  const [refreshProgress, setRefreshProgress] = useState<{ done: number; total: number } | null>(null)
  const refreshAbort = useRef<AbortController | null>(null)

  const runRefreshAll = async () => {
    if (refreshBusy) return
    const controller = new AbortController()
    refreshAbort.current = controller
    setRefreshBusy(true)
    try {
      const r = await refreshAllData(
        (done, total) => setRefreshProgress({ done, total }),
        controller.signal,
      )
      const parts = [
        r.byRegion.cn ? `国产 ${r.byRegion.cn}` : '',
        r.byRegion.jp ? `日本 ${r.byRegion.jp}` : '',
        r.byRegion.other ? `其他 ${r.byRegion.other}` : '',
      ].filter(Boolean)
      if (r.aborted) onToast(`已停止 · 刷新了 ${r.refreshed} 季`)
      else onToast(
        `刷新完成 · ${r.refreshed} 季` +
        (parts.length ? ` · ${parts.join(' / ')}` : '') +
        (r.failed ? `，${r.failed} 季没查到` : '') +
        (r.skipped ? `，${r.skipped} 季无条目` : '')
      )
    } catch (e) {
      onToast(`刷新失败：${String(e)}`)
    } finally {
      setRefreshBusy(false)
      setRefreshProgress(null)
      refreshAbort.current = null
    }
  }

  useEffect(() => () => regionAbort.current?.abort(), [])

  const runBackfillRegion = async (mode: 'fill' | 'review') => {
    if (regionAbort.current) return
    const controller = new AbortController()
    regionAbort.current = controller
    setRegionMode(mode)
    try {
      const r = await backfillRegion(
        (done, total) => setRegionProgress({ done, total }),
        controller.signal,
        mode,
      )
      if (mode === 'review') {
        if (r.aborted) onToast('已停止复核，没有改动产地')
        else {
          const remaining = [r.unknown && `${r.unknown} 部证据不足或冲突`, r.failed && `${r.failed} 部查询失败`,
            r.skipped && `${r.skipped} 部缺少核对资料`].filter(Boolean)
          onToast([r.suggestions.length ? `找到 ${r.suggestions.length} 条产地建议` : '没有可确认的产地修改', ...remaining].join(' · '))
          if (r.suggestions.length) onReviewRegion(r.suggestions)
        }
        return
      }
      if (r.total === 0) onToast('没有待自动补全的作品')
      else if (r.aborted) onToast(`已停止 · 补上 ${r.filled} 部`)
      else {
        const parts = [
          r.byRegion.cn ? `国产 ${r.byRegion.cn}` : '',
          r.byRegion.jp ? `日本 ${r.byRegion.jp}` : '',
          r.byRegion.other ? `其他 ${r.byRegion.other}` : '',
        ].filter(Boolean)
        onToast(
          `补全完成 · ${parts.join(' / ') || '没有新增'}` +
          (r.unknown ? `，${r.unknown} 部没有可靠产地` : '') +
          (r.failed ? `，${r.failed} 部查询失败` : '') +
          (r.skipped ? `，${r.skipped} 部缺少核对资料` : '')
        )
      }
    } catch (e) {
      onToast(`补全失败：${String(e)}`)
    } finally {
      setRegionMode(null)
      setRegionProgress(null)
      regionAbort.current = null
    }
  }

  const [state, setState] = useState<SyncState>(getSyncState)
  const [lastAt, setLastAt] = useState<number | null>(readLastSync)
  const [enabled, setEnabled] = useState(syncReady)
  const [draft, setDraft] = useState(getSyncKey)
  const [busy, setBusy] = useState(false)
  const [sess, setSess] = useState(getBiliSession)
  /** 扫码登录的二维码；有值就说明正在等扫码 */
  const [qr, setQr] = useState<{ key: string; image: string } | null>(null)
  const [qrState, setQrState] = useState<'idle' | 'scanned' | 'expired'>('idle')
  /** 凭证到底有没有用。默认 unknown，验证过一次就有结论 */
  const [me, setMe] = useState<BiliMe | null>(null)
  /**
   * 手上有凭证就直接进「正在验证…」，别先闪一下「凭证无效」再变。
   * 初始值必须和挂载时的实际状态一致，否则看起来像验证失败过。
   */
  const [verifying, setVerifying] = useState(() => !!cleanSessdata(getBiliSession()))

  const runVerify = async (v = sess) => {
    if (!cleanSessdata(v)) {
      setMe({ ok: true, isLogin: false })
      return
    }
    setVerifying(true)
    const r = await verifyBiliSession(v)
    setMe(r)
    setVerifying(false)
  }

  // 打开面板就验一次：填错了、过期了能立刻看出来，而不是等搜索失败
  useEffect(() => {
    if (!trial) void runVerify(getBiliSession())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const startQr = async () => {
    setQrState('idle')
    try {
      const r = await fetch('/api/bili/qr')
      const j = await r.json()
      if (!j?.ok) {
        onToast(j?.error || '二维码生成失败')
        return
      }
      setQr({ key: j.key, image: j.image })
    } catch {
      onToast('连不上本地服务，二维码生成失败')
    }
  }

  // 扫码期间两秒问一次；拿到 SESSDATA 就存下并关掉二维码
  useEffect(() => {
    if (!qr) return
    let stop = false
    const t = window.setInterval(async () => {
      if (stop) return
      try {
        const r = await fetch('/api/bili/qr/poll?key=' + encodeURIComponent(qr.key))
        const j = await r.json()
        if (!j?.ok || stop) return
        if (j.state === 'ok' && j.sessdata) {
          const clean = cleanSessdata(j.sessdata)
          replaceBiliSession(clean)
          setSess(clean)
          setQr(null)
          setQrState('idle')
          void runVerify(clean)
          onToast('B 站登录成功，搜索会用你的账号')
        } else if (j.state === 'scanned') {
          setQrState('scanned')
        } else if (j.state === 'no-token') {
          /*
           * 扫码确认成功、但服务端没取到 SESSDATA。
           * 原来这种情况被当成「还在等」，二维码一直转，用户以为没登上。
           * 现在明确停下来，让他手动补一次。
           */
          setQr(null)
          setQrState('idle')
          onToast(j.error || '没取到凭证，请手动粘贴 SESSDATA')
        } else if (j.state === 'expired') {
          setQr(null)
          setQrState('idle')
          onToast('二维码过期了，再点一次')
        }
      } catch {
        /* 单次失败继续轮询 */
      }
    }, 2000)
    return () => {
      stop = true
      window.clearInterval(t)
    }
  }, [qr, onToast])

  useEffect(() => {
    const off = onSyncChange((s) => {
      setState(s)
      setLastAt(readLastSync())
    })
    return () => {
      off()
    }
  }, [])

  /*
   * 「3 分钟前同步」是相对时间，得自己走。
   * 只在 onSyncChange 时重算的话，面板开着不动，这句话会一直冻在打开那一刻。
   */
  const [, setTick] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setTick((x) => x + 1), 30_000)
    return () => window.clearInterval(t)
  }, [])

  const exportNow = async () => {
    setBusy(true)
    try {
      const { name } = await downloadBackup()
      onToast(`已发起下载 · ${name}`)
    } catch (e: any) {
      onToast(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const exportCsv = () => {
    try {
      const d = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const name = `番账-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.csv`
      saveTextFile(name, buildCsv(works, seasons), 'text/csv;charset=utf-8')
      onToast(`已导出 · ${name}`)
    } catch (e: any) {
      onToast(String(e?.message || e))
    }
  }

  const enable = () => {
    const k = draft.trim()
    if (k.length < MIN_KEY_LEN) {
      onToast(`口令至少 ${MIN_KEY_LEN} 位`)
      return
    }
    setSyncKey(k)
    setEnabled(true)
    restartAutoSync()
    onToast('同步已开启，正在对齐两台设备')
  }

  const disable = () => {
    setSyncKey(null)
    setEnabled(false)
    restartAutoSync()
    onToast('同步已关闭，本地记录不受影响')
  }

  const runNow = async () => {
    setBusy(true)
    try {
      const { merge } = await syncNow()
      const changed = merge
        ? merge.addedWorks + merge.updatedWorks + merge.addedSeasons + merge.updatedSeasons + merge.addedLogs + (merge.addedMediaShelf ?? 0) + (merge.updatedMediaShelf ?? 0)
        : 0
      onToast(merge?.identityConflicts?.length
        ? `已同步 · ${merge.identityConflicts.length} 个来源对应多条记录，已保留，请核对`
        : changed ? `已对齐 · ${changed} 条有变动` : '已同步，没有新改动')
    } catch (e: any) {
      onToast(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const workflowPanel = useRef<HTMLDivElement>(null)
  const snapshotSection = useRef<HTMLDetailsElement>(null)
  const importSection = useRef<HTMLDivElement>(null)
  const backupSection = useRef<HTMLDivElement>(null)
  const syncSection = useRef<HTMLDivElement>(null)
  const refreshSection = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!section) return
    const ref = { backup: backupSection, sync: syncSection, refresh: refreshSection, import: importSection }[section]
    const frame = requestAnimationFrame(() => { ref.current?.focus({ preventScroll: true }); ref.current?.scrollIntoView({ block: 'start' }) })
    return () => cancelAnimationFrame(frame)
  }, [section])
  useEffect(() => {
    if (!operation) return
    if (snapshotSection.current && (operation === 'sync_now' || operation === 'sync_setup')) snapshotSection.current.open = true
    const frame = requestAnimationFrame(() => {
      const selector = operation === 'sync_now' && !enabled ? 'sync_setup' : operation
      const control = workflowPanel.current?.querySelector<HTMLElement>(`[data-workflow-control="${selector}"]`)
      const target = control?.matches(':disabled') ? control.closest<HTMLElement>('[data-workflow-row]') : control
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [operation, enabled])
  const panel = (
      <div ref={workflowPanel} className={embedded ? 'data-sheet embedded' : 'merge-confirm data-sheet'} onClick={(e) => e.stopPropagation()}>
        <h3>{trial ? '试用版' : '数据与同步'}</h3>
        <p className="merge-confirm-hint">
          现有 {works.length} 部作品 · {seasons.length} 个季度 · {stats?.count ?? 0} 条记录
        </p>

        <div className="data-sec">
          <div className="data-sec-title">回顾</div>
          <div className="data-row">
            <span className="data-label">
              观看记录
              <i className="data-sub">
                本月 {stats?.monthEps ?? 0} 集 · 今年看完 {yearDone} 部
              </i>
            </span>
            <button className="data-btn" onClick={onOpenHistory}>
              查看
            </button>
          </div>
        </div>

        <div className="data-sec" ref={importSection} tabIndex={-1} aria-label="导入偏好">
          <div className="data-sec-title">导入偏好</div>
          <div className="data-row stack">
            <span className="data-label">
              多来源时按什么顺序挑
              <i className="data-sub">
                同一部番在多个平台都有资料时，靠上的优先。改完下次批量导入生效。
              </i>
            </span>
          </div>
          <div className="imp-order">
            {sourceOrder.map((slot, i) => (
              <div className="imp-order-row" key={slot}>
                <span className="imp-order-no">{i + 1}</span>
                <span className="imp-order-name">{SLOT_LABEL[slot]}</span>
                <span className="imp-order-btns">
                  <button
                    type="button"
                    aria-label={`${SLOT_LABEL[slot]} 上移`}
                    disabled={i === 0}
                    onClick={() => moveSource(i, -1)}
                  >↑</button>
                  <button
                    type="button"
                    aria-label={`${SLOT_LABEL[slot]} 下移`}
                    disabled={i === sourceOrder.length - 1}
                    onClick={() => moveSource(i, 1)}
                  >↓</button>
                </span>
              </div>
            ))}
          </div>
        </div>

        {!trial && <div className="data-sec">
          <div className="data-sec-title" tabIndex={-1}>B 站登录（可选）</div>
          <div className="data-row stack">
            <span className="data-label">
              <span className="data-label-main">
                {verifying ? (
                  '正在验证…'
                ) : me?.isLogin ? (
                  <>
                    已登录
                    {me.uname ? <b className="sess-who">{me.uname}</b> : null}
                  </>
                ) : me?.ok === false ? (
                  '验证失败'
                ) : cleanSessdata(sess) ? (
                  '凭证无效或已过期'
                ) : (
                  '未登录'
                )}
              </span>
              <i className="data-sub">
                {me?.isLogin
                  ? '只在 B 站搜索被限流时才有用。凭证仅存本机、不进同步、只做只读请求'
                  : me?.ok === false
                    ? me.error || '连不上 B 站验证接口，不影响其它源'
                    : cleanSessdata(sess)
                      ? '这份凭证没能登上，重新扫码或换一份 SESSDATA'
                      : '只在 B 站搜索被限流时才有用。凭证仅存本机、不进同步、只做只读请求'}
              </i>
            </span>
            <span className="data-actions">
              <button className="data-btn primary" data-workflow-control="bili_login" onClick={startQr}>
                {qr ? '刷新二维码' : '扫码登录'}
              </button>
              {cleanSessdata(sess) && (
                <button
                  className="data-btn"
                  disabled={verifying}
                  onClick={() => void runVerify()}
                >
                  验证
                </button>
              )}
              {cleanSessdata(sess) && (
                <button
                  className="data-btn"
                  onClick={() => {
                    clearBiliSession()
                    setSess('')
                    setMe({ ok: true, isLogin: false })
                    onToast('B 站凭证已清除')
                  }}
                >
                  清除
                </button>
              )}
            </span>
          </div>
          <div className="data-keyrow">
            <input
              className="data-input"
              type="password"
              value={sess}
              onChange={(e) => setSess(e.target.value)}
              placeholder="粘贴 SESSDATA，或整行 Cookie 也行"
              aria-label="B 站 SESSDATA"
            />
            <button
              className="data-btn"
              disabled={!sess.trim()}
              onClick={() => {
                const clean = cleanSessdata(sess)
                replaceBiliSession(clean)
                setSess(clean)
                void runVerify(clean)
                onToast(clean ? 'B 站凭证已保存，正在验证…' : 'B 站凭证已清除')
              }}
            >
              保存
            </button>
          </div>

          {qr && (
            <div className="qr-box">
              <img src={qr.image} alt="B 站登录二维码" />
              <span>
                {qrState === 'scanned' ? '已扫码，请在手机上确认' : '用 B 站 App 扫码登录'}
              </span>
            </div>
          )}
        </div>}
        <div className="data-sec" ref={backupSection} tabIndex={-1} aria-label="备份与导出">
          <div className="data-sec-title">备份与导出</div>
          <div className="data-row">
            <span className="data-label">
              换设备搬家
              <i className="data-sub">导出备份，换设备或访问地址后恢复并核对</i>
            </span>
            <button className="data-btn primary" disabled={busy} onClick={() => onOpenMove('choose')}>开始搬家</button>
          </div>
          <div className="data-row" tabIndex={-1} data-workflow-row>
            <span className="data-label">
              备份文件
              <i className="data-sub">
                下载 JSON 备份，恢复前可查看本机将有哪些变化
              </i>
            </span>
            <span className="data-actions">
              <button className="data-btn" disabled={busy} data-workflow-control="export_json" onClick={exportNow}>
                导出
              </button>
              <button className="data-btn" disabled={busy} onClick={() => onOpenMove('receive')}>
                恢复
              </button>
            </span>
          </div>
          <div className="data-row" tabIndex={-1} data-workflow-row>
            <span className="data-label">
              表格
              <i className="data-sub">导出 CSV，一季一行，给 Excel 看</i>
            </span>
            <button className="data-btn" disabled={busy} data-workflow-control="export_csv" onClick={exportCsv}>
              导出
            </button>
          </div>
          <p className="data-warn">
            数据存在浏览器里，清缓存就没了。导出按钮常驻在这里，不是让你天天点，是让你想起来时找得到。
          </p>
        </div>

        <div className="data-sec" ref={refreshSection} tabIndex={-1} aria-label="检修">
          <div className="data-sec-title">检修</div>
          <div className="data-row">
            <span className="data-label">
              数据体检
              <i className="data-sub">查进度与集数矛盾、分集号错位、外站残缺条目</i>
            </span>
            <button className="data-btn" onClick={onOpenDoctor}>
              检查
            </button>
          </div>
          <div className="data-row" tabIndex={-1} data-workflow-row>
            <span className="data-label">
              刷新全部资料
              <i className="data-sub">
                {refreshBusy
                  ? `正在刷新 ${refreshProgress?.done ?? 0}/${refreshProgress?.total ?? 0} 季`
                  : '按数据源重对封面、集数、已播和产地；只想动产地就用下面那行'}
              </i>
            </span>
            <button
              className="data-btn"
              disabled={!refreshBusy && seasons.length === 0}
              data-workflow-control="refresh_all"
              onClick={refreshBusy ? () => refreshAbort.current?.abort() : runRefreshAll}
            >
              {refreshBusy ? '停止' : '刷新'}
            </button>
          </div>
          <div className="data-row" tabIndex={-1} data-workflow-row>
            <span className="data-label">
              产地核对
              <i className="data-sub">{regionSummary}</i>
            </span>
            <span className="data-actions">
              <button
                className="data-btn"
                disabled={regionMode === 'review' || (!regionMode && regionPending === 0)}
                data-workflow-control="region_fill"
                onClick={() => regionMode === 'fill' ? regionAbort.current?.abort() : void runBackfillRegion('fill')}
              >
                {regionMode === 'fill' ? '停止' : '补全'}
              </button>
              {/* 「复核」只把建议摆出来，确认前一条都不写库 —— 和「补全」的区别就在这一步 */}
              <button
                className="data-btn"
                disabled={regionMode === 'fill' || (!regionMode && !reviewableRegions)}
                data-workflow-control="region_review"
                onClick={() => regionMode === 'review' ? regionAbort.current?.abort() : void runBackfillRegion('review')}
              >
                {regionMode === 'review' ? '停止' : '复核'}
              </button>
            </span>
          </div>
        </div>

        {/*
         * 同步：两条路收进同一个区块。
         * 设备直连是主路径（不经云、不落盘）；口令快照折叠成备用办法——
         * 以前两个并排的「同步」标题，只会让人站在那儿不知道该点哪个。
         */}
        <div className="data-sec" ref={syncSection} tabIndex={-1} aria-label="同步">
          <div className="data-sec-title">同步 <AskAssistant modal scope={{kind:'native',label:'数据与同步',ids:[]}} /></div>
          <PeerSync onToast={onToast} requested={operation === 'pair_join' ? 'join' : operation === 'pair_create' ? 'create' : undefined} />

          {!trial && (
            <details className="data-fold" ref={snapshotSection}>
              <summary>
                <span>备用：用口令在本机存一份快照</span>
                <i className="data-sub">两台设备连不上时用；快照存在这台电脑的 data/sync</i>
              </summary>
          {!enabled ? (
            <>
              <div className="data-keyrow">
                <input
                  className="data-input"
                  data-workflow-control="sync_setup"
                  type="password"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="设一个口令，两台设备输同一个"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button className="data-btn primary" onClick={enable}>
                  开启
                </button>
              </div>
              <p className="data-warn">
                口令就是钥匙，没有账号也没有找回。忘了它，云端那份就取不回来了。
                长度至少 {MIN_KEY_LEN} 位，建议使用较长的随机口令。只在信任的局域网内使用。
              </p>
            </>
          ) : (
            <>
              <div className="data-row" tabIndex={-1} data-workflow-row>
                <span className="data-label" data-workflow-control="sync_setup" tabIndex={-1}>
                  同步已开启
                  <i className="data-sub">
                    {state.running
                      ? '正在同步…'
                      : state.error
                        ? `出错了：${state.error}`
                        : ago(lastAt)}
                  </i>
                </span>
                <button className="data-btn" disabled={busy || state.running} data-workflow-control="sync_now" onClick={runNow}>
                  立即同步
                </button>
              </div>
              <div className="data-row">
                <span className="data-label">
                  关闭同步
                  <i className="data-sub">只是不再同步，本地一个字都不会少</i>
                </span>
                <button className="data-btn" onClick={disable}>
                  关闭
                </button>
              </div>
            </>
          )}
            </details>
          )}
        </div>

        {/* 嵌进设置时由设置自己的 × 负责关闭，这里再来一个只会让人犹豫关的是哪一层 */}
        {!embedded && (
          <button className="imp-go data-close" onClick={onClose}>
            关闭
          </button>
        )}
      </div>
  )

  return embedded ? panel : (
    <div className="merge-confirm-mask" onClick={onClose}>
      {panel}
    </div>
  )
}
