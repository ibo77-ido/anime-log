import { useEffect, useRef, useState } from 'react'
import { TYPE_ORDER } from '@/lib/sort'
import { REGION_LABEL, STATUS_LABEL, STATUS_ORDER, TYPE_LABEL } from '@/types'
import type { BatchValue } from '../../shared/assistant-app-actions.mjs'
import type { MediaType, Region, Status } from '@/types'

export type BatchMode = 'status' | 'progress' | 'total' | 'type' | 'region' | 'merge' | 'delete'

interface Props {
  mode: BatchMode
  initialChange?: BatchValue
  targets: string[]
  /** 已选条数（季的行数） */
  count: number
  /** 已选作品数：用于作品级操作，和 count 不是一个数 */
  workCount: number
  /** 选中的作品一共有多少季（含没勾的那些）：改类型会一起命中 */
  seasonTotal: number
  onClose: () => void
  onStatus: (s: Status) => void
  onProgress: (n: number) => void
  onTotal: (n: number) => void
  onType: (t: MediaType) => void
  onRegion: (region: Region | null) => void
  mergePrimary: string | null
  mergeWorks: { id: string; title: string }[]
  onMergePrimary: (id: string) => void
  onMerge: () => void
  onDelete: () => void
}

const TITLE: Record<BatchMode, string> = {
  status: '改状态',
  progress: '设进度',
  total: '改总集数',
  type: '改类型',
  region: '改产地',
  merge: '合并作品',
  delete: '删除',
}

