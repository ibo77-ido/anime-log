import { useState, type CSSProperties, type ReactNode } from 'react'
import { coverFallbackSrc, coverSrc, hueOf } from '@/lib/cover'
import { hashString } from '@/lib/text'
import './wallCover.css'

type Props = {
  title: string
  seed: string
  url: string | null
  source?: Parameters<typeof coverSrc>[1]
  children?: ReactNode
}

// 让无图条目也能靠题名和轮廓识别。装饰不参与按钮读名，完整标题始终在封面下方。
function Landscape({ title, seed }: Pick<Props, 'title' | 'seed'>) {
  const variant = hashString(seed) % 3
  return (
    <span className="wall-print" aria-hidden="true">
      <span>{title}</span>
      <svg viewBox="0 0 100 62" fill="currentColor">
        <circle cx={[72, 27, 60][variant]} cy="23" r="13" fill="#ffebbb" />
        {variant === 0 ? (
          <path d="M0 24 24 9 59 34 81 27 100 33V62H0Z" opacity=".38" />
        ) : variant === 1 ? (
          <path d="M0 37Q21 24 46 26T100 8V62H0Z" opacity=".38" />
        ) : (
          <path d="M0 38V23H9V15H17V26H22V20H34V34H65V23H77V11H85V25H92V20H100V62H0Z" opacity=".38" />
        )}
        <path d="M0 41Q24 30 46 38T100 31V62H0Z" opacity=".6" />
        <path d="M0 39Q34 51 65 43T100 40V62H0Z" />
      </svg>
    </span>
  )
}

function Artwork({ primary, url, title, seed }: Pick<Props, 'title' | 'seed'> & { primary: string; url: string }) {
  const [src, setSrc] = useState<string | null>(primary)
  if (!src) return <Landscape title={title} seed={seed} />
  return (
    <img key={src} src={src} alt="" loading="lazy" referrerPolicy="no-referrer"
      onError={() => setSrc(src === primary ? coverFallbackSrc(url, primary) : null)} />
  )
}

export function WallCover({ url, source, title, seed, children }: Props) {
  const primary = coverSrc(url, source)
  return (
    <span className="tile-cover" style={{ '--h': hueOf(seed) } as CSSProperties}>
      {primary && url ? (
        <Artwork key={primary} primary={primary} url={url} title={title} seed={seed} />
      ) : <Landscape title={title} seed={seed} />}
      {children}
    </span>
  )
}
