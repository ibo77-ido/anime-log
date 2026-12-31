import { memo, useCallback, useLayoutEffect, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { liveQuery } from 'dexie'
import {
  ArrowLeft, BookOpen, Bookmark, BookmarkCheck, BookmarkPlus, Check, ChevronDown, Clapperboard,
  Earth, LibraryBig, Link2, LockKeyhole, MicVocal, Minus, PanelsTopLeft, PencilLine,
  Plus, RotateCcw, Search, Trash2, Tv, Undo2, X,
} from 'lucide-react'
import { userWorkLink, workSites } from '../../shared/media-shelf.mjs'
import { jinjiangBook } from '@/lib/jinjiang'
import { db } from '@/db'
import { verifyCatalogSelection } from '@/lib/mediaIdentity'
import { mediaKinds, mediaRef, type MediaKind, type MediaHit, type MediaSource } from '../../shared/media-discovery.mjs'
import { mediaLabels, hitLinks, positionLabel, removed, type ShelfRecord, type Position } from '@/lib/mediaShelf'
import { defaultShelfView } from '@/lib/mediaShelfFilter'
import { hasProgress } from '@/lib/mediaResume'
import { formatResumeTime } from '@/lib/resume'
import { changeRecord, draftRecord, saveRecord, type Change } from '@/lib/mediaStore'
import { biliSelected, setBiliCheck, availableSources, availableBookBase, searchBookBase, canRetrySource, combinedResults, mirrorSelected, setMirror, retryMediaSource, searchMedia, selectedSources, saveSources, staticMedia, type SourceUpdate } from '@/lib/mediaSearch'
import { previouslyReviewed } from '@/lib/mediaOpenLibrary'
import { useSearchComposition } from '@/lib/useSearchComposition'
import { matchesLocalShelf, mediaQuery, publicQueryIssue, queryIssue } from '@/lib/mediaQuery'
import CandidateExclusions from './CandidateExclusions'
import { useCatalogSearch } from '@/lib/useCatalogSearch'
import { withCatalogLock } from '@/lib/mediaCatalog'
import { matchesShelfDraft } from '@/lib/shelfDraft'
import MediaLaunch from './MediaLaunch'
import './mediaShelf.css'
import MediaShelfTools from './MediaShelfTools'

const sourceLabels = { tvmaze:'TVmaze', openlibrary: 'Open Library', bgm: 'Bangumi', iqiyi: '爱奇艺聚合', wikidata: '维基数据', wikipedia: '中文维基百科', weread: '微信读书·书目', wereadNovel: '微信读书·网文' }
const stateLabels = { ok: '已返回', empty: '无匹配', network: '网络不可用', timeout: '超时', blocked: '限流或访问受限', http: '服务异常', invalid: '响应异常', unconfigured: '未配置本机授权' }
const describe = (h: MediaHit | ShelfRecord) => [mediaLabels[h.kind], h.year, h.author, h.region, h.edition].filter(Boolean).join(' · ')
const message = (e: unknown) => e instanceof Error ? e.message : '操作失败，请重试'
const kindIcons = { movie: Clapperboard, series: Tv, documentary: Earth, variety: MicVocal, novel: BookOpen, manga: PanelsTopLeft }

function Spine({ kind, title }: { kind: MediaKind; title: string }) {
  const Icon = kindIcons[kind]
  const initial = Array.from(title.replace(/^[\s《「『【]+/, ''))[0] || mediaLabels[kind][0]
  return <span aria-hidden="true" className="ms-spine" data-kind={kind} data-initial={initial}>
    <Icon size={13} />
  </span>
}

const ShelfCard = memo(function ShelfCard({ row, trash, select }: { row: ShelfRecord; trash: boolean; select: (row: ShelfRecord) => void }) {
  const edition = describe(row)
  const status = row.position.done ? 'completed' : hasProgress(row.position) ? 'inProgress' : 'unstarted'
  return <div className="ms-card">
    <button className="ms-summary" onClick={() => select(row)}>
      <Spine kind={row.kind} title={row.title}/>
      <span className="ms-copy">
        <strong>{row.title}</strong><small>{edition}</small>
        <span className="ms-position" data-status={status}>
          {row.position.done ? <BookmarkCheck size={14} aria-hidden="true"/> : <Bookmark size={14} aria-hidden="true"/>}
          {trash && '移除前 · '}{positionLabel(row.position)}
        </span>
      </span>
    </button>
    {!trash && <MediaLaunch kind={row.kind} title={row.title} edition={edition} workKey={row.id} links={row.links} />}
  </div>
})

function manualDraft(kind: MediaKind, { title, year, author }: ReturnType<typeof mediaQuery>): ShelfRecord {
  return { ...draftRecord(kind, title), year, author }
}

// 在同一写事务内查重、新建。带初始进度时 saveRecord 还要写入首条足迹。
export function saveShelfDraft(draft: ShelfRecord): Promise<{ saved: ShelfRecord } | { duplicates: ShelfRecord[] }> {
  return db.transaction('rw', db.mediaShelf, db.recordEvents, async () => {
    const duplicates = await db.mediaShelf.where('kind').equals(draft.kind)
      .filter(existing => matchesShelfDraft(draft, existing)).toArray()
    if (duplicates.length) return { duplicates }
    return { saved: await saveRecord(draft) }
  })
}

type Leave = 'exit' | 'back' | ShelfRecord
type Tools = (row: ShelfRecord) => import('react').ReactNode
export default function MediaShelfPanel({ close, initial = null, initialKind, initialQuery = '', manual = false, tools }: {
  initialQuery?: string; manual?: boolean; tools?: Tools
  close: () => void; initial?: ShelfRecord | null; initialKind?: MediaKind
}) {
  const [kind, setKind] = useState<MediaKind>(initial?.kind ?? initialKind ?? 'movie')
  const [records, setRecords] = useState<ShelfRecord[]>([])
  const [library, setLibrary] = useState(defaultShelfView)
  const libraryQuery = useRef<HTMLInputElement>(null)
  function findInShelf() {
    libraryQuery.current?.focus({ preventScroll: true })
    libraryQuery.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
  const [current, setCurrent] = useState<ShelfRecord | null>(() => initial ??
    (manual && initialKind ? manualDraft(initialKind, mediaQuery(initialKind, initialQuery)) : null))
  // 直达时不挂载搜索页；第一次返回后保留搜索条件、结果和滚动位置。
  const [finderMounted, setFinderMounted] = useState(!current)
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    const opener = document.activeElement
    node.showModal()
    return () => {
      node.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  const body = useRef<HTMLDivElement>(null)
  const restore = useRef<{ top: number; focus: HTMLElement | null }>(null)
  const [candidate, setCandidate] = useState<MediaHit>()
  const select = useCallback((row: ShelfRecord, hit?: MediaHit) => {
    setCandidate(hit)
    restore.current = { top: body.current?.scrollTop ?? 0, focus: document.activeElement as HTMLElement | null }
    setCurrent(row)
  }, [])
  useLayoutEffect(() => {
    const node = body.current
    if (!node) return
    if (current) {
      node.scrollTop = 0
      const target = current.updatedAt ? node.querySelector('button') : node.querySelector<HTMLInputElement>('.ms-meta input')
      target?.focus({ preventScroll: true })
    } else if (restore.current) {
      node.scrollTop = restore.current.top
      const saved = restore.current.focus
      if (saved?.isConnected) saved.focus({ preventScroll: true })
      else node.querySelector<HTMLInputElement>('.ms-find form input')?.focus({ preventScroll: true })
      restore.current = null
    }
  }, [current])
  const editor = useRef({ dirty: false, busy: false })
  const [discard, confirmDiscard] = useState<Leave>()
  function leave(how: Leave, force = false) {
    if (!force && current) {
      if (editor.current.busy) return
      if (editor.current.dirty) { confirmDiscard(how); return }
    }
    confirmDiscard(undefined)
    if (typeof how === 'object') setCurrent(how)
    else if (how === 'back' && current && !initial) {
      restore.current ??= { top: 0, focus: null }
      setFinderMounted(true)
      setCurrent(null)
    } else close()
  }
  const back = () => leave('back')
  const [error, setError] = useState('')
  useEffect(() => {
    const subscription = liveQuery(() => db.mediaShelf.toArray()).subscribe({ next: setRecords, error: e => setError(message(e)) })
    return () => subscription.unsubscribe()
  }, [])
  // 本机筛选时保留查找区，不随每次输入重新匹配来源结果和本机候选。
  const finder = useMemo(() => <Finder key={kind} kind={kind} records={records} select={select} initialQuery={initialKind === kind ? initialQuery : ''}/>, [kind, records, initialKind, initialQuery, select])
  return createPortal(<dialog className="ms-dialog" aria-label="影视书架" ref={dialog}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); discard ? confirmDiscard(undefined) : back() }} onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) leave('exit') }}>
    <div className="ms-shell">
      <header className="ms-head ms-mast">
        <LibraryBig aria-hidden="true" size={25}/>
        <h2>{current ? mediaLabels[current.kind] : '作品书架'}</h2><small>番账　/　{current ? '作品库' : '分类查找'}</small>
        {!current && <button type="button" className="ms-jump" onClick={findInShelf}>
          <Search size={15} aria-hidden="true" />{library.trash ? '搜已移除' : '搜收藏'}
        </button>}
        <button className="ms-quiet" type="button" aria-label="关闭影视书架" onClick={() => leave('exit')}><X size={19}/></button>
      </header>
      <div className="ms-body" ref={body}>
        {error && <p role="alert">{error}</p>}
        {discard && <div role="alert" className="ms-discard">
          <strong>{typeof discard === 'object' ? '放弃草稿并打开已有记录？草稿进度不会写入。' : '有未保存的更改，确定放弃吗？'}</strong>
          <button type="button" autoFocus onClick={() => confirmDiscard(undefined)}>继续编辑</button>
          <button type="button" className="ms-remove" onClick={() => leave(discard, true)}>放弃更改</button>
        </div>}
        {current && <div inert={!!discard}><Editor key={current.id} initial={current} candidate={candidate} back={back} tools={tools} direct={!!initial}
          editor={editor} openExisting={leave} afterRemove={() => leave('back', true)} /></div>}
        {finderMounted && <div hidden={!!current}>
          <section className="ms-find">
            <h3>查找作品</h3>
            <div className="ms-tabs choice-track" role="group" aria-label="查找分类"
              style={{ '--slots': mediaKinds.length, '--slot': mediaKinds.indexOf(kind) } as CSSProperties}>
              {mediaKinds.map(k => {
                const Icon = kindIcons[k]
                return <button key={k} aria-pressed={kind === k} onClick={() => { setKind(k); if (library.trash) setLibrary(defaultShelfView) }}>
                  <Icon size={17} aria-hidden="true"/>{mediaLabels[k]}
                </button>
              })}
            </div>
            {finder}
          </section>
          <MediaShelfTools queryRef={libraryQuery} records={records} view={library} onChange={setLibrary}>
            {row => <ShelfCard key={row.id} row={row} trash={library.trash} select={select}/>}
          </MediaShelfTools>
        </div>}
      </div>
    </div>
  </dialog>, document.body)
}