export default function BatchSheet({
  mode,
  initialChange, targets,
  count,
  workCount,
  seasonTotal,
  onClose,
  onStatus,
  onProgress,
  onTotal,
  onType,
  onRegion,
  mergePrimary,
  mergeWorks,
  onMergePrimary,
  onMerge,
  onDelete,
}: Props) {
  const initialNumber = typeof initialChange?.value === 'number' ? String(initialChange.value) : ''
  const [num, setNum] = useState(initialNumber)
  const [dropping, setDropping] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  /*
   * 计数的单位必须跟着操作走：
   * 改类型、产地、合并按作品计，其余按季计。
   *
   * 删除这里改过一次口径：原来按作品删——勾了一部三季作品里的一季，
   * 整部三季都进回收站。勾一季就说明只想删这一季，所以现在按季删，
   * 没勾到的季不受影响。
   */
  const unit = mode === 'type' || mode === 'region' || mode === 'merge' ? '部' : '季'
  const shown = unit === '季' ? count : workCount

  useEffect(() => {
    setNum(initialNumber)
    setDropping(false)
    if (mode === 'progress' || mode === 'total') {
      // 等挂载完成再聚焦，否则 iOS 上键盘不弹
      const t = window.setTimeout(() => inputRef.current?.focus(), 60)
      return () => window.clearTimeout(t)
    }
  }, [mode, initialNumber])

  const n = Number(num)
  const valid = Number.isFinite(n) && n > 0 && num.trim() !== ''

  return (
    <div className="batch-mask" onClick={onClose}>
      <div className="batch-pop" onClick={(e) => e.stopPropagation()}>
        <div className="batch-head">
          <span className="batch-title">{TITLE[mode]}</span>
          <span className="batch-count">已选 {shown} {unit}</span>
        </div>

        {(mode === 'delete' || initialChange) && <ul className="batch-targets" aria-label="将操作的季度">{targets.map((name, i) => <li key={i}>{name}</li>)}</ul>}
        {initialChange?.mode === 'status' && <p className="batch-hint">待确认目标状态 · {STATUS_LABEL[initialChange.value]}</p>}
        {initialChange?.mode === 'type' && <p className="batch-hint">待确认目标类型 · {TYPE_LABEL[initialChange.value]}</p>}
        {initialChange?.mode === 'region' && <p className="batch-hint">待确认目标产地 · {initialChange.value ? REGION_LABEL[initialChange.value] : '未标注'}</p>}
        {mode === 'status' && (
          <>
            <div className="batch-chips">
              {(initialChange?.mode === 'status' ? [initialChange.value] : STATUS_ORDER).map((s) => {
                const danger = s === 'dropped'
                if (danger && dropping) {
                  return (
                    <button
                      key={s}
                      className="batch-chip danger-solid"
                      onClick={() => onStatus(s)}
                    >
                      确定清空进度？再点一次
                    </button>
                  )
                }
                return (
                  <button
                    key={s}
                    className="batch-chip"
                    onClick={() => {
                      if (danger) setDropping(true)
                      else onStatus(s)
                    }}
                  >
                    {STATUS_LABEL[s]}
                  </button>
                )
              })}
            </div>
            <p className="batch-hint">
              {dropping
                ? '弃番会把这些季的进度清零，且不能一次性撤销。确认就再点一下。'
                : '共用的规则和单条修改完全一致：改成「看完」会记完成时间，弃番会清空进度。'}
            </p>
          </>
        )}

        {mode === 'progress' && (
          <>
            <div className="batch-input-row">
              <span>看到第</span>
              <input
                ref={inputRef}
                className="data-input batch-num"
                type="number"
                inputMode="numeric"
                min={1}
                value={num}
                onChange={(e) => setNum(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && valid) onProgress(Math.floor(n))
                }}
                placeholder="12"
              />
              <span>集</span>
            </div>
            <p className="batch-hint">
              每条各按自己的上限封顶：已播优先、其次总集数；两样都没有才不设上限。原进度若已经是这个数就不动。
            </p>
            <button
              className="batch-go"
              disabled={!valid}
              onClick={() => onProgress(Math.floor(n))}
            >
              设为第 {valid ? Math.floor(n) : 'N'} 集
            </button>
          </>
        )}

        {mode === 'total' && (
          <>
            <div className="batch-input-row">
              <span>总集数</span>
              <input
                ref={inputRef}
                className="data-input batch-num"
                type="number"
                inputMode="numeric"
                min={1}
                value={num}
                onChange={(e) => setNum(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && valid) onTotal(Math.floor(n))
                }}
                placeholder="12"
              />
              <span>集</span>
            </div>
            <p className="batch-hint">
              改小会把超过的进度钳到新上限，够数了自动转「看完」。剧场版一般填 1。
            </p>
            <button
              className="batch-go"
              disabled={!valid}
              onClick={() => onTotal(Math.floor(n))}
            >
              改成 {valid ? Math.floor(n) : 'N'} 集
            </button>
          </>
        )}

        {mode === 'type' && (
          <>
            <div className="batch-chips">
              {(initialChange?.mode === 'type' ? [initialChange.value] : TYPE_ORDER).map((t) => (
                <button key={t} className="batch-chip" onClick={() => onType(t)}>
                  {TYPE_LABEL[t]}
                </button>
              ))}
            </div>
            <p className="batch-hint">
              类型挂在作品上，同一次选中的多季会一起改（共 {seasonTotal} 季）。剧场版按「看没看」算进度，不看集数。
            </p>
          </>
        )}

        {mode === 'region' && (
          <>
            <div className="batch-chips">
              {(initialChange?.mode === 'region' ? initialChange.value ? [initialChange.value] : [] : Object.keys(REGION_LABEL) as Region[]).map((region) => (
                <button key={region} className="batch-chip" onClick={() => onRegion(region)}>{REGION_LABEL[region]}</button>
              ))}
              {(initialChange?.mode !== 'region' || initialChange.value === null) && <button className="batch-chip" onClick={() => onRegion(null)}>未标注</button>}
            </div>
            <p className="batch-hint">按作品修改，同一部的所有季都生效，自动补全不会覆盖手动选择。</p>
          </>
        )}

        {mode === 'merge' && (
          <>
            <label className="edit-field">
              <span>保留为主作品</span>
              <select className="data-input" value={mergePrimary ?? ''} onChange={(e) => onMergePrimary(e.target.value)}>
                {mergeWorks.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
              </select>
            </label>
            <p className="batch-hint">其余选中作品的季度并入主作品；观看进度随季度保留。</p>
            <div className="batch-actions">
              <button className="batch-chip" onClick={onClose}>取消</button>
              <button className="batch-chip" disabled={!mergePrimary || workCount < 2} onClick={onMerge}>确认合并</button>
            </div>
          </>
        )}

        {mode === 'delete' && (
          <>
            <p className="batch-hint danger-text">
              选中的 {count} 季会移进回收站，同一部作品里没勾到的季不受影响。
              7 天内可以恢复，之后自动清除。
            </p>
            <div className="batch-actions">
              <button className="batch-chip" onClick={onClose}>取消</button>
              <button className="batch-chip danger-solid" onClick={onDelete}>
                删除 {count} 季
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
