import { useState } from 'react'
import { cachedBiliCover, coverFallbackSrc, coverSrc, initialOf } from '@/lib/cover'
import type { BiliItem } from '@/types'

interface Props {
  item: Pick<BiliItem, 'cover' | 'source' | 'title'>
  className?: string
  cacheBili?: boolean
}

export default function CandidateCover({ item, className = 'cand-cover', cacheBili }: Props) {
  const primary = (cacheBili && cachedBiliCover(item.cover)) || coverSrc(item.cover, item.source, 120, 160)
  return (
    <span className={className} aria-hidden="true">
      {primary && item.cover
        ? <CoverImage key={primary} primary={primary} fallback={coverFallbackSrc(item.cover, primary)} title={item.title} />
        : initialOf(item.title)}
    </span>
  )
}

function CoverImage({ primary, fallback, title }: { primary: string; fallback: string | null; title: string }) {
  const [attempt, setAttempt] = useState(0)
  const src = attempt === 0 ? primary : attempt === 1 ? fallback : null
  return src ? (
    <img key={src} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setAttempt((n) => n + 1)} />
  ) : initialOf(title)
}
