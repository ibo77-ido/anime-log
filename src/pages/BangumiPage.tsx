import AskAssistant from '@/components/AskAssistant'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ArrowLeft, ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, Clapperboard, Compass, Flame, House, Library, Search, Star, Tv, X } from 'lucide-react'
import { coverFallbackSrc, coverSrc, hueOf, initialOf } from '@/lib/cover'
import { fetchBgmCalendarSnapshot, fetchBgmSearch, fetchBgmTags, type BgmCalendarDay, type BgmCard } from '@/lib/bgmDiscover'
import { readBrowseCache, readCalendarCache, writeBrowseCache, writeCalendarCache } from '@/lib/bgmCache'
import { bangumiHomeUrl } from '@/lib/source'
import BangumiSubjectSheet from '@/components/BangumiSubjectSheet'
import blueBoxArt from '@/assets/bgm-blue-box.jpg'

const NAV = [
  { id: 'home', label: '首页', icon: House },
  { id: 'jp', label: '日漫', icon: Tv, tag: '日本', genres: ['奇幻', '科幻', '恋爱', '日常', '悬疑', '机战', '治愈', '热血', '搞笑', '校园', '冒险'] },
  { id: 'cn', label: '国漫', icon: Compass, tag: '国产', genres: ['玄幻', '仙侠', '武侠', '奇幻', '科幻', '冒险', '悬疑', '热血', '搞笑', '历史'] },
  { id: 'movie', label: '剧场版', icon: Clapperboard, tag: '剧场版', genres: ['奇幻', '科幻', '冒险', '恋爱', '悬疑', '治愈', '战斗', '音乐'] },
  { id: 'all', label: '动画全库', icon: Library, tag: '', genres: [] },
  { id: 'season', label: '本季放送', icon: CalendarDays },
] as const
const PAGE_SIZE = 24
const CHANNEL_PAGE_SIZE = 20
// 《青之箱》动画官网的第二季横版宣传图。
const BLUE_BOX = 548156

type View = typeof NAV[number]['id'] | 'search'
type Results = { key: string; items: BgmCard[]; total: number; error?: string }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function posterMeta(card: BgmCard): string {
  return [card.platform, card.totalEps != null ? `${card.totalEps} 集` : card.date?.slice(0, 4)].filter(Boolean).join(' · ')
}

function Cover({ card, eager = false }: { card: BgmCard; eager?: boolean }) {
  const src = coverSrc(card.cover, 'bgm')
  const [failed, setFailed] = useState(false)
  return (
    <span className="bgm-cover" style={{ '--h': hueOf(card.title) } as CSSProperties}>
      <span className="bgm-cover-fallback" aria-hidden="true">{initialOf(card.title)}</span>
      {src && !failed && <img src={src} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer" onError={(event) => {
        const direct = coverFallbackSrc(card.cover!, src)
        if (direct && event.currentTarget.src !== direct) event.currentTarget.src = direct
        else setFailed(true)
      }} />}
    </span>
  )
}

function HeroArt({ card }: { card: BgmCard }) {
  const covers = [card.heroCover, card.cover].flatMap(url => {
    if (!url) return []
    const proxied = coverSrc(url, 'bgm')
    return proxied ? [proxied, coverFallbackSrc(url, proxied)] : []
  })
  const sources = [...new Set([card.id === BLUE_BOX ? blueBoxArt : null, ...covers])].filter((src): src is string => !!src)
  const [attempt, setAttempt] = useState(0)
  const [ready, setReady] = useState(false)
  const src = sources[attempt]
  const next = () => { setReady(false); setAttempt(attempt + 1) }
  return (
    <>
      {src && ready && <div className="bgm-hero-backdrop" style={{ backgroundImage: `url(${JSON.stringify(src)})` }} aria-hidden="true" />}
      <div className="bgm-hero-media">
        {src ? <img key={src} className="bgm-hero-art" data-ready={ready || undefined} src={src} alt={`${card.title}宣传图`} referrerPolicy="no-referrer" fetchPriority="high" onLoad={(event) => {
          const image = event.currentTarget
          void image.decode().then(() => { if (image.isConnected) setReady(true) }, () => { if (image.isConnected) next() })
        }} onError={next} /> : <Clapperboard size={40} aria-hidden="true" />}
      </div>
    </>
  )
}

