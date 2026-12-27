import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, BookOpen, ChevronRight, Clapperboard, Earth, LibraryBig, MicVocal, PanelsTopLeft, Search, Tv } from 'lucide-react'
import { mediaKinds, type MediaKind } from '../../shared/media-discovery.mjs'
import { mediaLabels, positionLabel, removed, shelfTime, type ShelfRecord } from '@/lib/mediaShelf'
import { hasProgress } from '@/lib/mediaResume'
import './shelfStart.css'

const icons = { movie: Clapperboard, series: Tv, documentary: Earth, variety: MicVocal, novel: BookOpen, manga: PanelsTopLeft }

// 书架不是番库分季；按版本统计，不让删除、改名或绑定平台冒充播放记录。
export function shelfSummary(shelf: ShelfRecord[]) {
  const active = shelf.filter(record => !removed(record))
  if (!active.length) return null
  const underway = active.filter(record => hasProgress(record.position)).length
  const done = active.filter(record => record.position.done).length
  const recent = active.sort((a, b) => shelfTime(b) - shelfTime(a) || a.id.localeCompare(b.id)).slice(0, 4)
  return { total: active.length, underway, done, recent }
}

export type ShelfHome = NonNullable<ReturnType<typeof shelfSummary>> & { open: (record: ShelfRecord) => void }

export function RecentShelf({ home }: { home: ShelfHome }) {
  return <section className="sh-recent" aria-label="书架最近更新">
    <h2>最近更新</h2>
    {home.recent.map(record => {
      const Icon = icons[record.kind]
      const caption = [mediaLabels[record.kind], record.year, record.author, record.edition].filter(Boolean).join(' · ')
      return <button key={record.id} type="button" onClick={() => home.open(record)}>
        <span className="sh-icon"><Icon size={18} aria-hidden="true" /></span>
        <span><strong>{record.title}</strong><small>{caption}</small></span>
        <span className="sh-position">{positionLabel(record.position)}</span>
        <ChevronRight size={15} aria-hidden="true" />
      </button>
    })}
  </section>
}

function Trial({ kind, cancel, accept }: { kind: MediaKind; cancel: () => void; accept: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={dialog} className="sh-trial" aria-labelledby="sh-title" aria-describedby="sh-note"
    onCancel={event => { event.preventDefault(); cancel() }} onKeyDown={event => event.stopPropagation()}>
    <h2 id="sh-title">试用影视书架？</h2>
    <p id="sh-note">可收藏影视与读物，记录进度。搜索覆盖和平台跳转仍在验证。开启后可在「设置 → 数据」关闭，已有记录会保留。</p>
    <div>
      <button type="button" onClick={cancel}>暂不开启</button>
      <button type="button" onClick={accept}>开启并查找{mediaLabels[kind]}<ArrowRight size={15} aria-hidden="true" /></button>
    </div>
  </dialog>
}

interface StartProps {
  mode: 'new' | 'enabled' | 'hidden'
  onChoose: (kind: MediaKind) => void
  onExample: () => void
  onRestore?: () => void
  home?: ShelfHome
  compact: boolean
}

export default function ShelfStart({ mode, onChoose, onExample, onRestore, home, compact }: StartProps) {
  const [trial, setTrial] = useState<MediaKind | null>(null)
  const anime = <section className="sh-anime" aria-label="开始追番">
    <h2>{home ? '也想追番？' : '追一部番'}</h2>
    <p>搜番名加入番库，看完一集点「+1」。下次从「在追」继续。</p>
    <div>
      <button className="onb-go" type="button" onClick={onExample}><Search size={14} aria-hidden="true" />试试搜「葬送的芙莉莲」</button>
      {onRestore && <button className="onb-restore" type="button" onClick={onRestore}>从备份恢复</button>}
    </div>
  </section>
  return <div className="sh-start">
    {!home && anime}
    {mode !== 'hidden' && <section className="sh-kinds" aria-label="影视与阅读">
      <h2><LibraryBig size={18} aria-hidden="true" />影视与阅读<small>{mode === 'new' ? '可选试用' : home ? `已收藏 ${home.total} 条` : '选择分类查找'}</small></h2>
      <div>
        {mediaKinds.map(kind => {
          const Icon = icons[kind]
          const preview = mode === 'new'
          return <button type="button" key={kind} aria-label={(preview ? '了解试用：' : '查找') + mediaLabels[kind]}
            aria-haspopup={preview ? 'dialog' : undefined} onClick={() => preview ? setTrial(kind) : onChoose(kind)}>
            <Icon size={18} aria-hidden="true" />{mediaLabels[kind]}
          </button>
        })}
      </div>
      {trial && mode === 'new' && <Trial kind={trial} cancel={() => setTrial(null)} accept={() => {
        setTrial(null)
        onChoose(trial)
      }} />}
    </section>}
    {home && compact && <RecentShelf home={home} />}
    {home && anime}
  </div>
}
