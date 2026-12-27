import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, BookOpen, ChevronDown, CirclePlay, LockKeyhole, Star } from 'lucide-react'
import type { SeasonRow } from '@/types'
import { mediaLabels, positionLabel, type ShelfRecord } from '@/lib/mediaShelf'
import { animeLaunch, isReading, launchKey, loadPlatforms, loadWorkLinks, setLaunchChoice, subscribeLaunch, type Destination, type LaunchKind } from '@/lib/mediaLaunch'
import { recentPosition, resumeDestination } from '@/lib/mediaResume'
import { readPref, writePref } from '@/lib/prefs'
import { sourceIdOf, sourceOf } from '@/lib/source'
import { seasonProgressType } from '@/lib/runstate'
import { readBiliTimeline } from '@/lib/updateCalendar'
import { formatResumeTime, validResumePoint } from '@/lib/resume'
import MediaLaunch from './MediaLaunch'
import './mediaResume.css'

// 卡面小景也属于续看按钮；不为装饰加载封面或读取平台信息。
function ResumeArt({ reading }: { reading: boolean }) {
  return <svg className="mr-art" viewBox="0 0 108 70" aria-hidden="true">
    <ellipse cx="55" cy="61" rx="43" ry="4" fill="currentColor" opacity=".14" />
    <circle cx="59" cy="32" r="29" fill="currentColor" opacity=".09" />
    <circle cx="80" cy="21" r="12" fill="#ffc46d" />
    <path fill="currentColor" d="M17 16l2 6 6 2-6 2-2 6-2-6-6-2 6-2zm81 15 1 4 4 1-4 1-1 4-1-4-4-1 4-1z" />
    {reading ? <>
      <path fill="#11615d" d="M15 30l39 8 39-8v25l-39 7-39-7z" />
      <path fill="#f6ce91" d="M19 27l35 7 35-7v26l-35 6-35-6z" />
      <path fill="#fff5dc" stroke="#c69f68" d="M54 57Q41 48 23 49V21q17-2 31 8 14-10 31-8v28q-18-1-31 8V29" />
      <path fill="none" stroke="#c69f68" strokeLinecap="round" d="M30 29q9 0 17 5m-17 2q9 0 17 5m14-7q8-5 17-5m-17 12q8-5 17-5" />
      <path className="mr-detail" fill="#e17b53" d="M66 21l8-3v23l-4-3-4 5z" />
    </> : <>
      <rect x="19" y="18" width="68" height="41" rx="6" fill="#14524f" />
      <rect x="23" y="22" width="60" height="32" rx="3" fill="#88c6b8" />
      <path d="M23 50l14-12 16 9 19-19 11 11v12q0 3-3 3H26q-3 0-3-3z" fill="#32827d" />
      <g className="mr-detail">
        <circle cx="53" cy="38" r="12" fill="#fff5dc" />
        <path d="M50 32l9 6-9 6z" fill="#14524f" />
      </g>
    </>}
  </svg>
}

type Props = { shelf:ShelfRecord[]; rows:SeasonRow[]; openShelf:(record:ShelfRecord)=>void; openWork:(workId:string,seasonId:string)=>void }
type ResumeOptionsProps = { kind: LaunchKind; workKey: string; title: string; edition: string; links: Destination[] }