function BgmHero({ cards, label, onOpen }: { cards: BgmCard[]; label: string; onOpen: (id: number) => void }) {
  const [picked, setPicked] = useState<number | null>(null)
  const card = cards.find((item) => item.id === picked) ?? cards[0]
  return (
    <section className="bgm-hero" aria-label="精选作品">
      <HeroArt key={JSON.stringify([card.id, card.heroCover, card.cover])} card={card} />
      <div className="bgm-hero-content">
        <div className="bgm-hero-copy">
          <div className="bgm-kicker"><span />{label}</div>
          <h2 title={card.title}>{card.title}</h2>
          <p className="bgm-hero-meta">
            {card.score != null && <strong><Star size={14} aria-hidden="true" /> {card.score.toFixed(1)}</strong>}
            {[posterMeta(card), ...card.tags.slice(0, 2)].filter(Boolean).join(' · ')}
          </p>
          {card.summary && <p className="bgm-hero-summary">{card.summary}</p>}
          <button type="button" className="bgm-primary" onClick={() => onOpen(card.id)}>查看条目 <ArrowUpRight size={16} aria-hidden="true" /></button>
        </div>
        {cards.length > 1 && <div className="bgm-featured" aria-label="切换精选条目">
          {cards.map((item) => <button key={item.id} type="button" title={item.title} aria-label={`精选：${item.title}`} aria-pressed={item.id === card.id} onClick={() => setPicked(item.id)}>
            <Cover card={item} eager />
            <span>{item.title}</span>
          </button>)}
        </div>}
      </div>
    </section>
  )
}