function Finder({ kind, records, select, initialQuery }: { initialQuery: string; kind: MediaKind; records: ShelfRecord[]; select: (row: ShelfRecord, hit?: MediaHit) => void }) {
  const ime = useSearchComposition()
  const [q, setQ] = useState(initialQuery), [submitted, setSubmitted] = useState('')
  const [bili, setBili] = useState(() => biliSelected(kind))
  const [mirror, setMirrorChoice] = useState(() => mirrorSelected(kind))
  const [active, setActive] = useState<MediaSource[]>(() => selectedSources(kind))
  const [extra, setExtra] = useState<MediaSource[]>([])
  const queried = [...active, ...extra]
  const [updates, setUpdates] = useState<SourceUpdate[]>([])
  const [retrying, setRetrying] = useState<MediaSource | null>(null)
  const [error, setError] = useState('')
  const kinds = useMemo(() => [kind], [kind])
  const { catalog } = useCatalogSearch(kinds, q.trim())
  const offline = catalog?.items ?? []
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  function stopRequest() {
    request.current?.abort()
    request.current = null
    setRetrying(null)
  }
  function clear() { stopRequest(); setExtra([]); setUpdates([]); setSubmitted(''); setError('') }
  function toggleSource(source: MediaSource) {
    clear()
    const next = active.includes(source) ? active.filter(x => x !== source) : [...active, source]
    setActive(next)
    if (!saveSources(kind, next)) setError('本次选择有效，但无法保存到本机。')
  }
  function run(once?: MediaSource, byBook = false) {
    const query = q.trim()
    const warning = publicQueryIssue(kind, query)
    if (warning) { setError(warning); return }
    const previous = updates.find(u => u.source === once)
    if (once) {
      if (!finished || request.current || submitted !== query) return
      if (previous) {
        if (byBook ? !availableBookBase(kind, query, previous) : !canRetrySource(previous)) return
        setRetrying(once)
      } else {
        if (!alternatives.includes(once)) return
        setExtra(old => [...old, once])
      }
    } else clear()
    if (!active.length) { setError('请选择来源。'); return }
    setSubmitted(query)
    const ctrl = new AbortController()
    request.current = ctrl
    const publish = (update: SourceUpdate) => {
      if (request.current !== ctrl || ctrl.signal.aborted) return
      setUpdates(old => previous ? old.map(u => u.source === update.source ? update : u) : [...old, update])
    }
    const task = previous
      ? (byBook ? searchBookBase : retryMediaSource)(kind, query, previous, ctrl.signal, publish, mirror)
      : searchMedia(kind, query, once ? [once] : active, ctrl.signal, publish, undefined, mirror, !once && bili)
    void task.catch(e => { if (!ctrl.signal.aborted) setError(message(e)) }).finally(() => {
      if (request.current === ctrl && !ctrl.signal.aborted) {
        request.current = null
        setRetrying(null)
      }
    })
  }
  const criteria = mediaQuery(kind, q)
  const results = combinedResults(kind, submitted || q.trim(), updates, offline)
  const base = availableBookBase(kind, submitted, updates.find(u => u.source === 'bgm'))
  const supplement = !!base && retrying === 'bgm'
  const matches = results.filter(h => !h.reviewKind)
  const untyped = results.filter(h => h.reviewKind)
  const finished = submitted && !retrying && updates.length === queried.length
  const resultHeading = useRef<HTMLHeadingElement>(null)
  const sourceStates = useRef<HTMLDivElement>(null)
  function jumpToResults() {
    const target = resultHeading.current ?? sourceStates.current
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
  const alternatives = availableSources(kind).filter(s => !queried.includes(s) &&
    ['wikidata','wikipedia','tvmaze','openlibrary'].includes(s))
  function draft(h?: MediaHit) {
    if (!h) return select(manualDraft(kind, queryIssue(q) ? mediaQuery(kind, '') : criteria))
    select({ ...draftRecord(kind, h.title || criteria.title), sourceRef: mediaRef(h), links: hitLinks(h),
      year: h.year || '', author: h.author || '', region: h.region || '', edition: h.edition || '' }, h)
  }
  return <>
    <button className="ms-quiet ms-manual" onClick={() => draft()}><BookmarkPlus size={16}/>手动添加</button>
    <form onSubmit={e => { e.preventDefault(); if (!ime.active()) run() }}>
      <input aria-label="作品标题" {...ime.events} onKeyDown={ime.guard} enterKeyHint="search" autoComplete="off" maxLength={100} placeholder={`搜索${mediaLabels[kind]}标题`} value={q} onChange={e => { clear(); setQ(e.target.value) }}/>
      <button className="ms-primary" disabled={!active.length || !!retrying} type="submit"><Search size={16}/>搜索</button>
    </form>
    {(submitted || results.length > 0) && <div className="ms-feedback">
      <small role="status">{!submitted ? '本机离线目录' : supplement ? '正在按主书名补查…' : retrying ? '正在重试…'
        : !finished ? `检索中 · ${updates.length} / ${queried.length} 个来源`
        : updates.some(u => u.partial) ? '部分来源异常' : results.length ? '检索完成' : '所选来源无匹配'}</small>
      <button type="button" className="ms-quiet" onClick={jumpToResults}>
        {matches.length ? `查看 ${matches.length} 条结果` : untyped.length ? `待核对 ${untyped.length} 条` : '查看来源状态'}<ChevronDown size={15} aria-hidden="true"/>
      </button>
    </div>}
    <div className="ms-sources">
      <div className="ms-line" role="group" aria-label="搜索来源">
        {availableSources(kind).map(source => <label key={source}>
          <input type="checkbox" checked={active.includes(source)} onChange={() => toggleSource(source)}/>{sourceLabels[source]}
        </label>)}
      </div>
      {!active.length && <small role="status">请至少选择一个搜索来源，或手动添加作品。</small>}
      {active.includes('bgm') && <div className="ms-route">
        <label><input type="checkbox" checked={mirror} onChange={e => {
          clear()
          const value = e.target.checked
          setMirrorChoice(value)
          if (!setMirror(kind, value)) setError('仅本次切换成功，未能保存本机线路偏好。')
        }}/>改用 Bangumi 镜像</label>
        <small>{mirror ? 'Bangumi 查询改发第三方 bgmapi.anibt.net，不同时查询官方。' : '官方线路，超时可切换。'}</small>
      </div>}
      {active.includes('wikidata') && kind !== 'novel' && kind !== 'manga' && !staticMedia && <div className="ms-route">
        <label><input type="checkbox" checked={bili} onChange={e => {
          clear(); setBili(e.target.checked)
          if (!setBiliCheck(kind, e.target.checked)) setError('仅本次设置成功，未能保存本机偏好。')
        }}/>同时核对哔哩哔哩作品页</label>
        <small>仅向 B 站发送公开作品编号和季度编号，不使用登录信息。会员与地区限制以平台为准。</small>
      </div>}
    </div>
    <div className="ms-notes">
      <small>标题可加年份，如「片名 2023」。{(kind === 'novel' || kind === 'manga') && '也可用「书名 作者：笔名」。'}年份是标题的一部分时，用《》括住全名。</small>
      <small><LockKeyhole size={12} aria-hidden="true"/>仅在搜索时向所选来源发送标题和公开别名。{staticMedia ? '独立网页直连所选资料源，可能受跨域限制。' : '来源覆盖仍在验证，结果需核对版本。'}</small>
      {(active.includes('weread') || active.includes('wereadNovel')) && <small>微信读书需本机个人授权，每项单独查询。未授权可点「去哪读」在站内搜索。书目不等于已确认的{mediaLabels[kind]}。</small>}
      {queried.includes('tvmaze') && <small>节目资料来自 <a href="https://www.tvmaze.com/" target="_blank" rel="noopener noreferrer">TVmaze</a>（CC BY-SA）。仅显示匹配的节目名和别名，节目资料不代表某一季。</small>}
      {queried.includes('openlibrary') && <small>Open Library：浏览器按书名直查，每秒最多一次。出版书目并不证明是小说或漫画，待核对项不算命中。</small>}
      {queried.includes('wikipedia') && <small>中文维基百科按标题与分类消歧页查导语，仅返回资料，不代表平台上架。</small>}
      {queried.includes('wikidata') && <small>维基数据按简介识别分类，阅读和限定年份的作品另核条目。{criteria.author ? '另按公开编号核对署名，不发送填写的作者名。' : '请确认作者和版本。'}</small>}
    </div>
    {q.trim() && records.filter(r => !removed(r) && r.kind === kind && matchesLocalShelf(criteria, r)).map(r => <button className="ms-local" key={r.id} onClick={() => select(r)}><BookmarkCheck size={15}/>本机 · {r.title}　{describe(r)}</button>)}
    {error && <p role="alert">{error}</p>}
    {submitted && <div className="ms-states" ref={sourceStates} tabIndex={-1} role="status">{queried.map(s => {
      const u = updates.find(r => r.source === s)
      const label = sourceLabels[s] + (s === 'bgm' && mirror ? '（镜像）' : '')
      const pending = retrying === s
      const pendingAuthor = criteria.author && u?.supplementFailed
      const status = !u ? '正在检索…' : pendingAuthor && !u.items.length ? '暂无法核对作者' : stateLabels[u.state]
      return <small key={s} data-source={s} data-state={pending ? 'pending' : u?.state || 'pending'}>
        <span>{extra.includes(s) && '补查 · '}{label} · {pending ? `正在${supplement ? '补查' : '重试'}…（上次：${status}）` : status}
          {!pending && u?.firstState && `（首次：${stateLabels[u.firstState]}）`}
          {u?.state === 'empty' && !!u.items.length && '，保留上次候选'}
          {u?.supplementFailed && (pendingAuthor ? (u.items.length ? '（部分署名未核对）' : '') : '（平台补查未完成）')}
          {u?.bookBase && `（已按主书名补查：${u.bookBase}）`}
          {u?.aliases.length ? `（另查：${u.aliases.join('、')}）` : ''}
        </span>
        {pending ? <button type="button" aria-label={(supplement ? '取消补查 · ' : '取消重试 · ') + label} onClick={stopRequest}><X size={14}/>{supplement ? '取消补查' : '取消重试'}</button>
          : finished && u && canRetrySource(u) && <button type="button" data-retry-source={s} aria-label={'重试 · ' + label} onClick={() => run(s)}><RotateCcw size={14}/>重试</button>}
      </small>
    })}{updates.some(u => u.partial) && <p>部分来源暂不可用，无法判定是否收录。{updates.some(canRetrySource) && '重试只查点选的来源，保留已有结果。'}</p>}
    {finished && !results.length && !offline.length && !updates.some(u => u.partial) && <p>所选来源没有匹配的{mediaLabels[kind]}。{criteria.year || criteria.author ? '缺少指定年份或作者的版本也已过滤，可去掉限定词再核对。' : '试试其他译名，或在平台内搜索。'}</p>}</div>}
    {finished && base && <div className="ms-recovery">
      <strong>没找到这个版本？</strong>
      <small>只向 Bangumi{mirror ? ' 镜像' : ' 官方线路'}发送「{base}」，仍按原题名和编号核对。</small>
      <div className="ms-line"><button type="button" onClick={() => run('bgm', true)}>按主书名补查</button></div>
    </div>}
    {finished && (!matches.length || updates.some(u => u.partial)) && alternatives.length > 0 && <div className="ms-recovery">
      <strong>{matches.length ? '还想找别的版本？' : '换个来源试试'}</strong>
      <small>只向点选的来源发送本次标题和公开别名，保留已有结果，不更改默认来源。</small>
      <div className="ms-line">{alternatives.map(s => <button type="button" key={s} onClick={() => run(s)}>补查 · {sourceLabels[s]}</button>)}</div>
    </div>}
    {!publicQueryIssue(kind, q) && <div className="ms-query">
      <small>仅按标题在平台内查找</small>
      <MediaLaunch kind={kind} workKey={`query:${criteria.title}`} title={criteria.title} edition="仅按标题查找，不绑定到收藏" />
    </div>}
    {catalog?.failed && <p role="alert">本机离线目录暂不可用。</p>}
    <CandidateExclusions key={q.trim()} local={catalog?.rejected} updates={updates}/>
    {!!matches.length && <h4 ref={resultHeading} tabIndex={-1}>查找结果 <span>· {matches.length}</span></h4>}
    {matches.map(h => {
      const saved = records.filter(r => r.kind === kind && r.sourceRef === mediaRef(h) && !removed(r))
      const links = hitLinks(h)
      const sites = links.filter(l => l.level === 'work').map(l => l.label.split(' · ')[0])
      return <div key={mediaRef(h)} className="ms-card" data-media-ref={mediaRef(h)} data-media-source={h.source} data-offline={offline.includes(h)}>
        <div className="ms-summary">
          <Spine kind={h.kind} title={h.title}/>
          <div className="ms-copy">
            <strong>{h.title}</strong><small>{describe(h)}</small>
            {h.summary && <small>{h.summary}</small>}
            <small className="ms-origin">{offline.includes(h) && '离线目录 · '}{sourceLabels[h.source]} · {h.platform} · {h.sourceId}</small>
            {!!sites.length && <small className="ms-works">作品页 · {sites.join(' / ')}</small>}
          </div>
        </div>
        <div className="ms-line">
          {saved.map(r => <button key={r.id} onClick={() => select(r)}>查看记录 · {r.edition || '默认版'} · {positionLabel(r.position)}</button>)}
          <MediaLaunch kind={kind} workKey={mediaRef(h)} title={h.title} links={links} edition={describe(h)} />
          <button className="ms-add" onClick={() => draft(h)}><BookmarkPlus size={15}/>{saved.length ? '另存版本' : '核对收藏'}</button>
        </div>
      </div>
    })}
    {!!untyped.length && <div className="ms-untyped">
      <h4 ref={matches.length ? undefined : resultHeading} tabIndex={-1}>待核对书目 · 未确认分类</h4>
      <p>以下可能是同名书或其他改编。请核对作者、版本和媒介，再选择是否收为{mediaLabels[kind]}。</p>
      {untyped.map(h => <div className="ms-card" key={mediaRef(h)} data-review-ref={mediaRef(h)}>
        <div className="ms-summary"><div className="ms-copy">
          <strong>{h.title}</strong><small>{[h.author,h.source === 'openlibrary' && h.year ? `书目年份 ${h.year}` : h.year,h.edition,h.platform,h.summary].filter(Boolean).join(' · ')}</small>
          {h.missingForm && <small>书目未标明体裁，出版年份不一定是原作首发年。</small>}
        </div></div>
        <div className="ms-line">
          {previouslyReviewed(h,records).map(r => <button key={r.id} onClick={() => select(r)}>已核对收藏 · {positionLabel(r.position)}</button>)}
          <MediaLaunch kind={kind} workKey={mediaRef(h)} title={h.title} links={hitLinks(h)} edition="书目 · 媒介待核对" />
          <button className="ms-add" onClick={() => draft(h)}>核对为{mediaLabels[kind]}</button>
        </div>
      </div>)}
    </div>}
  </>
}

function PositionStep({ label, unit, value, onChange, hint }: {
  hint?: string
  label: string; unit: string; value: number; onChange: (next: number) => void
}) {
  const id = useId()
  const step = unit === '分钟' ? 60 : 1
  const max = 9999999
  return <div className="ms-step">
    <div className="ms-head">
      <label htmlFor={id}>{label}</label>
      {hint && <small>{hint}</small>}
      {step === 60 && Number.isSafeInteger(value) && value >= 0 && value <= max && <small>{formatResumeTime(value)}</small>}
    </div>
    <div>
      <button type="button" aria-label={`减少1${unit}`} disabled={value <= 0} onClick={() => onChange(Math.max(0, value - step))}>
        <Minus size={15}/>{step === 60 && '1分'}
      </button>
      <input id={id} type="number" inputMode="numeric" min={0} max={max} placeholder="0" value={value || ''} onChange={e => onChange(Number(e.target.value))}/>
      <button type="button" aria-label={`增加1${unit}`} disabled={value > max - step} onClick={() => onChange(value + step)}>
        <Plus size={15}/>{step === 60 && '1分'}
      </button>
    </div>
  </div>
}

function WorkTitle({ title }: { title: string }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const node = heading.current
    if (!node || expanded) return
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [title, expanded])
  return <>
    <h3 ref={heading} id={id} className={expanded ? undefined : 'ms-short-title'}>{title}</h3>
    {clipped && <button type="button" className="ms-quiet ms-expand" aria-controls={id} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起标题' : '展开完整标题'}<ChevronDown size={14}/></button>}
  </>
}

function Editor({ initial, candidate, back, tools, direct, editor, openExisting, afterRemove }: {
  candidate?: MediaHit
  openExisting: (record: ShelfRecord) => void
  tools?: Tools; direct: boolean; initial: ShelfRecord; back: () => void; afterRemove: () => void
  editor: { current: { dirty: boolean; busy: boolean } }
}) {
  const [row, setRow] = useState(initial), [position, setPosition] = useState(initial.position)
  const [info, setInfo] = useState(initial), [undo, setUndo] = useState<Position | null>(null)
  const [busy, setBusy] = useState(false)
  type Action = Change['action'] | 'create'
  const [notice, notify] = useState<{ action: Action; text: string; error?: boolean }>()
  const [duplicates, setDuplicates] = useState<ShelfRecord[]>([])
  const conflict = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (!duplicates.length) return
    conflict.current?.focus({ preventScroll: true })
    conflict.current?.scrollIntoView({ block: 'start' })
  }, [duplicates])
  const titleInput = useRef<HTMLInputElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const noticeRef = useRef<HTMLParagraphElement>(null)
  const noticeId = useId()
  const missingTitle = notice?.error && (notice.action === 'create' || notice.action === 'metadata') && !info.title.trim()
  const feedback = (...actions: Action[]) => notice && actions.includes(notice.action) &&
    <p ref={noticeRef} id={noticeId} className="ms-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</p>
  useLayoutEffect(() => {
    if (notice?.error && notice.action !== 'create') noticeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [notice])
  const [pageInput, setPageInput] = useState('')
  const page = userWorkLink(row.kind, pageInput)
  const [bookInput, setBookInput] = useState('')
  const fresh = !row.updatedAt
  const manualNovel = fresh && row.kind === 'novel' && !info.sourceRef
  const progressChanged = JSON.stringify(row.position) !== JSON.stringify(position)
  const dirty = (initial.sourceRef !== info.sourceRef && fresh) || !!pageInput.trim() || (manualNovel && !!bookInput.trim()) || progressChanged ||
    (['title', 'year', 'author', 'edition', 'region'] as const).some(k => row[k] !== info[k])
  useLayoutEffect(() => { editor.current = { dirty, busy } }, [editor, dirty, busy])
  const book = manualNovel && bookInput.trim() ? jinjiangBook(bookInput) : null
  useLayoutEffect(() => {
    if (initial.updatedAt || fresh) return
    // 新增后切换为详情，不能沿用表单末尾的滚动位置。
    backButton.current?.focus({ preventScroll: true })
    backButton.current?.closest('.ms-body')?.scrollTo(0, 0)
  }, [fresh, initial.updatedAt])
  const field = (key: 'title'|'year'|'author'|'edition'|'region', label: string) => <label>{label}
    <input ref={key === 'title' ? titleInput : undefined} required={key === 'title'} maxLength={key === 'year' ? 12 : 180}
      aria-invalid={key === 'title' && missingTitle || undefined} aria-describedby={key === 'title' && missingTitle ? noticeId : undefined}
      placeholder={key === 'title' ? '请输入作品名' : undefined} value={info[key]}
      onChange={e => { notify(undefined); setDuplicates([]); setInfo({ ...info, [key]: e.target.value }) }} />
  </label>
  async function apply(change?: Change, isUndo = false) {
    if (busy || editor.current.busy) return
    const action = change?.action ?? 'create'
    if ((action === 'create' || action === 'metadata') && !info.title.trim()) {
      titleInput.current?.focus()
      return notify({ action, text: '请填写作品名', error: true })
    }
    if (action === 'remove' && dirty) return notify({ action, text: '请先保存或放弃更改，再移除收藏。', error: true })
    editor.current.busy = true
    setBusy(true); notify(undefined)
    try {
      if (manualNovel && bookInput.trim() && !book) throw new Error('请填写晋江数字书号或不含章节、跟踪参数的作品页。')
      const save = () => saveShelfDraft({ ...info, ...book, position })
      const result = change ? { saved: await changeRecord(row, change) } : candidate?.catalogRevision && info.sourceRef
        ? await withCatalogLock('shared', async () => { await verifyCatalogSelection(candidate); return save() })
        : await save()
      if ('duplicates' in result) return setDuplicates(result.duplicates)
      const next = result.saved
      if (!change || change.action === 'progress') {
        setUndo(!change || isUndo ? null : next.progressAt !== row.progressAt ? row.position : undo)
        setPosition(next.position)
      }
      if (change?.action === 'link') setPageInput('')
      if (!change || change.action === 'metadata') setInfo(next)
      setRow(next)
      notify({ action, text: isUndo ? '已撤销上次记录' : !change ? '已收藏到本机' : '已保存到本机' })
      if (change?.action === 'remove' || change?.action === 'restore') afterRemove()
    } catch (e) { notify({ action, text: message(e), error: true }) } finally { editor.current.busy = false; setBusy(false) }
  }
  function editPosition(next: Position) {
    notify(undefined)
    setPosition(next)
  }
  const primaryPosition = position.unit !== '部' && <PositionStep label={`当前${position.unit}数`} unit={position.unit}
    hint={fresh ? '选填 · 填写后记入足迹' : undefined} value={position.number} onChange={number => editPosition({ ...position, number })}/>
  const meta = <div className="ms-grid ms-meta">
    {field('title', '作品名')}
    {fresh && primaryPosition}
    {field('year', '年份')}
    {field('edition', '版本 / 季度')}{field('region', '地区')}
    {'volume' in position && field('author', '作者 / 笔名')}
  </div>
  const save = <div className="ms-line ms-save">
    <label><input type="checkbox" checked={position.done} onChange={e => editPosition({ ...position, done: e.target.checked })}/>已完成这部作品</label>
    <button className="ms-primary" disabled={busy} aria-keyshortcuts={fresh ? 'Control+Enter Meta+Enter' : undefined}
      onClick={() => void apply(fresh ? undefined : { action: 'progress', position })}>
      <Check size={16}/>{fresh ? '确认收藏' : '保存进度'}
    </button>
    {undo && <button disabled={busy || progressChanged} onClick={() => void apply({ action: 'progress', position: undo, undo: true }, true)}><Undo2 size={15}/>撤销上次进度</button>}
    {fresh && feedback('create')}
    {fresh && notice?.error && candidate?.catalogRevision && info.sourceRef && <button type="button" disabled={busy} onClick={() => {
      setInfo({ ...info, sourceRef: '', links: [] })
      notify({ action: 'create', text: '已保留草稿并解除目录关联。核对后可手动收藏。' })
    }}>保留草稿改手录</button>}
  </div>
  return <section className="ms-editor" data-fresh={fresh} inert={fresh && busy} onKeyDown={e => {
    if (fresh && e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && !e.repeat && e.target instanceof HTMLInputElement) {
      e.preventDefault()
      void apply()
    }
  }}>
    <div className="ms-head ms-editor-nav">
      <button ref={backButton} className="ms-quiet" onClick={back}><ArrowLeft size={15}/>{direct ? '返回上一页' : '返回书架'}</button>
      {!initial.updatedAt && !fresh && !removed(row) && <button type="button" disabled={busy || dirty}
        onClick={() => openExisting(draftRecord(row.kind, ''))}><Plus size={15}/>再录一部</button>}
      {!fresh && !removed(row) && <MediaLaunch kind={row.kind} title={row.title} edition={describe(row)} workKey={row.id} links={row.links}/>}
    </div>
    <div className="ms-card ms-title">
      <Spine kind={row.kind} title={row.title}/>
      <div className="ms-copy">
        {fresh ? <h3>核对收藏</h3> : <WorkTitle key={row.title} title={row.title}/>}
        {(!fresh || row.sourceRef) && <small>{describe(row)} {row.sourceRef}</small>}
        {fresh && <small>只需填写作品名，其他信息可稍后补充。</small>}
        {!fresh && <span className="ms-position"><Bookmark size={14}/>{positionLabel(row.position)}</span>}
      </div>
    </div>
    {feedback('restore')}
    {removed(row) ? <button className="ms-primary" disabled={busy} onClick={() => void apply({ action: 'restore' })}><RotateCcw size={15}/>恢复收藏</button> : <>
      {fresh && meta}
      {fresh && duplicates.length > 0 && <div className="ms-duplicates">
        <p ref={conflict} tabIndex={-1} role="alert">此版本已在书架中。可打开已有记录，或填写不同的版本 / 季度再收藏。</p>
        {duplicates.map((existing, index) => <div key={existing.id} className="ms-duplicate">
          <div id={`${noticeId}-${index}`}>
            <strong>{existing.title}</strong>
            <small>{describe(existing)} · {existing.sourceRef || '手动添加'}</small>
            <small>{positionLabel(existing.position)}</small>
          </div>
          <button aria-describedby={`${noticeId}-${index}`} disabled={busy} onClick={() => openExisting(existing)}>打开已有记录</button>
        </div>)}
      </div>}
      {manualNovel && <details>
        <summary><Link2 size={16}/>关联晋江作品（可选）<ChevronDown size={15}/></summary>
        <label>晋江书号或作品页<input autoComplete="off" maxLength={160} placeholder="填写数字书号或粘贴公开作品页" value={bookInput} onChange={e => { notify(undefined); setDuplicates([]); setBookInput(e.target.value) }} /></label>
        <small>请自行核对书名和作者。书号与规范作品页会随收藏备份和同步；私人链接请在收藏后去「去哪读」添加。</small>
        {book && <small>将关联：{book.links[0].url}</small>}
      </details>}
      <div className="ms-progress">
        <div className="ms-head">
          <h4>{'volume' in position ? '阅读位置' : '观看位置'}</h4>
          {fresh ? <small>{primaryPosition ? '更多选填项' : '选填 · 填写后记入足迹'}</small> : progressChanged ? <small>进度未保存</small> : feedback('create', 'progress')}
        </div>
        <div className="ms-grid">
          {!fresh && primaryPosition}
          {'volume' in position ? <>
            <label>卷 / 册<input maxLength={50} value={position.volume} onChange={e => editPosition({ ...position, volume: e.target.value })}/></label>
            <label>页码<input type="number" inputMode="numeric" min={0} max={9999999} value={position.page || ''} onChange={e => editPosition({ ...position, page: Number(e.target.value) })}/></label>
            <label>章节名<input maxLength={180} value={position.chapter} onChange={e => editPosition({ ...position, chapter: e.target.value })}/></label>
          </> : <>
            <PositionStep label="已播放秒数" unit="分钟" value={position.seconds} onChange={seconds => editPosition({ ...position, seconds })}/>
            {position.unit === '期' && <label>播出日期<input type="date" value={position.date} onChange={e => editPosition({ ...position, date: e.target.value })}/></label>}
          </>}
          <label>分段 / 番外<input maxLength={32} placeholder="如：上篇" value={position.part} onChange={e => editPosition({ ...position, part: e.target.value })}/></label>
        </div>
        {progressChanged && feedback('progress')}
        {!fresh && save}
      </div>
      {fresh && save}
      {!fresh && tools && <fieldset className="ms-connections" disabled={busy || dirty}>
        {dirty && <small>保存更改后即可前往关系网、计划或其他版本。</small>}
        {tools(row)}
      </fieldset>}
      {!fresh && <div className="ms-options">
        <details>
          <summary><PencilLine size={16}/>编辑作品信息<ChevronDown size={15}/></summary>
          {meta}
          <button disabled={busy} onClick={() => void apply({ action: 'metadata', title: info.title, edition: info.edition, year: info.year, region: info.region, author: info.author })}>保存资料</button>
          {feedback('metadata')}
        </details>
        <details className="ms-public"><summary><Link2 size={16}/>关联公开作品页<ChevronDown size={15}/></summary>
          <small>支持{Object.values(workSites(row.kind)).join('、')}。仅限作品或整季页，每个版本每个平台一个。请核对标题与版本。</small>
          {row.links.filter(link => link.level === 'work').map(link => <div className="ms-card" key={link.url}>
            <div className="ms-summary">{link.label}<small>{link.url}</small></div>
            <button disabled={busy} aria-label={'解除 ' + link.label} onClick={() => void apply({action:'unlink',url:link.url})}>解除</button>
          </div>)}
          <label>公开作品页<input value={pageInput} maxLength={200} onChange={e => { notify(undefined); setPageInput(e.target.value) }} type="url" autoComplete="off" placeholder="粘贴 HTTPS 作品页，不含跟踪参数" /></label>
          {page ? <small>{page.label}：{page.url}</small> : pageInput.trim() && <small role="alert">不支持此地址。请检查分类、域名与路径，勿填写分集、章节或分享短链。</small>}
          <small>确认后，作品页会随收藏备份和同步。仅想本机保存？请在「{'volume' in position ? '去哪读' : '去哪看'}」中添加私人链接。</small>
          <button disabled={busy || !page} onClick={() => page && void apply({action:'link',url:page.url})}>确认关联并同步</button>
          {feedback('link', 'unlink')}
        </details>
        <details>
          <summary><Bookmark size={16}/>管理收藏<ChevronDown size={15}/></summary>
          <div className="ms-line">
            {row.links.some(l => !l.origin) && <button disabled={busy} onClick={() => void apply({ action: 'unbind' })}>解除内置入口</button>}
            <button className="ms-remove" disabled={busy} onClick={() => void apply({ action: 'remove' })}><Trash2 size={15}/>移到已移除</button>
          </div>
          {feedback('remove', 'unbind')}
        </details>
      </div>}
    </>}
  </section>
}
