import AskAssistant from '@/components/AskAssistant'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { db } from '@/db'
import { diagnose, type IssueKind } from '@/lib/doctor'
import { identityAudit } from '@/lib/identityAudit'
import { auditSeasons, realPorts, type CrossGroup, type ExtraHit, type TwinGroup } from '@/lib/seasonAudit'
import {
  planFixAll,
  planFor,
  runPlan,
  type PlanKind,
  type ReviewPlan,
} from '@/lib/reviewPlan'
import { useLive } from '@/lib/useLive'
import { displayLabel } from '@/lib/series'
import { primarySourceKey } from '@/lib/source'
import ReviewSheet from '@/components/ReviewSheet'

import type { AuditFlow } from '../../shared/assistant-app-actions.mjs'

interface Props {
  requestedIssue?: AuditFlow
  onClose: () => void
  onToast: (message: string) => void
  onLocate: (workId: string, seasonId?: string) => void
}

const CROSS_HINT = '仅依据主来源键相同列为候选，不使用关联键作为合并依据，也不证明内容同一。请核对后确认；并空的作品会进回收站。'

/** 工单 → 它那张清单。修不了的（noCover / noTotal / dupLabel / mixedSource）不在表里 */
const PLAN_OF: Partial<Record<IssueKind, PlanKind>> = {
  over: 'over',
  doneShort: 'doneShort',
  dupSeries: 'merge',
  dupSeason: 'dupSeason',
  seasonOrder: 'seasonOrder',
  badEpNo: 'badEpNo',
  weakSource: 'rescue',
  noSeasonId: 'relink',
}

/**
 * 数据体检。只读扫描 + 逐条确认后修，不猜、不自动改。
 *
 * 「修」以前是点一下就改，靠的是一条规则；规则猜错的时候用户没有插手的机会。
 * 现在一律弹出清单：系统准备动哪些、证据是什么、会变成什么样，逐条可取消、可补选，
 * 确认之后才写库。「全部修好」也是同一张清单，只是把每一类都摆进来。
 */