export default function BangumiPage({ onBack }: { onBack: () => void }) {
  const [view, setView] = useState<View>('home')
  const [days, setDays] = useState<BgmCalendarDay[]>([])
  const [dayId, setDayId] = useState(() => new Date().getDay() || 7)
  const [calendarLoading, setCalendarLoading] = useState(true)
  const [calendarError, setCalendarError] = useState<string | null>(null)
  const [genre, setGenre] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)
  const [query, setQuery] = useState('')
  const [keyword, setKeyword] = useState('')
  const [results, setResults] = useState<Results | null>(null)
  const [channelHero, setChannelHero] = useState<{ tag: string; genre: string | null; items: BgmCard[] } | null>(null)
  const [subjectId, setSubjectId] = useState<number | null>(null)
  const calendarAbort = useRef<AbortController | null>(null)
  const browseAbort = useRef<AbortController | null>(null)
  const nav = NAV.find((entry) => entry.id === view)
  const channel = nav && 'tag' in nav ? nav : null
  const tag = channel?.tag
  const calendarView = view === 'home' || view === 'season'
  // 在线分页和归档补齐后的页序不同，不能复用旧目录缓存。
  const browseKey = tag != null ? `catalog:${tag}:${genre ?? ''}:${offset}` : view === 'search' ? `search:${keyword}` : null

  const loadCalendar = useCallback(async () => {
    calendarAbort.current?.abort()
    const task = new AbortController()
    calendarAbort.current = task
    const cache = await readCalendarCache()
    if (task.signal.aborted) return
    setCalendarError(null)
    if (cache?.days.length) {
      setDays(cache.days)
      setCalendarLoading(false)
    } else setCalendarLoading(true)
    try {
      const fresh = await fetchBgmCalendarSnapshot(task.signal)
      if (task.signal.aborted) return
      setDays(fresh.days)
      void writeCalendarCache(fresh.days, fresh.fetchedAt)
    } catch (error) {
      if (!task.signal.aborted) setCalendarError(errorText(error))
    } finally {
      if (!task.signal.aborted) setCalendarLoading(false)
    }
  }, [])

  const loadBrowse = useCallback(async () => {
    if (!browseKey) return
    browseAbort.current?.abort()
    const task = new AbortController()
    browseAbort.current = task
    const cached = tag != null ? await readBrowseCache(browseKey) : null
    if (task.signal.aborted) return
    const showPage = ({ total, items }: Pick<Results, 'total' | 'items'>) => {
      setResults({ key: browseKey, total, items })
      if (tag != null && offset === 0) setChannelHero({ tag, genre, items: items.filter(card => card.cover).slice(0, 4) })
    }
    if (cached) showPage(cached)
    else setResults(null)
    try {
      const data = tag != null
        ? await fetchBgmTags(genre ? [tag, genre] : tag ? [tag] : [], offset, task.signal)
        : await fetchBgmSearch(keyword, task.signal)
      if (task.signal.aborted) return
      showPage(data)
      if (tag != null) void writeBrowseCache(browseKey, data.total, data.items)
    } catch (error) {
      if (!task.signal.aborted) setResults({ key: browseKey, total: cached?.total ?? 0, items: cached?.items ?? [], error: errorText(error) })
    }
  }, [browseKey, genre, keyword, offset, tag])

  useEffect(() => {
    void loadCalendar()
    return () => calendarAbort.current?.abort()
  }, [loadCalendar])

  useEffect(() => {
    void loadBrowse()
    return () => browseAbort.current?.abort()
  }, [loadBrowse])

  const popular = useMemo(() => [...new Map(days.flatMap(day => day.items.map(card => [card.id, card] as const))).values()]
    .sort((a, b) => (b.collection ?? 0) - (a.collection ?? 0)).slice(0, PAGE_SIZE), [days])
  const selectedDay = days.find(day => day.id === dayId) ?? days[0]
  const page = results?.key === browseKey ? results : null
  const items = view === 'home' ? popular : view === 'season' ? selectedDay?.items ?? [] : page?.items ?? []
  const loading = calendarView ? calendarLoading : !page
  const error = calendarView ? calendarError : page?.error
  const currentHero = channelHero?.tag === tag && channelHero?.genre === genre ? channelHero : null
  const featured = view === 'home' ? popular.filter(card => card.cover).slice(0, 4) : currentHero?.items ?? []
  const title = view === 'home' ? '热门推荐' : view === 'search' ? `「${keyword}」的搜索结果` : channel && genre ? `${channel.label} · ${genre}` : nav?.label
  const goTop = () => window.scrollTo({ top: 0, behavior: 'instant' })
  const changeView = (next: View) => {
    setView(next)
    setGenre(null)
    setOffset(0)
    if (next !== 'search') { setQuery(''); setKeyword('') }
    goTop()
  }
  const changePage = (next: number) => {
    setOffset(next)
    document.getElementById('bgm-results')?.scrollIntoView({ block: 'start' })
  }

  return (
    <main className="app bgm-layout">
      <div className="bgm-page">
        <header className="bgm-top">
          <div className="bgm-brand">
            <button type="button" className="bgm-icon" onClick={() => { goTop(); onBack() }} aria-label="返回番账" title="返回番账"><ArrowLeft size={20} /></button>
            <h1>Bangumi</h1><AskAssistant primary scope={{kind:'public',label:`Bangumi · ${title ?? '发现'} · 已加载 ${items.length} 条`,ids:[],candidates:items.map(({id,title}) => ({id,title}))}} />
          </div>
          <form className="bgm-search" role="search" onSubmit={(event) => {
            event.preventDefault()
            if (query.trim()) { setKeyword(query.trim()); changeView('search') }
          }}>
            <button type="submit" className="bgm-icon" aria-label="搜索" title="搜索"><Search size={19} /></button>
            <input type="search" aria-label="搜索番名" placeholder="搜索番名" value={query} onChange={(event) => setQuery(event.target.value)} />
            {query && <button type="button" className="bgm-icon" aria-label="清除搜索" title="清除搜索" onClick={() => view === 'search' ? changeView('home') : setQuery('')}><X size={16} /></button>}
          </form>
          <a className="bgm-external bgm-icon" href={bangumiHomeUrl()} target="_blank" rel="noopener noreferrer" title="打开 Bangumi 外站" aria-label="打开 Bangumi 外站"><ArrowUpRight size={21} /></a>
        </header>

        <nav className="bgm-switch" aria-label="Bangumi 分类">
          {NAV.map(({ id, icon: Icon, label }) => <button key={id} type="button" onClick={() => changeView(id)} aria-current={view === id ? 'page' : undefined}>
            <Icon size={18} aria-hidden="true" /> <span>{label}</span>
          </button>)}
        </nav>

        {featured.length > 0 && <BgmHero key={`${view}:${currentHero?.genre ?? ''}`} cards={featured} label={view === 'home' ? '本季热门' : [channel?.label, currentHero?.genre, '热门'].filter(Boolean).join(' · ')} onOpen={setSubjectId} />}

        <section className="bgm-results" id="bgm-results" aria-label={title} aria-busy={loading}>
          {channel && channel.genres.length > 0 && <div className="bgm-channel-filter" role="group" aria-label={`${channel.label}题材`}>
            <span>题材</span>
            <div className="bgm-filters">
              <button type="button" aria-pressed={!genre} onClick={() => { setGenre(null); setOffset(0) }}>全部</button>
              {channel.genres.map(name => <button key={name} type="button" aria-pressed={name === genre} onClick={() => { setGenre(name); setOffset(0) }}>{name}</button>)}
            </div>
          </div>}
          <header className="bgm-result-head">
            <h2>{view === 'home' && <Flame size={24} aria-hidden="true" />}{title}</h2>
            {view === 'home' && <button type="button" className="bgm-more" onClick={() => changeView('season')}>放送表 <ChevronRight size={16} aria-hidden="true" /></button>}
          </header>

          {view === 'season' && <div className="bgm-filters" aria-label="放送星期">
            {days.map(day => <button key={day.id} type="button" aria-pressed={day.id === selectedDay?.id} onClick={() => setDayId(day.id)}>{day.label}</button>)}
          </div>}
          {error && <div className="bgm-error" role="alert"><b>Bangumi 暂时没读到</b><span>{error}</span><button type="button" onClick={() => calendarView ? void loadCalendar() : void loadBrowse()}>重试</button></div>}
          <div className="bgm-grid">
            {loading && !items.length && Array.from({ length: 5 }, (_, i) => <div className="bgm-card skeleton" key={i} aria-hidden="true"><span className="bgm-cover" /><i /><i /></div>)}
            {items.map((card, index) => <button className="bgm-card" type="button" key={card.id} title={card.title} onClick={() => setSubjectId(card.id)}>
              <span className="bgm-poster">
                <Cover key={card.cover} card={card} eager={index < 5} />
                {card.score != null && <span className="bgm-score"><Star size={12} aria-hidden="true" /> {card.score.toFixed(1)}</span>}
              </span>
              <span className="bgm-title">{card.title}</span>
              {posterMeta(card) && <span className="bgm-meta">{posterMeta(card)}</span>}
            </button>)}
          </div>
          {!loading && !items.length && !error && <p className="bgm-empty">{view === 'search' ? '没有找到匹配的作品。' : '这一栏暂时没有作品。'}</p>}
          {channel && page && (offset > 0 || page.total > CHANNEL_PAGE_SIZE) && <div className="bgm-pagination">
            <button type="button" className="bgm-icon" aria-label="上一页" title="上一页" disabled={!offset} onClick={() => changePage(offset - CHANNEL_PAGE_SIZE)}><ChevronLeft size={20} /></button>
            <span>第 {offset / CHANNEL_PAGE_SIZE + 1} / {Math.max(1, Math.ceil(page.total / CHANNEL_PAGE_SIZE))} 页</span>
            <button type="button" className="bgm-icon" aria-label="下一页" title="下一页" disabled={offset + CHANNEL_PAGE_SIZE >= page.total} onClick={() => changePage(offset + CHANNEL_PAGE_SIZE)}><ChevronRight size={20} /></button>
          </div>}
        </section>
      </div>
      {subjectId != null && <BangumiSubjectSheet id={subjectId} onClose={() => setSubjectId(null)} />}
    </main>
  )
}
