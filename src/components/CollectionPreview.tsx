import { useEffect, useRef, useState } from 'react'
import { previewSearchItem } from '@/lib/enrich'
import { summarizeEpisodes } from '@/lib/episodeSummary'
import { readSeasonNo } from '@/lib/guess'
import { finishTarget } from '@/lib/runstate'
import { airedOfItem } from '@/lib/series'
import { sourceItemKey, sourceName, sourceOf, tencentCidOf, youkuDetailPath } from '@/lib/source'
import { canSwitchVerifiedSource, matchLabel, type LibraryMatch } from '@/lib/libraryIdentity'
import { isStandaloneItem } from '@/lib/standalone'
import type { BiliItem, EpisodeMeta, SeasonRow } from '@/types'
import CandidateCover from './CandidateCover'

interface Props {
  items: BiliItem[]
  series: boolean
  compare?: boolean
  requireDetail?: boolean
  workflow?: { mode: 'compare' | 'link' | 'switch'; row: SeasonRow }
  initialKey: string
  inLibrary: (item: BiliItem) => boolean
  libraryMatch: (item: BiliItem) => LibraryMatch | undefined
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: (items: BiliItem[], action?: 'link' | 'unlink' | 'separate' | 'switch', target?: string, watchedEps?: number) => void
}

function episodeLabel(ep: EpisodeMeta): string {
  return `第 ${ep.no} 集${ep.title?.trim() ? ` · ${ep.title.trim()}` : ''}`
}

function CandidateDetails({ item, loading }: { item: BiliItem; loading: boolean }) {
  const episodes = summarizeEpisodes(item.episodes)
  const aired = airedOfItem(item)
  const staleYoukuCount = !!youkuDetailPath(item.pageUrl) && !item.detailsCheckedAt
  const total = staleYoukuCount ? null : item.totalEps
  const shownAired = staleYoukuCount ? null : aired

  return (
    <div className="collect-preview-details">
      {item.type === 'movie' ? <span>电影 / 剧场版 · 按一部记录进度</span> : (
        <span>已播 {shownAired == null ? '未知' : `${shownAired} 集`} · 总集数 {total ?? '未知'}</span>
      )}
      {episodes.first ? (
        <>
          <span>分集资料 {episodes.count} 条 · {episodes.named} 条有标题</span>
          <span>{episodes.count > 1 ? '首条 ' : ''}{episodeLabel(episodes.first)}</span>
          {episodes.last && episodes.count > 1 && <span>末条 {episodeLabel(episodes.last)}</span>}
        </>
      ) : !loading && <span>暂无分集资料</span>}
      {loading ? <span role="status">正在核对原条目…</span>
        : !item.detailsCheckedAt && <span>详情未核对，当前为搜索资料</span>}
    </div>
  )
}

