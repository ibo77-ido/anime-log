import AskAssistant from '@/components/AskAssistant'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ChevronDown, Clapperboard, Dices, Flame, ListPlus, Plus, RotateCw, Search, Sparkles, X } from 'lucide-react'
import CandidateCover from '@/components/CandidateCover'
import type { BgmCalendarDay, BgmCard } from '@/lib/bgmDiscover'
import { searchableNames } from '@/lib/libraryIdentity'
import { readList, writeList, writePref } from '@/lib/prefs'
import { displayLabel } from '@/lib/series'
import { bangumiSubjectUrl } from '@/lib/source'
import { solidChars } from '@/lib/text'
import { addToMonthPlan, migrateMonthPlans, monthPlanTarget, readMonthPlan, removeFromMonthPlan } from '@/lib/monthPlan'
import { useLive } from '@/lib/useLive'
import { bangumiOwners, nextDraw, POOL_KEY, popularAiring, popularAsItem, readDrawPool } from '@/lib/watchPlanner'
import { calendarProgress } from '@/lib/weeklyCalendar'
import { STATUS_LABEL, type BiliItem, type SeasonRow } from '@/types'
import type { QueueOp } from '../../shared/assistant-app-actions.mjs'
import './watchPlanner.css'

const BLOCKED = 'anime-log-watch-blocked'
const PICKS = 'anime-log-watch-passed'
const FILTERS = ['想看', '本月计划', '现在能看', '全库', '临时加入'] as const
type Filter = typeof FILTERS[number]

interface Pick {
  key: string
  aliases: string[]
  title: string
  detail: string
  cover: string | null
  row?: SeasonRow
  remote?: BgmCard
}


interface Props {
  requestedPanel?: { page: 'month_plan' | 'draw' | 'draw_one' | 'popular' | 'picker'; seasonId?: string; operation?: QueueOp; seed: number }
  loading?: boolean
  onPanelHandled?: (seed: number) => void
  todayAt: number
  month: string
  rows: SeasonRow[]
  days: BgmCalendarDay[]
  fetchedAt: number | null
  calendarStatus: 'loading' | 'ready' | 'stale' | 'unavailable'
  confirmedToday: ReadonlySet<string>
  scheduledToday: string[]
  onOpen: (row: SeasonRow) => void
  onCollect: (item: BiliItem) => void
  onNotice: (message: string) => void
}