// 两个续看入口都按当前季或版本解析首选，点击时再次核对，私人地址不放进 DOM。
export function ResumeOptions(info: ResumeOptionsProps) {
  const [,refresh] = useState(0)
  useEffect(()=>subscribeLaunch(()=>refresh(n=>n+1)),[])
  const key = launchKey(info.kind,info.workKey)
  const destination = () => resumeDestination(info.links,loadPlatforms(),loadWorkLinks(key))
  const direct = destination()
  function launch() {
    const current = destination()
    if (!current || current.url !== direct?.url || current.name !== direct.name || current.private !== direct.private) return
    if (current.private && !window.confirm(`即将打开私人链接：${new URL(current.url).hostname}\n请核对域名。这不是番账验证的平台。`)) return
    window.open(current.url,'_blank','noopener,noreferrer')
    try { setLaunchChoice(key,'last',current.private ? 'local:'+current.name : current.name) } catch { /* 存储不可用不妨碍打开 */ }
  }
  return <div className="mr-options">
    {direct && <button type="button" className="mr-go" onClick={launch} title={direct.label} aria-label={'打开首选 ' + direct.label}>
      <Star size={13} fill="currentColor" aria-hidden="true" />
      <span>{direct.name}</span>
      {direct.private ? <LockKeyhole size={14} aria-hidden="true" /> : <ArrowUpRight size={15} aria-hidden="true" />}
    </button>}
    <MediaLaunch key={key} {...info} />
  </div>
}

export default function MediaResume({shelf,rows,openShelf,openWork}:Props) {
  const [folded, fold] = useState(() => readPref<'open' | 'closed'>('anime-log:r7:resume', 'open', ['open', 'closed']) === 'closed')
  const last = useMemo(()=>recentPosition(rows,shelf),[rows,shelf])
  const anime = last && 'anime' in last ? last.anime : null
  // 整季关联不用排期；切换首选等无关刷新也无需重新解析本机时间线。
  const timeline = useMemo(()=>{
    if (!anime) return null
    const {season:s,work} = anime
    const id = sourceIdOf(s)
    if (sourceOf(s) !== 'bili' || !id || !Number.isSafeInteger(id) || id < 1 || !s.episodes?.length ||
      s.kind === 'extra' || seasonProgressType(s.mediaType ?? work.type,s) === 'movie') return null
    return readBiliTimeline()
  },[anime])
  if (!last) return null
  function presentation(item: NonNullable<typeof last>) {
    if ('record' in item) {
      const r = item.record
      const meta = [mediaLabels[r.kind], r.year, r.author, r.edition].filter(Boolean).join(' · ')
      const progress = positionLabel(r.position)
      return { kind: r.kind, title: r.title, workKey: r.id, links: r.links, open: () => openShelf(r),
        meta, progress, edition: `${meta} · ${progress}` }
    }
    const { season: s, work } = item.anime
    const point = s.resume && validResumePoint(s.resume) && s.resume.episode > s.watchedEps ? s.resume : null
    const progress = point ? `第 ${point.episode} 集 ${formatResumeTime(point.seconds)}` : `已看 ${s.watchedEps} 集`
    const launch = animeLaunch(s, work, timeline)
    const meta = [work.title !== launch.title && work.title, s.label].filter(Boolean).join(' · ')
    return { kind: 'anime' as const, ...launch, open: () => openWork(work.id, s.id), meta, progress,
      edition: [work.title, s.label, progress].filter(Boolean).join(' · ') }
  }
  const { open, meta, progress, ...info } = presentation(last)
  const ResumeIcon = isReading(info.kind) ? BookOpen : CirclePlay

  return <section className="mr-card" aria-label="继续上次">
    <button type="button" className="mr-fold" aria-expanded={!folded} aria-label={folded ? '展开继续上次' : '收起继续上次'}
      onClick={() => { fold(!folded); writePref('anime-log:r7:resume', folded ? 'open' : 'closed') }}>
      <ChevronDown size={17} aria-hidden="true" />
      {folded && <>继续上次 <span className="mr-fold-title">{info.title}</span><span className="mr-fold-progress">{progress}</span></>}
    </button>
    {!folded && <>
      <button type="button" className="mr-record" onClick={open} aria-label={`继续上次 ${info.title} ${info.edition}`}>
        <small><ResumeIcon size={16} aria-hidden="true" />继续上次</small>
        <strong>{info.title}</strong>
        {meta && <span className="mr-meta">{meta}</span>}
        <span className="mr-position">{progress}</span>
        <ResumeArt reading={isReading(info.kind)} />
      </button>
      <ResumeOptions {...info} />
    </>}
  </section>
}
