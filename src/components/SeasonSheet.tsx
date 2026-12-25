import AskAssistant from '@/components/AskAssistant'
import { useEffect, useRef, useState } from 'react'
import { db, deleteSeason, detachSeason, moveSeasonTo, renameSeason } from '@/db'
import { useLive } from '@/lib/useLive'

interface Props {
  initialTarget?: { seasonId: string; split: boolean }
  workId: string
  title: string
  onClose: () => void
  onToast: (message: string) => void
}

/** 长按多久才进入拖动。短了会和滚动抢，长了像卡住 */
const LONG_PRESS = 320
/** 手指移动超过这个距离，说明人家想滚动，不是想拖 */
const MOVE_TOLERANCE = 10

/**
 * 季度管理：改名、长按拖动排序、把误收的一季移出成独立作品、删掉多收的那一季。
 *
 * 排序不再用上下箭头：一季一季点着挪，挪五季要点十下，还得先算清楚点几下。
 * 现在是按住一行拖到目标位置松手，落库时统一重排成 1..n。
 */
export default function SeasonSheet({ workId, title, onClose, onToast, initialTarget }: Props) {
  const seasons = useLive(() => db.seasons.where('workId').equals(workId).toArray()) ?? []
  const sorted = [...seasons].sort((a, b) => a.order - b.order)
  // 番外不占季号：三季正片 + 两条番外不是「5 季」
  const extraCount = seasons.filter((s) => s.kind === 'extra').length
  const mainCount = seasons.length - extraCount

  /** 正在编辑的季名草稿；不改就不写库 */
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [confirm, setConfirm] = useState<{ kind: 'delete' | 'detach'; id: string } | null>(null)

  const listRef = useRef<HTMLDivElement | null>(null)
  const press = useRef<{ id: string; index: number; y: number; timer: number } | null>(null)
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; y: number; dy: number; height: number } | null>(null)

  useEffect(() => {
    setDrafts({})
    setConfirm(null)
  }, [workId])

  const targeted = useRef<string | null>(null)
  useEffect(() => {
    if (!initialTarget || targeted.current === initialTarget.seasonId || !seasons.some(season => season.id === initialTarget.seasonId)) return
    targeted.current = initialTarget.seasonId
    const ref = listRef.current?.querySelector<HTMLElement>(`[data-season-id="${CSS.escape(initialTarget.seasonId)}"]`)
    ref?.scrollIntoView({ block: 'nearest' })
    if (initialTarget.split && seasons.length > 1) setConfirm({ kind: 'detach', id: initialTarget.seasonId })
  }, [initialTarget, seasons])

  /** 拖动时别让列表自己滚：滚动会让指针和行错位 */
  useEffect(() => {
    if (!drag) return
    const el = listRef.current
    if (!el) return
    const prev = el.style.overflowY
    el.style.overflowY = 'hidden'
    return () => { el.style.overflowY = prev }
  }, [drag])

  const labelOf = (id: string, fallback: string) => drafts[id] ?? fallback

  /** 直接读输入框里的值，不依赖 state —— 失焦可能发生在 React 重渲染之前 */
  const commitLabel = async (id: string, fallback: string, value: string) => {
    const next = value.trim()
    if (!next || next === fallback) {
      setDrafts((d) => {
        const copy = { ...d }
        delete copy[id]
        return copy
      })
      return
    }
    await renameSeason(id, next)
    setDrafts((d) => {
      const copy = { ...d }
      delete copy[id]
      return copy
    })
    onToast('季名已改')
  }

  const remove = async (id: string) => {
    if (confirm?.kind !== 'delete' || confirm.id !== id) {
      setConfirm({ kind: 'delete', id })
      return
    }
    // 删的是最后一季时记下来：作品会留在库里但没季，这个面板也没东西可管了
    const wasLast = sorted.length === 1
    const r = await deleteSeason(id)
    setConfirm(null)
    onToast(
      r.ok
        ? wasLast
          ? '这一季已删除，作品留在全库里（没有季度）'
          : '这一季已删除'
        : r.reason ?? '删不掉'
    )
    if (r.ok && wasLast) onClose()
  }

  /** 移出：把这季原样拆成一部新作品，不删任何记录 */
  const detach = async (id: string) => {
    if (confirm?.kind !== 'detach' || confirm.id !== id) {
      setConfirm({ kind: 'detach', id })
      return
    }
    setConfirm(null)
    const r = await detachSeason(id)
    onToast(r.ok ? `已移出：「${r.title}」现在是独立作品` : r.reason ?? '移不出')
  }

  /* ---------- 长按拖动 ---------- */

  const beginPress = (e: React.PointerEvent<HTMLDivElement>, id: string, index: number) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const target = e.target as HTMLElement
    // 按钮上的长按另有含义（触发操作、长按菜单），不接管
    if (target.closest('button, textarea')) return
    /*
     * 触摸时输入框上的长按是「选词 / 弹出菜单」，让给系统；
     * 想拖动就按左边的把手。鼠标没有这层冲突，整行都能按。
     */
    if (e.pointerType !== 'mouse' && target.closest('input')) return
    const row = e.currentTarget
    const y = e.clientY
    const pointerId = e.pointerId
    const timer = window.setTimeout(() => {
      try { row.setPointerCapture(pointerId) } catch { /* 部分浏览器不支持，不影响拖动 */ }
      const height = row.getBoundingClientRect().height
      setDrag({ id, from: index, to: index, y, dy: 0, height })
      press.current = null
    }, LONG_PRESS)
    press.current = { id, index, y, timer }
  }

  const movePointer = (e: React.PointerEvent) => {
    const p = press.current
    if (p && Math.abs(e.clientY - p.y) > MOVE_TOLERANCE) {
      window.clearTimeout(p.timer)
      press.current = null
    }
    if (!drag) return
    e.preventDefault()
    const dy = e.clientY - drag.y
    const to = Math.max(0, Math.min(sorted.length - 1, drag.from + Math.round(dy / drag.height)))
    setDrag({ ...drag, dy, to })
  }

  const endPress = async () => {
    const p = press.current
    if (p) {
      window.clearTimeout(p.timer)
      press.current = null
    }
    const d = drag
    setDrag(null)
    if (d && d.to !== d.from) await moveSeasonTo(d.id, d.to)
  }

  /** 别的行要给被拖的那行让位 */
  const shiftFor = (index: number, id: string) => {
    if (!drag || drag.id === id) return 0
    if (drag.from < drag.to && index > drag.from && index <= drag.to) return -drag.height
    if (drag.from > drag.to && index >= drag.to && index < drag.from) return drag.height
    return 0
  }

  return (
    <div className="merge-confirm-mask" onClick={onClose}>
      <div className="merge-confirm season-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="trash-head">
          <h3>管理季度</h3><AskAssistant modal scope={{kind:'native',label:`管理季度 · ${title}`,ids:seasons.map(s => s.id)}} />
          <button className="merge-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="merge-confirm-hint">
          {title} · {mainCount} 季
          {extraCount > 0 ? ` + ${extraCount} 条番外` : ''}
          。改季名、长按一行拖动排序；只影响这一部作品。
        </p>

        <div className="season-list" ref={listRef}>
          {sorted.map((s, i) => {
            const dragging = drag?.id === s.id
            const shift = shiftFor(i, s.id)
            return (
              <div
                key={s.id}
                data-season-id={s.id}
                className={`season-row${dragging ? ' dragging' : ''}`}
                style={dragging
                  ? { transform: `translateY(${drag!.dy}px)` }
                  : { transform: shift ? `translateY(${shift}px)` : undefined }}
                onPointerDown={(e) => beginPress(e, s.id, i)}
                onPointerMove={movePointer}
                onPointerUp={() => void endPress()}
                onPointerCancel={() => void endPress()}
              >
                <span className="season-no" aria-hidden="true">
                  <span className="season-grip">⠿</span>{i + 1}
                </span>
                <input
                  className="data-input season-name"
                  value={labelOf(s.id, s.label)}
                  aria-label={`第 ${i + 1} 季的名字`}
                  onChange={(e) => setDrafts((d) => ({ ...d, [s.id]: e.target.value }))}
                  onBlur={(e) => commitLabel(s.id, s.label, e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  }}
                />
                <div className="season-ops">
                  <button
                    className={`season-btn${confirm?.kind === 'detach' && confirm.id === s.id ? ' armed' : ''}`}
                    disabled={sorted.length <= 1}
                    onClick={() => void detach(s.id)}
                    title="移出这一季：拆成一部独立作品，进度和记录都保留"
                  >
                    {confirm?.kind === 'detach' && confirm.id === s.id ? '确认拆分' : '移出'}
                  </button>
                  <button
                    className={`season-btn danger${confirm?.kind === 'delete' && confirm.id === s.id ? ' armed' : ''}`}
                    onClick={() => void remove(s.id)}
                  >
                    {confirm?.kind === 'delete' && confirm.id === s.id ? '确认' : '删'}
                  </button>
                </div>
              </div>
            )
          })}
        </div>

        <p className="trash-warn">
          {sorted.length === 1
            ? '这是最后一季，删掉后作品仍留在库里，但没有季度；在全库页可以再删掉它。'
            : '删掉一季会连同它的进度记录一起消失；「移出」则是原样拆成独立作品，一条记录都不删。'}
        </p>
      </div>
    </div>
  )
}