export default function CollectionPreview({ items, series, compare, workflow, requireDetail, initialKey, inLibrary, libraryMatch, busy, error, onClose, onConfirm }: Props) {
  const [watched, setWatched] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const loaded = useRef(new Set<string>())
  const [selected, setSelected] = useState(() => new Set(series
    ? items.filter((item) => !inLibrary(item)).map(sourceItemKey)
    : [initialKey]))
  const [checked, setChecked] = useState<Record<string, BiliItem>>({})

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    for (const item of items) {
      const key = sourceItemKey(item)
      if (!selected.has(key) || item.detailsCheckedAt || loaded.current.has(key)) continue
      void previewSearchItem(item, controller.signal, requireDetail).then((result) => {
        if (controller.signal.aborted) return
        loaded.current.add(key)
        setChecked((previous) => ({ ...previous, [key]: result }))
      })
    }
    return () => controller.abort()
  }, [items, selected, requireDetail])

  const selectedItems = items.filter(item => selected.has(sourceItemKey(item))).map(item => checked[sourceItemKey(item)] ?? item)
  const focus = !series ? selectedItems[0] : undefined
  const hit = focus && libraryMatch(focus)
  const picked = selectedItems.filter(item => !inLibrary(item))
  const differentCount = hit && focus && !!hit.entry.season.totalEps && !!focus.totalEps && hit.entry.season.totalEps !== focus.totalEps
  const canLink = hit && (hit.kind === 'covered' || hit.kind === 'same' || (hit.kind === 'possible' && !differentCount))
  /*
   * 核对（previewSearchItem）只是「把搜索资料换成原条目详情」，不是收录的前置条件。
   *
   * 以前这里要求每一条都 checked 完才允许点确认，于是确定要收的人也得干等
   * 那几秒网络往返——搜索列表里明明已经看清楚了，等待没有任何信息增量。
   *
   * 现在改成：只要有选中就能收。没核对完的照收，但把「这几条用的是搜索资料」
   * 明确写在下面，不偷偷降级，也不假装已经核对过。
   */
  const pendingCount = picked.filter(
    (item) => !item.detailsCheckedAt && !checked[sourceItemKey(item)]
  ).length
  const correctTarget = !hit || hit.entry.season.id === workflow?.row.season.id
  const canSwitch = workflow?.mode === 'switch' && focus && canSwitchVerifiedSource(hit, workflow.row.season.id)
  // 发现卡直达预览时不再经过专区，必须核实原条目。仅单条无歧义收录可附带进度。
  const needsDetail = !!requireDetail && !focus?.detailsCheckedAt
  const maximum = focus && !series && !compare && !workflow && !hit && items.length === 1 && focus.detailsCheckedAt
    ? finishTarget({ totalEps: focus.totalEps, airedEps: airedOfItem(focus) }, focus.type) : null
  const watchedEps = watched && Number(watched) !== 0 ? Number(watched) : undefined
  const invalid = !!watched && (!/^\d{1,7}$/.test(watched) || maximum == null || Number(watched) > maximum)
  const canConfirm = !workflow && !invalid && !needsDetail && picked.length > 0 && (!hit || hit.kind === 'possible')

  function confirm() {
    if (!canConfirm || busy) return
    const keep = series ? items.filter((item) => inLibrary(item) || selected.has(sourceItemKey(item))) : picked
    onConfirm(keep.map((item) => checked[sourceItemKey(item)] ?? item), hit?.kind === 'possible' ? 'separate' : undefined, undefined, watchedEps)
  }

  return (
    <dialog ref={dialog} className="merge-confirm collect-preview" aria-labelledby="collect-preview-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose() }}
      onClick={(e) => {
        if (busy || e.target !== e.currentTarget) return
        const box = e.currentTarget.getBoundingClientRect()
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) onClose()
      }}>
      <div className="trash-head">
        <h3 id="collect-preview-title">{workflow?.mode === 'link' ? '关联备用来源' : workflow?.mode === 'switch' ? '切换主来源' : series ? '收录季度' : compare ? '比较来源' : '收录预览'}</h3>
        <button className="merge-close" aria-label="关闭预览" onClick={onClose} disabled={busy}>×</button>
      </div>
      {workflow && <p className="merge-confirm-hint">目标：{workflow.row.work.title} · {workflow.row.season.label} · 已看 {workflow.row.season.watchedEps} 集</p>}
      <div className="collect-preview-list" role="group" aria-label={series ? '选择季度' : compare ? '选择来源' : '选择版本'}>
        {items.map((item) => {
          const key = sourceItemKey(item)
          const inLib = inLibrary(checked[key] ?? item)
          const chosen = selected.has(key)
          const version = checked[key] ?? item
          const seasonNo = readSeasonNo(item.title)
          let scope: string | null = null
          if (version.type !== 'movie') {
            if (youkuDetailPath(item.pageUrl) || tencentCidOf(item.pageUrl)) scope = '平台编号，可能跨季'
            else if (isStandaloneItem(item)) scope = '独立条目'
            else if (seasonNo) scope = `第 ${seasonNo} 季`
          }
          return (
            <div className={`collect-option${chosen ? ' chosen' : ''}`} key={key}>
              <label className="collect-option-head">
                {(series || items.length > 1) && <input type={series ? 'checkbox' : 'radio'} name="collect-choice"
                  checked={series ? inLib || chosen : chosen} disabled={busy || (series && inLib)}
                  onChange={() => setSelected((previous) => {
                    if (!series) return new Set([key])
                    const next = new Set(previous)
                    if (next.has(key)) next.delete(key)
                    else next.add(key)
                    return next
                  })} />}
                <CandidateCover item={version} />
                <span className="collect-option-label">
                  <strong>{item.title}</strong>
                  <span>
                    {version.sourceTypeLabel && <><span className="search-type">{version.sourceTypeLabel}</span>{' '}</>}
                    {[item.site ?? sourceName(sourceOf(item)), item.yearSeason, scope, inLib && '已在库'].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </label>
              {chosen && <CandidateDetails item={version} loading={!version.detailsCheckedAt && !checked[key]} />}
            </div>
          )
        })}
      </div>
      {needsDetail && !pendingCount && <p className="collect-preview-error" role="alert">未能核实原条目，请返回重试或查看条目。</p>}
      {maximum != null && maximum > 0 && <label className="collect-progress">
        {focus?.type === 'movie' ? <><input type="checkbox" disabled={busy} checked={watched === '1'}
          onChange={e => setWatched(e.target.checked ? '1' : '')}/>已看完 · 记入今天的足迹</> : <>
          已看集数<input type="text" inputMode="numeric" value={watched} placeholder="可选" disabled={busy}
            onChange={e => setWatched(e.target.value)} aria-invalid={invalid} aria-label="已看集数"/>
          <small>最多 {maximum} 集</small>
        </>}
      </label>}
      {invalid && <p className="collect-preview-error" role="alert">{maximum == null ? '条目已变化，请重新核对。' : `请填写 0 至 ${maximum} 的整数。`}</p>}
      {hit && focus && hit.kind !== 'stored' && (
        <div className="collect-link-info">
          <span>{matchLabel(hit)} · {hit.entry.item.title} · 已看 {hit.entry.season.watchedEps}/{hit.entry.season.totalEps ?? '?'} 集</span>
          {(!workflow ? canLink || hit.kind === 'linked' : workflow.mode === 'link' && correctTarget && canLink) && (
            <button className="data-btn" disabled={busy || needsDetail || invalid} onClick={() => onConfirm([focus], hit.kind === 'linked' ? 'unlink' : 'link', hit.entry.season.id)}>
              {hit.kind === 'linked' ? '解除关联' : hit.range ? '记住覆盖范围' : '确认是同一条，关联来源'}
            </button>
          )}
        </div>
      )}
      {workflow?.mode === 'link' && (!hit || !correctTarget || !canLink) && <p className="merge-confirm-hint">{hit?.kind === 'linked' && correctTarget ? '这个来源已关联。' : '此候选没有通过目标季度的来源匹配。请选择其他版本；不会转为新收录。'}</p>}
      {workflow?.mode === 'switch' && !canSwitch && <p className="merge-confirm-hint">只有已关联或已用分集证实为同一整季的候选可以切换。可先核对并关联备用来源。</p>}
      {error && <p className="collect-preview-error" role="alert">{error}</p>}
      <div className="review-foot">
        <span className="review-total">
          {workflow ? '未修改番库' : series ? `待收录 ${picked.length} 条` : watchedEps && !invalid ? '记入今天的足迹' : picked.length ? '加入想看' : '该条目已在库'}
          {!workflow && pendingCount > 0 && ` · ${pendingCount} 条未核对`}
        </span>
        <div className="review-actions">
          <button className="data-btn" onClick={onClose} disabled={busy}>取消</button>
          {workflow?.mode === 'switch' && <button className="data-btn primary" disabled={!canSwitch || busy}
            onClick={() => { if (focus && canSwitch) onConfirm([focus], 'switch', workflow.row.season.id) }}>确认切换主来源</button>}
          {!workflow && <button className="data-btn primary" onClick={confirm} disabled={!canConfirm || busy}>
            {busy ? '正在收录…' : hit?.kind === 'possible' ? '作为不同版本收录' : watchedEps && !invalid ? '收藏并记进度' : pendingCount > 0 && !requireDetail ? '直接收录' : '确认收录'}
          </button>}
        </div>
      </div>
    </dialog>
  )
}
