import { useDeferredValue, useMemo, useRef, type ReactNode, type Ref } from 'react'
import { ArrowLeft, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, ListFilter, RotateCcw, Search, Trash2 } from 'lucide-react'
import { mediaKinds } from '../../shared/media-discovery.mjs'
import { mediaLabels, type ShelfRecord } from '@/lib/mediaShelf'
import { defaultShelfView, filterShelf, orderedShelf, shelfPage, type ShelfView } from '@/lib/mediaShelfFilter'
import './mediaShelfTools.css'

type Props = {
  queryRef?: Ref<HTMLInputElement>
  records: ShelfRecord[]
  view: ShelfView
  onChange: (view: ShelfView) => void
  children: (row: ShelfRecord) => ReactNode
}

export default function MediaShelfTools({ queryRef, records, view, onChange, children }: Props) {
  const { trash, kind, status, sort } = view
  const deferredQuery = useDeferredValue(view.query)
  // 输入时让出渲染时间；清筛和切换已移除时立即丢弃旧关键词。
  const query = view.query ? deferredQuery : ''
  const ordered = useMemo(() => orderedShelf(records, trash, sort), [records, trash, sort])
  const matches = useMemo(() => filterShelf(ordered, query, kind, status), [ordered, query, kind, status])
  const { entries, page, pages } = shelfPage(matches, view.page)
  const library = useRef<HTMLElement>(null)
  const filtered = !!query.trim() || kind !== 'all' || status !== 'all'
  const changed = !!view.query || kind !== 'all' || status !== 'all' || sort !== defaultShelfView.sort
  const update = (patch: Partial<ShelfView>) => onChange({ ...view, ...patch, page: 1 })
  function clear() {
    onChange({ ...defaultShelfView, trash })
    // 清筛后按钮会卸载，键盘焦点留在收藏区，不唤起软键盘。
    library.current?.focus({ preventScroll: true })
  }
  function turn(next: number) {
    onChange({ ...view, page: next })
    library.current?.focus({ preventScroll: true })
    library.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }

  return <section className="ms-library" ref={library} tabIndex={-1} aria-label={trash ? '已移除' : '我的收藏'} aria-busy={view.query !== query}>
    <div className="ms-head">
      <h3>{trash ? '已移除' : '我的收藏'} <span role="status" aria-atomic="true">
        <span aria-hidden="true">· {matches.length}{filtered && ` / ${ordered.length}`}</span>
        <span className="ms-count-readable">{filtered ? `匹配 ${matches.length} 条，共 ${ordered.length} 条` : `共 ${matches.length} 条`}</span>
      </span></h3>
      {changed && <button type="button" className="ms-quiet ms-library-clear" onClick={clear}>
        <RotateCcw size={14} aria-hidden="true"/>清空筛选
      </button>}
      <button type="button" className="ms-quiet" onClick={() => onChange({ ...defaultShelfView, trash: !trash })}>
        {trash ? <ArrowLeft size={15}/> : <Trash2 size={15}/>}{trash ? '返回收藏' : '已移除'}
      </button>
    </div>
    <div className="ms-library-tools" role="group" aria-label="本机收藏筛选">
      <label className="ms-library-search">
        <span aria-hidden="true"><Search size={15}/>本机</span>
        <input ref={queryRef} type="search" enterKeyHint="done" aria-label="搜索本机收藏" autoComplete="off" spellCheck={false} maxLength={180}
          placeholder="标题、作者、版次、年份" value={view.query} onChange={e => update({ query: e.target.value })}/>
      </label>
      <div className="ms-filter">
        <ListFilter size={15} aria-hidden="true"/>
        <select aria-label="筛选收藏分类" value={kind} data-active={kind !== 'all'} onChange={e => update({ kind: e.target.value as ShelfView['kind'] })}>
          <option value="all">全部分类</option>
          {mediaKinds.map(k => <option key={k} value={k}>{mediaLabels[k]}</option>)}
        </select>
        <ChevronDown size={13} aria-hidden="true"/>
      </div>
      <div className="ms-library-status">
        <select aria-label="筛选收藏状态" value={status} data-active={status !== 'all'} onChange={e => update({ status: e.target.value as ShelfView['status'] })}>
          <option value="all">全部状态</option>
          <option value="inProgress">进行中</option>
          <option value="unstarted">未开始</option>
          <option value="completed">已完成</option>
        </select>
        <ChevronDown size={13} aria-hidden="true"/>
      </div>
      <div className="ms-library-sort">
        <ArrowUpDown size={14} aria-hidden="true"/>
        <select aria-label="收藏排序" value={sort} data-active={sort !== defaultShelfView.sort} onChange={e => update({ sort: e.target.value as ShelfView['sort'] })}>
          <option value="recent">最近更新</option>
          <option value="progress">最近进度</option>
          <option value="title">标题顺序</option>
          <option value="year">年份降序</option>
        </select>
        <ChevronDown size={13} aria-hidden="true"/>
      </div>
    </div>
    {!matches.length && <div className="ms-empty">
      <div className="ms-books" aria-hidden="true"><i/><i/><i/><i/></div>
      {!ordered.length ? trash ? <p>没有移除的作品。</p> : <div><strong>书架还是空的</strong><p>可以直接查找，也可以手动记一部作品。所有分类的收藏都会显示在这里。</p></div>
        : !query.trim() && status === 'all' ? <div>此分类下暂无作品。<button type="button" className="ms-quiet" onClick={() => update({ kind: 'all' })}>查看全部分类</button></div>
        : <div><strong>{trash ? '没有符合条件的已移除作品' : '没有符合条件的收藏'}</strong><p>{query.trim() ? '可用空格组合标题、作者、版次和年份，或清空筛选。' : '试试其他状态，或清空筛选。'}</p></div>}
    </div>}
    {entries.map(({ row }) => children(row))}
    {pages > 1 && <nav className="ms-library-pages" aria-label="收藏分页">
      <button type="button" disabled={page === 1} onClick={() => turn(page - 1)}><ChevronLeft size={15}/>上一页</button>
      <span aria-live="polite">{page} / {pages}</span>
      <button type="button" disabled={page === pages} onClick={() => turn(page + 1)}>下一页<ChevronRight size={15}/></button>
    </nav>}
  </section>
}
