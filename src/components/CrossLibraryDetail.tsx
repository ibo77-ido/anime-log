import { ArrowLeft, BookOpen, CirclePlay, PencilLine } from 'lucide-react'
import { releases, type Entry } from '@/lib/crossLibrary'
import { animeLaunch } from '@/lib/mediaLaunch'
import { ResumeOptions } from './MediaResume'

interface Props {
  entry: Entry
  close: () => void
  edit: () => void
}

export default function CrossLibraryDetail({ entry, close, edit }: Props) {
  const { anime, record, label, title, year, media, region, status, release } = entry
  const reading = record?.kind === 'novel' || record?.kind === 'manga'
  const edition = record ? record.edition || '未标注版本' : entry.edition
  const launch = record ? { kind: record.kind, workKey: record.id, title, links: record.links }
    : anime && { kind: 'anime' as const, ...animeLaunch(anime.season, anime.work, null) }
  const description = [media, edition, record?.author, year, region].filter(Boolean).join(' · ')
  const Icon = reading ? BookOpen : CirclePlay
  return <aside className="cl-preview" aria-label="所选作品详情" data-target={entry.key}>
    <button type="button" className="cl-return" onClick={close}><ArrowLeft size={16}/>返回列表</button>
    <div className="cl-bookmark">
      <small>{[media, year, region].filter(Boolean).join(' · ')}</small>
      <h2>{title}</h2>
      <strong>{edition}</strong>
      {record?.author && <span>{record.author}</span>}
    </div>
    <div className="cl-entry-position">
      <small>当前位置</small>
      <strong>{label}</strong>
      <small>{status} · {release === 'unknown' ? '发行状态未知' : releases[release]}</small>
      <button type="button" className="cl-primary" data-return="edit" onClick={edit}>
        <PencilLine size={16}/>更新记录
      </button>
    </div>
    {launch && <div className="cl-entry-launch">
      <h3><Icon size={18}/>{entry.progress === 'started' ? reading ? '继续阅读' : '继续观看' : reading ? '阅读平台' : '观看平台'}</h3>
      <small>打开平台不会改变进度</small>
      <ResumeOptions {...launch} edition={description}/>
    </div>}
  </aside>
}
