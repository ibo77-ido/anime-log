import { useEffect, useMemo, useState } from 'react'
import type { ReviewPlan, ReviewSection } from '@/lib/reviewPlan'

/**
 * 逐条确认面板。
 *
 * 用来接住一切「系统按规则猜的」操作：合并季度、番外并回、合并同系列、补季。
 * 规则是死的，数据是活的——系统认错的，用户在这里取消勾选；
 * 系统漏掉的，从每组下面的「还没选」里补上。确认之前一条都不写库。
 */
interface Props {
  plan: ReviewPlan
  busy?: boolean
  onClose: () => void
  /** key = section.id，value = 勾上的 item id；choices = 下拉框选择（item.id → value） */
  onConfirm: (picked: Record<string, string[]>, choices: Record<string, string>) => void | Promise<void>
}

export default function ReviewSheet({ plan, busy = false, onClose, onConfirm }: Props) {
  /*
   * 必须按 plan 缓存：直接 `plan.actions.map(...)` 的话每次渲染都是新数组，
   * 下面那个「数据变了就重置默认值」的 effect 就会**每次渲染都跑**——
   * 用户勾一下、选一下，立刻被打回默认值。勾选框和候选下拉都会失灵。
   */
  const sections: ReviewSection[] = useMemo(() => plan.actions.map((a) => a.section), [plan])

  const initial = useMemo(() => {
    const out: Record<string, Set<string>> = {}
    for (const sec of sections) {
      out[sec.id] = new Set(sec.items.filter((i) => i.checked !== false && !i.disabled).map((i) => i.id))
    }
    return out
  }, [sections])

  /** 下拉框的默认选择：清单里给了 defaultOption 就用它，否则用第一项 */
  const initialChoices = useMemo(() => {
    const out: Record<string, string> = {}
    for (const sec of sections) {
      for (const it of sec.items) {
        if (!it.options?.length) continue
        out[it.id] = it.defaultOption ?? it.options[0].value
      }
    }
    return out
  }, [sections])

  const [picked, setPicked] = useState<Record<string, Set<string>>>(initial)
  const [choices, setChoices] = useState<Record<string, string>>(initialChoices)

  // 数据变了（核对重新跑完）就按新的默认值重来，别留上一轮的勾选
  useEffect(() => {
    setPicked(initial)
    setChoices(initialChoices)
  }, [initial, initialChoices])

  const toggle = (secId: string, itemId: string) => {
    setPicked((prev) => {
      const next = { ...prev }
      const set = new Set(next[secId] ?? [])
      if (set.has(itemId)) set.delete(itemId)
      else set.add(itemId)
      next[secId] = set
      return next
    })
  }

  const setAll = (secId: string, on: boolean) => {
    const sec = sections.find((s) => s.id === secId)
    if (!sec) return
    setPicked((prev) => ({
      ...prev,
      [secId]: new Set(on ? sec.items.filter((i) => !i.disabled).map((i) => i.id) : []),
    }))
  }

  const total = sections.reduce((n, s) => n + (picked[s.id]?.size ?? 0), 0)
  const short = sections.filter((s) => (s.min ?? 0) > (picked[s.id]?.size ?? 0))

  const confirm = async () => {
    if (busy || short.length) return
    const out: Record<string, string[]> = {}
    for (const s of sections) out[s.id] = [...(picked[s.id] ?? [])]
    // 只把真正勾上的那些的选择带过去，没勾的选了也不算数
    const chosen: Record<string, string> = {}
    for (const s of sections) {
      for (const it of s.items) {
        if (!it.options?.length) continue
        if (!picked[s.id]?.has(it.id)) continue
        chosen[it.id] = choices[it.id] ?? it.defaultOption ?? it.options[0].value
      }
    }
    await onConfirm(out, chosen)
  }

  return (
    <div className="merge-confirm-mask review-mask" onClick={onClose}>
      <div className="merge-confirm review-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="trash-head">
          <h3>{plan.title}</h3>
          <button className="merge-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="merge-confirm-hint">{plan.hint}</p>

        <div className="review-list">
          {sections.map((sec) => {
            const set = picked[sec.id] ?? new Set<string>()
            const chosen = sec.items.filter((i) => set.has(i.id))
            const need = sec.min ?? 0
            return (
              <section className="review-sec" key={sec.id} data-sec={sec.id}>
                <div className="review-sec-head">
                  <span className="review-sec-title">{sec.title}</span>
                  <span className="review-sec-count">
                    选了 {chosen.length} / {sec.items.length}
                  </span>
                  <button className="review-mini" onClick={() => setAll(sec.id, true)}>全选</button>
                  <button className="review-mini" onClick={() => setAll(sec.id, false)}>清除</button>
                </div>
                {sec.hint && <p className="review-sec-hint">{sec.hint}</p>}
                {sec.items.map((it) => {
                  const on = set.has(it.id)
                  return (
                    <label
                      key={it.id}
                      className={`review-row${on ? ' on' : ''}${it.disabled ? ' off' : ''}`}
                      data-id={it.id}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={it.disabled}
                        onChange={() => toggle(sec.id, it.id)}
                      />
                      <span className="review-label">{it.label}</span>
                      {it.options && it.options.length > 0 && (
                        /*
                         * 候选下拉框。包在 label 里，点它不能顺手把勾取消掉，
                         * 所以把冒泡掐断——不然选一次候选＝勾/取消一次，很难用。
                         */
                        <select
                          className="review-select"
                          value={choices[it.id] ?? it.defaultOption ?? it.options[0].value}
                          disabled={it.disabled || !on}
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const v = e.target.value
                            setChoices((prev) => ({ ...prev, [it.id]: v }))
                          }}
                        >
                          {it.options.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                      {it.meta && <span className="review-meta">{it.meta}</span>}
                    </label>
                  )
                })}
                {need > chosen.length && (
                  <p className="review-need">
                    至少选 {need} 个才会执行这一组；现在选了 {chosen.length} 个。
                  </p>
                )}
              </section>
            )
          })}
        </div>

        <div className="review-foot">
          <span className="review-total">共选中 {total} 条</span>
          <div className="review-actions">
            <button className="data-btn" onClick={onClose} disabled={busy}>取消</button>
            <button
              className="data-btn primary"
              onClick={confirm}
              disabled={busy || total === 0 || short.length > 0}
            >
              {busy ? '处理中…' : plan.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
