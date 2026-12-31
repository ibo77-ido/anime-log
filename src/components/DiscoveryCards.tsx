import { useState, type CSSProperties } from 'react'
import { BookmarkCheck, ChevronRight } from 'lucide-react'
import type { BgmCard } from '@/lib/bgmDiscover'
import { coverSrc, hueOf, initialOf } from '@/lib/cover'
import { hitVersions, kindLabel, type Version } from '@/lib/discovery'
import { sourceNames } from '@/lib/discoverySearch'
import { hitLinks, type ShelfRecord } from '@/lib/mediaShelf'
import type { LocalKey } from '@/lib/r7'
import { mediaRef, type MediaHit } from '../../shared/media-discovery.mjs'
import MediaLaunch from './MediaLaunch'
import CatalogConfirm, { type Confirmation } from './CatalogConfirm'

type Open = (id: LocalKey) => void
export function Versions({ versions, onOpen }: { versions: Version[]; onOpen: Open }) {
  return <div className="dc-versions">{versions.map(v => <button type="button" key={v.id} onClick={() => onOpen(v.id)}>
    <BookmarkCheck size={16} aria-hidden="true"/><span><strong>{v.title}</strong><small>{[v.range, v.detail].filter(Boolean).join(' · ')}</small></span>
    <ChevronRight size={16} aria-hidden="true"/>
  </button>)}</div>
}
function Thumb({ title, cover }: { title: string; cover?: string | null }) {
  const [broken, setBroken] = useState(false)
  const src = cover && coverSrc(cover, 'bgm')
  return <span className="dc-thumb" aria-hidden="true" style={{ '--h': hueOf(title) } as CSSProperties}>
    {src && !broken ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)}/> : initialOf(title)}
  </span>
}
export function AnimeCandidate({ card, versions, onOpen, preview, collect }: {
  card: BgmCard; versions: Version[]; onOpen: Open; preview: () => void; collect: () => void
}) {
  return <article className="dc-card" data-bgm-id={card.id}>
    <div className="dc-info"><Thumb title={card.title} cover={card.cover}/>
      <div><small>动画 · Bangumi #{card.id}</small><h3>{card.title}</h3>
        <p>{[card.platform, card.date, card.totalEps && card.totalEps + ' 集'].filter(Boolean).join(' · ') || '版本待核对'}</p></div>
    </div>
    {!!versions.length && <><small>{versions.length > 1 ? '多条记录对应同一编号，请选择' : '已在库'}</small><Versions versions={versions} onOpen={onOpen}/></>}
    <div className="dc-actions">
      <MediaLaunch kind="anime" workKey={'bgm:' + card.id} title={card.title} edition={card.platform ?? '动画'}
        links={[{ label: 'Bangumi · 作品资料', level: 'info', url: 'https://bgm.tv/subject/' + card.id }]}/>
      <button type="button" className="dc-preview" onClick={preview}>查看条目</button>
      {!versions.length && <button type="button" className="dc-secondary" onClick={collect}>核对并收藏</button>}
    </div>
  </article>
}
export function MediaCandidate({ hit, shelf, onOpen, review, confirmation }: {
  confirmation?: Confirmation
  hit: MediaHit; shelf: ShelfRecord[]; onOpen: Open; review: (versions: Version[]) => void
}) {
  const [detail, setDetail] = useState(false)
  const { exact, versions } = hitVersions(hit, shelf)
  const links = hitLinks(hit)
  const desc = [hit.author, hit.year, hit.region, hit.edition, hit.platform].filter(Boolean).join(' · ')
  return <article className="dc-card" data-media-ref={mediaRef(hit)} data-kind={hit.kind}>
    <div className="dc-info"><Thumb title={hit.title}/><div>
      <small>{kindLabel[hit.kind]} · {sourceNames[hit.source]} #{hit.sourceId}</small>
      <h3>{hit.title}</h3><p>{desc || '版本待核对'}</p>
      {hit.summary && <p>{hit.summary}</p>}
    </div></div>
    {hit.reviewKind && <small className="dc-note">待核对书目 · 未确认体裁{hit.missingForm && '，出版年份不一定是首发年'}</small>}
    {!!versions.length && <><small>{exact ? '已在库' : '同来源记录 · 请核对版本'}</small><Versions versions={versions} onOpen={onOpen}/></>}
    {detail && <div className="dc-source-detail">
      <strong>{sourceNames[hit.source]} · #{hit.sourceId}</strong>
      <span>{hit.originalTitle || hit.title}</span>
      <span>{[hit.year || '年份待核对', hit.edition || '按原题名核对版本', hit.author].filter(Boolean).join(' · ')}</span>
      {!!hit.aliases?.length && <span>别名 · {hit.aliases.join('、')}</span>}
    </div>}
    {confirmation && !exact && <CatalogConfirm key={JSON.stringify([confirmation.term, hit.catalogRevision, mediaRef(hit)])}
      hit={hit} shelf={shelf} action={confirmation}/>}
    <div className="dc-actions">
      <MediaLaunch kind={hit.kind} workKey={mediaRef(hit)} title={hit.title} links={links} edition={desc}/>
      <button className="dc-preview" type="button" aria-expanded={detail} onClick={() => setDetail(!detail)}>{detail ? '收起条目' : '查看条目'}</button>
      <button className={exact ? '' : 'dc-secondary'} type="button" onClick={() => review(versions)}>
        {versions.length ? '另存版本' : hit.reviewKind ? '核对为' + kindLabel[hit.kind] : '核对并收藏'}
      </button>
    </div>
  </article>
}