export default function DoctorSheet({ onClose, onToast, onLocate, requestedIssue }: Props) {
  /*
   * useLive 在第一帧返回 undefined（库还没读完）。以前这里 `?? []` 把它压成空数组，
   * 于是「空库」和「还没读出来」长得一模一样——核对会拿空数据先跑一轮，
   * 立刻得出「没有多季作品，不需要核对」，面板先闪一下「正常」再开始真查。
   * 现在把「就绪」单独拎出来，没就绪就不扫、更不下结论。
   */
  const worksLive = useLive(() => db.works.toArray())
  const seasonsLive = useLive(() => db.seasons.toArray())
  const ready = worksLive !== undefined && seasonsLive !== undefined
  const works = worksLive ?? []
  const seasons = seasonsLive ?? []
  /** 正在跑的那个清单（来自哪一条工单只影响标题，不影响执行） */
  const [plan, setPlan] = useState<ReviewPlan | null>(null)
  const [planBusy, setPlanBusy] = useState(false)
  const [locating, setLocating] = useState<string | null>(null)
  /**
   * 按数据源核对出来的四类问题。
   * 判定只用硬证据：数据源的真名说它不是季，或者两季的真名一模一样。
   * 认不出来的一律不列、不动。
   */
  const [extras, setExtras] = useState<ExtraHit[]>([])
  const [twins, setTwins] = useState<TwinGroup[]>([])
  const [dupes, setDupes] = useState<TwinGroup[]>([])
  const [cross, setCross] = useState<CrossGroup[]>([])
  const [audit, setAudit] = useState({ checked: 0, partial: false, unverified: 0, remaining: 0 })
  const [checkedSig, setCheckedSig] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  /** 「重查」计数：只为了让下面的 effect 再跑一次 */
  const [retry, setRetry] = useState(0)

  const issues = useMemo(() => diagnose(worksLive ?? [], seasonsLive ?? []).issues.filter(
    (i) => i.kind !== 'noTotal' && i.kind !== 'noCover' && i.kind !== 'mixedSource'
  ), [worksLive, seasonsLive])
  const identityWarnings = useMemo(() => ready ? identityAudit(worksLive, seasonsLive) : [],
    [ready, worksLive, seasonsLive])
  const duplicateWorkIds = new Set(identityWarnings.filter(w => w.kind === 'duplicateWorkId').flatMap(w => w.workIds))
  const duplicateSeasonIds = new Set(identityWarnings.filter(w => w.kind === 'duplicateSeasonId').flatMap(w => w.seasonIds))
  const workById = useMemo(() => new Map(worksLive?.filter((w) => !w.deletedAt).map((w) => [w.id, w])), [worksLive])
  const seasonById = useMemo(() => new Map(seasonsLive?.map((s) => [s.id, s])), [seasonsLive])
  const actions = (key: string, label: string, workIds: string[], seasonIds: string[], repair?: ReactNode) => {
    const seasons = [...new Set(seasonIds)].flatMap((id) => {
      const s = seasonById.get(id)
      const work = s && workById.get(s.workId)
      return s && work ? [{ workId: s.workId, seasonId: s.id, label: `${work.title} · ${displayLabel(s)}` }] : []
    })
    const located = new Set(seasons.map((s) => s.workId))
    const targets: { workId: string; seasonId?: string; label: string }[] = [...seasons]
    for (const id of new Set(workIds)) {
      const work = workById.get(id)
      if (work && !located.has(id)) targets.push({ workId: id, label: work.title })
    }
    const expanded = targets.length > 1 && locating === key
    return (
      <>
        <div className="doc-actions">
          {targets.length > 0 && (
            <button type="button" className="data-btn doc-locate"
              aria-label={`定位：${label}`} aria-expanded={targets.length > 1 ? expanded : undefined}
              aria-controls={expanded ? `doctor-targets-${key}` : undefined}
              onClick={() => {
                if (targets.length === 1) onLocate(targets[0].workId, targets[0].seasonId)
                else setLocating(expanded ? null : key)
              }}>
              定位{targets.length > 1 ? `（${targets.length}）` : ''}
            </button>
          )}
          {repair}
        </div>
        {expanded && (
          <ul className="doc-targets" id={`doctor-targets-${key}`}>
            {targets.map((t) => (
              <li key={t.seasonId ?? t.workId}>
                <button type="button" onClick={() => onLocate(t.workId, t.seasonId)}>{t.label}</button>
              </li>
            ))}
          </ul>
        )}
      </>
    )
  }

  /*
   * 核对的唯一触发条件：**季的集合本身变了**（增删、换了源 id、改了季号）。
   * 不能依赖 works/seasons 的引用——同步轮询每写一次库就换一个数组，
   * 那样核对会被反复触发，每次都重打一遍网络请求，界面就卡住了。
   */
  const sig = useMemo(() => {
    const live = workById
    return JSON.stringify([
      [...live.values()].map((w) => [w.id, w.title, w.titleOriginal, w.aliases, w.type]),
      (seasonsLive ?? []).filter((s) => live.has(s.workId)).map((s) =>
        [s.workId, s.id, s.label, s.entryTitle, s.order, s.kind, s.source, s.sourceId, s.biliSeasonId, s.totalEps, primarySourceKey(s)]),
    ])
  }, [workById, seasonsLive])
  const checked = checkedSig === sig
  const auditExtra = checked ? { extras, twins, dupes, cross } : { extras: [], twins: [], dupes: [], cross: [] }
  const sourceFixes = Object.values(auditExtra).filter((items) => items.length > 0).length
  const fixableCount = issues.filter((i) => i.fixable).length + sourceFixes
  // 回调里要用最新的两份数据，但不想因为它们换引用就重跑
  const latest = useRef({ works, seasons })
  latest.current = { works, seasons }

  useEffect(() => {
    // 库还没读出来就别扫：拿空数组扫出来的「正常」是假的
    if (!ready) return
    let alive = true
    const controller = new AbortController()
    setChecking(true)
    setProgress(null)
    auditSeasons(latest.current.works, latest.current.seasons, realPorts, {
      signal: controller.signal,
      onProgress: (done, total) => {
        if (alive) setProgress({ done, total })
      },
    })
      .then((r) => {
        if (!alive) return
        setExtras(r.extras)
        setTwins(r.twins)
        setDupes(r.dupes)
        setCross(r.cross)
        setAudit({ checked: r.checked, partial: r.partial, unverified: r.unverified, remaining: r.remaining })
      })
      .catch(() => {
        // 连不上数据源时什么都不列，不瞎猜
        if (!alive) return
        setExtras([])
        setTwins([])
        setDupes([])
        setCross([])
        setAudit({ checked: 0, partial: true, unverified: 0, remaining: 0 })
      })
      .finally(() => {
        if (!alive) return
        setChecking(false)
        setCheckedSig(sig)
      })
    return () => {
      alive = false
      controller.abort()
    }
  }, [sig, ready, retry])

  const showPlan = (p: ReviewPlan) => {
    // 单项和批量清单都用与面板相同的证据说明。
    const crossSection = p.actions.find(a => a.section.id === 'cross')?.section
    if (crossSection) {
      crossSection.title = `多部作品使用相同的主来源键 · ${crossSection.items.length} 组`
      crossSection.hint = CROSS_HINT
    }
    setPlan(p)
  }

  /** 打开一张清单；没有可动的就别弹空面板，直接说清楚 */
  const open = (kind: PlanKind, emptyNote: string) => {
    const p = planFor(kind, latest.current.works, latest.current.seasons, auditExtra)
    if (!p) {
      onToast(emptyNote)
      return
    }
    showPlan(kind === 'cross' ? { ...p, title: '核对跨作品的主来源键' } : p)
  }

  const openFixAll = () => {
    const p = planFixAll(latest.current.works, latest.current.seasons, auditExtra)
    if (!p) {
      onToast('没有能自动修的')
      return
    }
    showPlan(p)
  }

  const requestedHandled = useRef<AuditFlow | undefined>(undefined)
  const [requestedNote, setRequestedNote] = useState('')
  useEffect(() => {
    if (!requestedIssue || !ready || requestedHandled.current === requestedIssue) return
    // Evidence from remote sources must finish first. Local checks do not wait on unrelated requests.
    if (['fix_all', 'extras', 'twins', 'dupes', 'cross'].includes(requestedIssue) && checkedSig !== sig) return
    requestedHandled.current = requestedIssue
    const p = requestedIssue === 'fix_all' ? planFixAll(latest.current.works, latest.current.seasons, auditExtra)
      : planFor(requestedIssue, latest.current.works, latest.current.seasons, auditExtra)
    if (p) showPlan(requestedIssue === 'cross' ? { ...p, title: '核对跨作品的主来源键' } : p)
    else setRequestedNote(audit.partial || audit.unverified || audit.remaining ? '部分来源未核实。目前没有可提交的修复建议。' : '未发现该类问题，没有需要提交的修复。')
  }, [requestedIssue, ready, checkedSig, sig])

  const confirm = async (picked: Record<string, string[]>, choices: Record<string, string>) => {
    if (!plan) return
    setPlanBusy(true)
    try {
      const notes = await runPlan(plan, picked, choices)
      onToast(notes.length ? notes.join('；') : '没有改动')
      setPlan(null)
      /*
       * 不在这里清空核对结果：改完之后生效的 effect 会按「季的集合」重算，
       * 提前清空会把仍然成立的结论也抹掉（改进度根本不影响那条结论）。
       * 真的动过季，sig 就变了，effect 自己会重跑。
       */
    } catch (e: any) {
      onToast(`没改成：${String(e?.message || e)}`)
    } finally {
      setPlanBusy(false)
    }
  }

  return (
    <>
      <div className="merge-confirm-mask" onClick={onClose}>
      <div className="merge-confirm trash-sheet" onClick={(e) => e.stopPropagation()}>
        {requestedNote && <p role="status" className="merge-confirm-hint">{requestedNote}</p>}
        {requestedIssue && !requestedHandled.current && <p role="status" className="merge-confirm-hint">正在核对所选体检项…</p>}
        <div className="trash-head">
          <h3>数据体检</h3><AskAssistant modal scope={{kind:'native',label:'数据体检',ids:seasons.map(s => s.id)}} />
          <button className="merge-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="merge-confirm-hint">
          只列待处理的问题。数据源核对会自动查询部分 B 站和 Bangumi 条目；修复前需要确认。
        </p>

        {/*
         * data-audit 是核对状态的锚点：idle → checking → done。
         * 光看「有没有『正在核对』这几个字」判不了——面板刚挂载的那一帧
         * effect 还没跑，文案本来就不在，看着像「已经结束了」。
         */}
        <div
          className="trash-list doc-list"
          data-audit={!ready ? 'idle' : checking ? 'checking' : checked ? 'done' : 'idle'}
        >
          {ready && identityWarnings.length > 0 && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">身份数据警告 · {identityWarnings.length} 项</span>
                <span className="trash-meta">
                  本警告区只检查本地身份数据，不查询网络。来源键冲突不证明内容同一；请逐条核对，本区不提供修复或合并。
                </span>
              </div>
            </div>
          )}
          {identityWarnings.map((warning, index) => (
            <div key={`identity-${index}`} className="doc-row">
              <div className="trash-info">
                <span className="trash-name">身份数据警告</span>
                <span className="trash-meta">{warning.message}</span>
              </div>
              {actions(`identity-${index}`, warning.message,
                warning.workIds.filter(id => !duplicateWorkIds.has(id)),
                warning.seasonIds.filter(id => !duplicateSeasonIds.has(id) &&
                  !duplicateWorkIds.has(seasonById.get(id)?.workId ?? '')))}
            </div>
          ))}

          {fixableCount >= 2 && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">这 {fixableCount} 处都能自动修</span>
                <span className="trash-meta">
                  会把每一类都列进同一张清单，逐条勾选后再动手；一条失败不影响其他
                </span>
              </div>
              <button className="data-btn" disabled={planBusy || (checking && sourceFixes > 0)} onClick={openFixAll}>
                列清单
              </button>
            </div>
          )}

          {checked && extras.length > 0 && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">待归组或更正显示的番外/剧场版 · {extras.length} 条</span>
                <span className="trash-meta">
                  {extras
                    .slice(0, 3)
                    .map((m) => `${m.realTitle}（原「${m.label || '无季名'}」）`)
                    .join('、')}
                  <br />
                  保留原名和进度，番外不占正片季号。
                </span>
              </div>
              {actions('extras', '待核对的番外/剧场版', [], extras.map((x) => x.seasonId), <button
                className="data-btn"
                disabled={planBusy || checking}
                onClick={() => open('extras', '现在没有要并回的番外')}
              >
                选着并回
              </button>)}
            </div>
          )}

          {checked && twins.length > 0 && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">疑似重复收录的季度 · {twins.length} 组</span>
                <span className="trash-meta">
                  {twins
                    .slice(0, 3)
                    .map((t) => `${t.workTitle}（${t.labels.filter(Boolean).join(' ↔ ') || '无季名'}）`)
                    .join('、')}
                  <br />
                  数据源片名相同，请核对确实是同一季再合并。
                </span>
              </div>
              {actions('twins', '疑似重复收录的季度', [], twins.flatMap((x) => x.seasonIds), <button
                className="data-btn"
                disabled={planBusy || checking}
                onClick={() => open('twins', '现在没有真名相同的两季')}
              >
                选着并成
              </button>)}
            </div>
          )}

          {checked && dupes.length > 0 && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">一季没条目 id，但季号和集数都对得上 · {dupes.length} 组</span>
                <span className="trash-meta">
                  {dupes
                    .slice(0, 3)
                    .map((t) => `${t.workTitle}（${t.labels.filter(Boolean).join(' ↔ ') || '无季名'}）`)
                    .join('、')}
                  <br />
                  没 id 的那季靠「第几季 + 集数」去和有 id 的那季对，两条都对上才认
                </span>
              </div>
              {actions('dupes', '季号和集数相同的季', [], dupes.flatMap((x) => x.seasonIds), <button
                className="data-btn"
                disabled={planBusy || checking}
                onClick={() => open('dupes', '现在没有对得上号的重复季')}
              >
                选着并成
              </button>)}
            </div>
          )}

          {checked && cross.length > 0 && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">多部作品使用相同的主来源键 · {cross.length} 组</span>
                <span className="trash-meta">
                  {cross
                    .slice(0, 3)
                    .map((c) => c.labels.filter(Boolean).join(' ↔ '))
                    .join('、')}
                  <br />
                  {CROSS_HINT}
                </span>
              </div>
              {actions('cross', '主来源键相同的条目', [], cross.flatMap((x) => x.seasonIds), <button
                className="data-btn"
                disabled={planBusy || checking}
                onClick={() => open('cross', '现在没有重复的作品')}
              >
                选着并成
              </button>)}
            </div>
          )}

          {checking && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">正在按数据源核对季度…</span>
                <span className="trash-meta">
                  {progress && progress.total > 0
                    ? `已问 ${progress.done}/${progress.total} 条，问到就判，问不到就跳过`
                    : '正在统计要问哪几条'}
                </span>
              </div>
              <span className="doc-note">核对中</span>
            </div>
          )}
          {checked && !checking && audit.partial && (
            <div className="doc-row">
              <div className="trash-info">
                <span className="trash-name">
                  {audit.unverified > 0 ? `${audit.unverified} 个条目未核对成功` : '还有条目待核对'}
                </span>
                <span className="trash-meta">
                  已核对 {audit.checked} 季{audit.remaining > 0 ? `，${audit.remaining} 个条目尚未排到` : ''}。继续核对时不重查已成功的条目。
                </span>
              </div>
              <button
                className="data-btn"
                disabled={checking}
                onClick={() => setRetry((x) => x + 1)}
              >
                继续核对
              </button>
            </div>
          )}
          {issues.map((i) => (
            <div key={i.kind} className="doc-row">
              <div className="trash-info">
                <span className="trash-name">{i.label}</span>
                <span className="trash-meta">{i.sample.join('、')}</span>
              </div>
              {actions(i.kind, i.label, i.workIds, i.seasonIds, i.fixable && PLAN_OF[i.kind] ? (
                <button
                  className="data-btn"
                  disabled={planBusy}
                  onClick={() => open(PLAN_OF[i.kind]!, '没有可修的了，刷新一下再试')}
                >
                  修
                </button>
              ) : null)}
            </div>
          ))}
          {!ready && <p className="merge-empty">正在读取本地数据…</p>}
          {/* 核对没结束前不说「干净」——那时数据源结论还没回来 */}
          {ready && checked && !checking && !audit.partial && !sourceFixes && issues.length === 0 && identityWarnings.length === 0 && (
            <p className="merge-empty" role="status">没有待处理的问题</p>
          )}
        </div>
      </div>
      </div>

      {plan && (
        <ReviewSheet
          plan={plan}
          busy={planBusy}
          onClose={() => setPlan(null)}
          onConfirm={confirm}
        />
      )}
    </>
  )
}