export default function WatchPlanner({ requestedPanel, loading, onPanelHandled, todayAt, month, rows, days, fetchedAt, calendarStatus, confirmedToday, scheduledToday, onOpen, onCollect, onNotice }: Props) {
  const monthNumber = Number(month.slice(5))
  const savedDay = `day:${todayAt}`
  const [planReady, setPlanReady] = useState(false)
  const [planError, setPlanError] = useState('')
  const [planBusy, setPlanBusy] = useState(false)
  const planRows = useLive(() => readMonthPlan(month), [month])
  const plans = new Set(planRows?.filter(entry => entry.month === month).map(entry => `season:${entry.seasonId}`))
  const planDisabled = !planReady || planRows === undefined || planBusy
  const [blocked, setBlocked] = useState(() => readList(BLOCKED))
  const [passed, setPassed] = useState(() => {
    const [day, ...keys] = readList(PICKS)
    return day === savedDay ? keys : []
  })
  const [pool, setPool] = useState(readDrawPool)
  const [batch, setBatch] = useState({ index: 0, seen: [] as string[] })
  const [filter, setFilter] = useState<Filter>('想看')
  const [query, setQuery] = useState('')
  const [planQuery, setPlanQuery] = useState('')
  const [result, setResult] = useState(false)
  const [showPool, setShowPool] = useState(false)
  const [recommendation, setRecommendation] = useState('接着追')
  const [managePlan, setManagePlan] = useState(false)
  const [muting, setMuting] = useState(false)
  const drawDialog = useRef<HTMLDialogElement>(null)
  const planDialog = useRef<HTMLDialogElement>(null)
  const revealed = useRef<HTMLHeadingElement>(null)
  const handledPanel = useRef<number | undefined>(undefined)


  const loadPlans = async () => {
    setPlanError('')
    try { await migrateMonthPlans(); setPlanReady(true) }
    catch { setPlanError('读取旧月计划失败，请重试。') }
  }
  useEffect(() => { void loadPlans() }, [])
  useEffect(() => writeList(BLOCKED, blocked), [blocked])
  useEffect(() => writeList(PICKS, [savedDay, ...passed]), [savedDay, passed])
  useEffect(() => writePref(POOL_KEY, JSON.stringify(pool)), [pool])

  const popular = useMemo(() => popularAiring(days), [days])
  const owners = useMemo(() => bangumiOwners(rows), [rows])
  const library = useMemo<Pick[]>(() => {
    const links = new Map<string, string[]>()
    for (const [key, row] of owners) {
      if (row) links.set(row.season.id, [...links.get(row.season.id) ?? [], key])
    }
    return rows.map((row) => {
      const { work, season, multi } = row
      const key = `season:${season.id}`
      const label = multi || season.kind === 'extra' || season.order > 1 ? displayLabel(season) : ''
      return { key, aliases: [key, ...links.get(season.id) ?? []], title: work.title, row,
        detail: [label !== work.title && label, STATUS_LABEL[season.status]].filter(Boolean).join(' · '), cover: season.coverUrl ?? work.coverUrl }
    }).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN') || (a.row!.season.order - b.row!.season.order))
  }, [owners, rows])
  const remote = (card: BgmCard): Pick => {
    const key = `bgm:${card.id}`
    return library.find((item) => item.aliases.includes(key)) ?? {
      key, aliases: [key], title: card.title, detail: ['Bangumi', card.platform, '库外条目'].filter(Boolean).join(' · '), cover: card.cover, remote: card,
    }
  }
  const hot = popular && remote(popular)
  const extras = pool.temporary.map(remote).filter((item) => item.remote)
  const all = [...library, ...extras]
  const matches = (item: Pick, word: string) => !solidChars(word) || (item.row ? searchableNames(item.row.work, item.row.season) : [item.title])
    .some((name) => solidChars(name).includes(solidChars(word)))
  const hasAny = (keys: readonly string[], item: Pick) => item.aliases.some((key) => keys.includes(key))
  const isBlocked = (item: Pick) => hasAny(blocked, item)
  const planned = library.filter((item) => plans.has(item.key))
  const completed = planned.filter((item) => item.row?.season.status === 'done').length
  const canWatch = (item: Pick) => item.row?.season.status === 'watching' && (calendarProgress(item.row).pending ?? 0) > 0
  const eligible = (item: Pick) => !isBlocked(item) && !hasAny(passed, item)

  const continuing = library.filter((item) => eligible(item) && canWatch(item)).sort((a, b) => {
    const today = (item: Pick) => confirmedToday.has(item.row!.season.id) ? 2 : Number(scheduledToday.includes(item.row!.season.id))
    return today(b) - today(a) || (b.row!.season.lastWatchedAt ?? 0) - (a.row!.season.lastWatchedAt ?? 0)
  })
  const planPicks = planned.filter((item) => eligible(item) && ['wish', 'watching'].includes(item.row!.season.status))
  const pickNext = (items: Pick[]) => items.find((item) => !hasAny(batch.seen, item)) ?? items[batch.index % items.length]
  const first = pickNext(continuing.filter((item) => item.row!.work.id !== hot?.row?.work.id))
  const second = pickNext(planPicks.filter((item) => item.row!.work.id !== first?.row?.work.id && item.row!.work.id !== hot?.row?.work.id))
  const chosen = all.filter((item) => hasAny(pool.selected, item))
  const remaining = chosen.filter((item) => !hasAny(pool.drawn, item))
  useEffect(() => {
    if (result) revealed.current?.focus()
  }, [result, pool.last])
  const last = chosen.find((item) => pool.last != null && item.aliases.includes(pool.last))
  const viewRows = (filter === '想看' ? library.filter((item) => item.row!.season.status === 'wish')
    : filter === '本月计划' ? planned
    : filter === '现在能看' ? library.filter(canWatch)
    : filter === '临时加入' ? all.filter((item) => pool.temporary.some((card) => item.aliases.includes(`bgm:${card.id}`)))
    : library).filter((item) => matches(item, query))

  const beginDraw = (card?: BgmCard) => {
    setResult(false)
    setShowPool(false)
    setQuery('')
    setFilter(card ? '临时加入' : '想看')
    if (card) {
      const item = remote(card)
      setPool((current) => ({ ...current,
        selected: hasAny(current.selected, item) ? current.selected : [...current.selected, item.key],
        temporary: [...current.temporary.filter((entry) => entry.id !== card.id), card],
      }))
    }
    drawDialog.current?.showModal()
  }
  const toggle = (item: Pick) => setPool((current) => ({ ...current, selected: hasAny(current.selected, item)
    ? current.selected.filter((key) => !item.aliases.includes(key)) : [...current.selected, item.key] }))
  const addVisible = () => setPool((current) => ({ ...current, selected: [...current.selected,
    ...viewRows.filter((item) => !isBlocked(item) && !hasAny(current.selected, item)).map((item) => item.key)] }))
  const draw = (cards = chosen, useList = false) => {
    const item = nextDraw(cards, pool.drawn)
    if (!item) return
    setPool((current) => ({ ...current, selected: useList ? cards.map((entry) => entry.key) : current.selected,
      drawn: [...new Set([...current.drawn, ...item.aliases])], last: item.key }))
    setResult(true)
  }
  useEffect(() => {
    if (!requestedPanel || loading || handledPanel.current === requestedPanel.seed) return
    handledPanel.current = requestedPanel.seed
    onPanelHandled?.(requestedPanel.seed)
    if (requestedPanel.page === 'popular') setRecommendation('本期热门')
    if (requestedPanel.page === 'draw' || requestedPanel.page === 'draw_one') {
      if (!drawDialog.current?.open) beginDraw()
      const op = requestedPanel.operation ?? (requestedPanel.page === 'draw_one' ? 'draw_one' : undefined)
      if (op === 'draw_one') {
        if (remaining.length) draw()
        else onNotice('当前卡池没有可抽的牌，先选择作品或重洗。')
      } else if (op === 'draw_reset') {
        setPool(current => ({ ...current, drawn: [], last: null })); setResult(false)
        onNotice('本轮卡池已重洗，选中的作品不变')
      } else if (op === 'draw_add' || op === 'draw_remove') {
        const item = library.find(pick => pick.row?.season.id === requestedPanel.seasonId)
        if (!item) { onNotice('目标季度已不在番库，抽卡池未更改'); return }
        if (op === 'draw_add' && isBlocked(item)) { onNotice('这部作品已设为不再推荐，请先解除，再加入卡池'); return }
        const wasSelected = hasAny(pool.selected, item)
        if (op === 'draw_add' ? !wasSelected : wasSelected) toggle(item)
        setFilter('全库'); setQuery(item.title); setShowPool(false)
        onNotice(op === 'draw_add' ? `${item.title} · 已在抽卡池` : `${item.title} · 不在抽卡池`)
      }
    }
    if (requestedPanel.page === 'month_plan' && !planDialog.current?.open) { setManagePlan(false); planDialog.current?.showModal() }
  }, [requestedPanel, loading, onPanelHandled])
  const quickPool = viewRows.filter((item) => eligible(item) && item.row?.season.status !== 'done' && item.row?.season.status !== 'dropped')
  const updatePlan = async (item: Pick, adding: boolean) => {
    if (!item.row || planDisabled) return
    setPlanBusy(true)
    setPlanError('')
    try {
      if (adding) {
        const { added } = await addToMonthPlan(month, [monthPlanTarget(item.row)])
        if (added && !drawDialog.current?.open && !planDialog.current?.open) onNotice(`已加入${monthNumber}月补番计划`)
      } else await removeFromMonthPlan(month, item.row.season.id)
    } catch (error) {
      const message = error instanceof Error && error.name === 'Error' ? error.message : '月计划保存失败，请重试。'
      setPlanError(message)
      if (!planDialog.current?.open && !drawDialog.current?.open) onNotice(message)
    } finally { setPlanBusy(false) }
  }
  const openItem = (item: Pick) => {
    drawDialog.current?.close()
    if (item.row) onOpen(item.row)
    else if (item.remote) onCollect(popularAsItem(item.remote))
  }
  const nextBatch = () => setBatch((current) => ({ index: current.index + 1,
    seen: [...new Set([...current.seen, ...first?.aliases ?? [], ...second?.aliases ?? []])],
  }))
  const dismiss = (item: Pick, permanent: boolean) => {
    const update = permanent ? setBlocked : setPassed
    update((current) => [...new Set([...current, ...item.aliases])])
    onNotice(permanent ? '已从系统推荐和快速选入中排除' : '已跳过，明天仍可重新推荐')
  }
  const cover = (item: Pick, className = 'watch-cover') => <CandidateCover className={className} item={{ title: item.title,
    cover: item.cover, source: item.row ? item.row.season.source : 'bgm' }} />

  return (
    <section id="r7-recommendations" className="watch-planner" aria-labelledby="watch-title">
      <header className="watch-header">
        <div><h2 id="watch-title">今天看什么</h2></div>
        <div className="watch-header-actions">
          <button type="button" className="watch-secondary watch-manage" onClick={() => { setManagePlan(false); planDialog.current?.showModal() }}>管理计划</button>
          <button type="button" className="watch-secondary" onClick={nextBatch} disabled={!first && !second}><RotateCw size={15} aria-hidden="true" /> 换一批</button>
          <button type="button" className="watch-primary" onClick={() => beginDraw()}><Dices size={18} aria-hidden="true" /> 抽一张</button>
        </div>
      </header>
      <div className="watch-pick-tabs" role="group" aria-label="推荐类别">
        {['接着追', '本月计划', '本期热门'].map((title) => <button type="button" key={title} aria-pressed={recommendation === title} onClick={() => setRecommendation(title)}>{title}</button>)}
      </div>
      <div className="watch-picks">
        {([
          { title: '接着追', icon: <Clapperboard size={17} />, item: first, empty: '在追的作品里暂无确认可看的新集' },
          { title: '本月计划', icon: <ListPlus size={17} />, item: second, empty: '暂无可推荐的本月计划' },
          { title: '本期热门', icon: <Flame size={17} />, item: hot, empty: calendarStatus === 'loading' ? '正在读取 Bangumi 热度…' : '暂时没有可核实的在看人数' },
        ]).map(({ title, icon, item, empty }) => {
          const isHot = title === '本期热门'
          const waiting = item?.row && calendarProgress(item.row).pending
          return <article className={`watch-pick${isHot ? ' watch-pick-hot' : ''}${recommendation === title ? ' watch-pick-selected' : ''}`} key={title}>
            <h3><span aria-hidden="true">{icon}</span>{title}</h3>
            {item ? <>
              <div className="watch-pick-content">
                {cover(item)}
                <div><strong>{item.title}</strong><small>{item.detail}</small>
                  <p>{isHot && popular ? `${popular.watching?.toLocaleString('zh-CN')} 人在看 · Bangumi`
                    : waiting ? `${title === '接着追' && confirmedToday.has(item.row!.season.id) ? '今天已更新 · ' : title === '接着追' && scheduledToday.includes(item.row!.season.id) ? '今天排期 · ' : ''}待看 ${waiting} 集` : '已列入本月计划'}</p>
                </div>
              </div>
              {isHot && <small className="watch-freshness">{fetchedAt ? `${new Date(fetchedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 更新` : '更新时间未提供'}{calendarStatus === 'stale' ? ' · 上次记录' : ''}</small>}
              <div className="watch-pick-actions">
                <button type="button" className="watch-link" onClick={() => openItem(item)}>{item.remote ? '加入想看' : item.row?.season.status === 'wish' ? '查看作品' : '继续看'}<ArrowRight size={14} aria-hidden="true" /></button>
                {isHot && popular ? <button type="button" className="watch-secondary watch-small" onClick={() => beginDraw(popular)}>加入本次抽卡</button>
                  : <details className="watch-options"><summary>更多<span className="weekly-sr"> · {item.title}</span><ChevronDown size={13} aria-hidden="true" /></summary>
                    <div>
                      {item.row && !plans.has(item.key) && <button type="button" disabled={planDisabled} onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); void updatePlan(item, true) }}>加入本月</button>}
                      <button type="button" onClick={() => dismiss(item, false)}>今天跳过</button><button type="button" onClick={() => dismiss(item, true)}>不再推荐</button>
                    </div></details>}
              </div>
            </> : <div className="watch-pick-empty">{empty}{title === '本月计划' && <button type="button" className="watch-link" onClick={() => { setManagePlan(true); planDialog.current?.showModal() }}>去选作品 <ArrowRight size={14} aria-hidden="true" /></button>}</div>}
          </article>
        })}
      </div>
      {!!blocked.length && <div className="watch-settings"><button type="button" className="watch-link" aria-expanded={muting} onClick={() => setMuting(!muting)}>管理不再推荐</button>
        {muting && <ul>{library.filter(isBlocked).map((item) => <li key={item.key}><span>{item.title} · {item.detail}</span><button type="button" className="watch-link" onClick={() => setBlocked((current) => current.filter((key) => !item.aliases.includes(key)))}>恢复推荐</button></li>)}</ul>}
      </div>}

      <dialog className="watch-dialog watch-draw" aria-labelledby="draw-title" ref={drawDialog}>
        <header className="watch-dialog-head"><span className="watch-dialog-icon"><Dices size={22} aria-hidden="true" /></span><div><h2 id="draw-title">今晚抽一张</h2><AskAssistant modal scope={{kind:'native',label:'抽卡池 · 本轮未抽',ids:remaining.flatMap(item => item.row?.season.id ?? [])}} /><p>{result ? '已翻开本轮的一张牌' : '勾选想看的季度，混成你的卡池'}</p></div><button type="button" className="watch-icon" aria-label="关闭抽卡" onClick={() => drawDialog.current?.close()}><X size={21} aria-hidden="true" /></button></header>
        {result && last ? (
          <div className="watch-reveal" key={last.key}>
            <div className="watch-reveal-card">{cover(last, 'watch-cover watch-reveal-cover')}<div><p><Sparkles size={16} aria-hidden="true" />本轮还剩 {remaining.length} 张</p><h3 ref={revealed} tabIndex={-1}>{last.title}</h3><span>{last.detail}</span></div></div>
            <div className="watch-reveal-actions">
              {last.remote ? <><a className="watch-primary" href={bangumiSubjectUrl(last.remote.id) ?? undefined} target="_blank" rel="noreferrer">查看 Bangumi 条目 <ArrowRight size={17} aria-hidden="true" /></a><button className="watch-secondary" type="button" onClick={() => openItem(last)}>加入想看</button></>
                : <><button type="button" className="watch-primary" onClick={() => openItem(last)}>就看这部 <ArrowRight size={17} aria-hidden="true" /></button><button type="button" className="watch-secondary" disabled={planDisabled || plans.has(last.key)} onClick={() => void updatePlan(last, true)}>{plans.has(last.key) ? '已加入本月' : '加入本月'}</button></>}
              {planError && <p role="alert">{planError}</p>}
              <button type="button" className="watch-secondary" onClick={() => { setResult(false); setShowPool(false) }}>编辑卡池</button>
              {remaining.length ? <button type="button" className="watch-secondary" onClick={() => draw()}>再抽一张 · 剩 {remaining.length}</button>
                : <button type="button" className="watch-secondary" onClick={() => { setPool({ ...pool, drawn: [], last: null }); setResult(false) }}>本轮已抽完 · 重新洗牌</button>}
            </div>
          </div>
        ) : <>
          <div className="watch-draw-grid">
            <section className="watch-picker" hidden={showPool} aria-label="挑选候选">
              <div className="watch-filters" role="group" aria-label="候选来源">{FILTERS.map((name) => <button type="button" key={name} aria-pressed={filter === name} onClick={() => { setFilter(name); setQuery('') }}>{name}</button>)}</div>
              <label className="watch-search"><Search size={17} aria-hidden="true" /><input aria-label="搜索抽卡候选" placeholder="搜索番名、别名或季度" value={query} onChange={(e) => { setQuery(e.target.value); if (filter !== '临时加入') setFilter('全库') }} /></label>
              <div className="watch-picker-count"><span>{viewRows.length} 个候选</span><button type="button" className="watch-link" onClick={addVisible} disabled={!viewRows.some((item) => !isBlocked(item) && !hasAny(pool.selected, item))}>选入当前列表</button></div>
              <ul className="watch-selection-list">{viewRows.map((item) => <li key={item.key}><label>
                {cover(item)}<span><b>{item.title}</b><small>{item.detail}{isBlocked(item) ? ' · 已屏蔽推荐，可手动选入' : ''}</small></span>
                <input type="checkbox" checked={hasAny(pool.selected, item)} onChange={() => toggle(item)} aria-label={`选入 ${item.title} · ${item.detail}`} />
              </label></li>)}</ul>
              {!viewRows.length && <p className="watch-empty-note">这里还没有符合条件的作品，试试从全库搜索。</p>}
            </section>
            <aside className="watch-deck" aria-label="本次卡池">
              <div className="watch-deck-art" aria-hidden="true"><div /><div /><span><Sparkles size={27} /></span></div>
              <h3>本次卡池 <strong>{chosen.length}</strong></h3>
              <p>{chosen.length ? remaining.length ? `本轮还有 ${remaining.length} 张未翻开` : '本轮已抽完' : '勾选想看的作品后就能翻牌'}</p>
              <ul className="watch-deck-list">{chosen.map((item) => <li key={item.key}><span>{item.title}<small>{item.detail}{hasAny(pool.drawn, item) ? ' · 本轮已抽过' : ''}</small></span><button type="button" className="watch-icon" aria-label={`移除 ${item.title} · ${item.detail}`} onClick={() => toggle(item)}><X size={17} aria-hidden="true" /></button></li>)}</ul>
            </aside>
          </div>
          <footer className="watch-draw-footer">
            <button type="button" className="watch-secondary watch-mobile-deck" aria-pressed={showPool} onClick={() => setShowPool(!showPool)}>{showPool ? '继续选番' : `查看已选 ${chosen.length}`}</button>
            <span className="watch-footer-count">已选 {chosen.length} 季</span>
            {!chosen.length && !showPool && !query && filter !== '全库' && filter !== '临时加入' && nextDraw(quickPool, pool.drawn, 0) &&
              <button type="button" className="watch-secondary watch-quick" onClick={() => draw(quickPool, true)}>快速抽</button>}
            {chosen.length > 0 && !remaining.length ? <button type="button" className="watch-primary" onClick={() => setPool({ ...pool, drawn: [], last: null })}>开始下一轮</button>
              : <button type="button" className="watch-primary" disabled={!remaining.length} onClick={() => draw()}><Sparkles size={17} aria-hidden="true" />{chosen.length === 1 ? '就选这部' : '翻开一张'}</button>}
          </footer>
        </>}
      </dialog>

      <dialog className="watch-dialog watch-plan-dialog" aria-labelledby="plan-title" ref={planDialog}>
        <header className="watch-dialog-head"><span className="watch-dialog-icon"><ListPlus size={21} aria-hidden="true" /></span><div><h2 id="plan-title">{monthNumber}月补番计划</h2><AskAssistant modal scope={{kind:'native',label:`${monthNumber}月计划 · 北京时间`,ids:planned.flatMap(item => item.row?.season.id ?? [])}} /><p>已完成 {completed} / {planned.length} 季 · 计划保存在当前设备</p></div><button type="button" className="watch-icon" aria-label="关闭本月计划" onClick={() => planDialog.current?.close()}><X size={21} aria-hidden="true" /></button></header>
        <div className="watch-plan-content">
          {planError && <p role="alert">{planError} {!planReady && <button type="button" className="watch-link" onClick={() => void loadPlans()}>重试</button>}</p>}
          {!planReady && !planError && <p role="status">正在读取月计划…</p>}
          {planned.length > 0 && <progress aria-label="本月补番完成进度" max={planned.length} value={completed} />}
          <ul className="watch-deck-list">{planned.map((item) => <li key={item.key}><span>{item.title}<small>{item.detail}</small></span><button type="button" className="watch-icon" aria-label={`移出计划 ${item.title} · ${item.detail}`} disabled={planDisabled} onClick={() => void updatePlan(item, false)}><X size={18} aria-hidden="true" /></button></li>)}</ul>
          <button type="button" className="watch-secondary" aria-expanded={managePlan} onClick={() => setManagePlan(!managePlan)}><Plus size={16} aria-hidden="true" /> 从番库添加</button>
          {managePlan && <><label className="watch-search"><Search size={17} aria-hidden="true" /><input aria-label="搜索本月候选" placeholder="默认显示想看和在追" value={planQuery} onChange={(e) => setPlanQuery(e.target.value)} /></label>
            <ul className="watch-selection-list">{library.filter((item) => !plans.has(item.key) && ['wish', 'watching'].includes(item.row!.season.status) && matches(item, planQuery)).map((item) => <li key={item.key}>
              <button type="button" disabled={planDisabled} onClick={() => void updatePlan(item, true)}>{cover(item)}<span><b>{item.title}</b><small>{item.detail}</small></span><Plus size={18} aria-hidden="true" /></button></li>)}</ul></>}
        </div>
      </dialog>
    </section>
  )
}
