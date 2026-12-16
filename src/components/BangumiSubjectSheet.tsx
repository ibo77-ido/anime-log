import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { coverSrc, hueOf, initialOf } from '@/lib/cover'
import { bgmExternalUrl, fetchBgmSubject, type BgmSubject } from '@/lib/bgmDiscover'
import { readSubjectCache, writeSubjectCache } from '@/lib/bgmCache'

interface Props {
  id: number
  onClose: () => void
}

export default function BangumiSubjectSheet({ id, onClose }: Props) {
  const [subject, setSubject] = useState<BgmSubject | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    const run = async () => {
      const cached = await readSubjectCache(id)
      if (!alive) return
      if (cached) {
        setSubject(cached.subject)
        setLoading(false)
        if (cached.fresh) return
      } else {
        setLoading(true)
      }
      setError(null)
      try {
        const fresh = await fetchBgmSubject(id, controller.signal)
        if (!alive || controller.signal.aborted) return
        setSubject(fresh)
        setLoading(false)
        void writeSubjectCache(fresh)
      } catch (e) {
        if (!alive || controller.signal.aborted) return
        setError(String((e as Error)?.message || e))
        setLoading(false)
      }
    }
    void run()
    return () => {
      alive = false
      controller.abort()
    }
  }, [id, nonce])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const cover = subject ? coverSrc(subject.cover, 'bgm', 320, 440) : null
  const external = bgmExternalUrl(id)

  return (
    <div className="bgm-sheet-backdrop" onClick={onClose}>
      <section
        className="bgm-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Bangumi 条目详情"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="bgm-sheet-head">
          <span>Bangumi 条目</span>
          <button type="button" onClick={onClose} aria-label="关闭">×</button>
        </header>

        {!subject && loading && (
          <div className="bgm-sheet-loading">
            <div className="bgm-sheet-cover skeleton" />
            <div className="bgm-sheet-lines">
              <i /><i /><i />
            </div>
          </div>
        )}

        {!subject && !loading && error && (
          <div className="bgm-error">
            <b>没读到这条资料</b>
            <span>{error}</span>
            <button type="button" onClick={() => setNonce((n) => n + 1)}>重试</button>
          </div>
        )}

        {subject && (
          <div className="bgm-sheet-body">
            <div className="bgm-sheet-hero">
              <div
                className={`bgm-sheet-cover${cover ? '' : ' placeholder'}`}
                style={{ '--h': hueOf(subject.title) } as CSSProperties}
              >
                <span className="bgm-sheet-cover-fallback" aria-hidden="true">{initialOf(subject.title)}</span>
                {cover && <img src={cover} alt="" referrerPolicy="no-referrer" />}
              </div>
              <div className="bgm-sheet-title">
                <h2>{subject.title}</h2>
                <p>
                  {subject.score != null ? `评分 ${subject.score.toFixed(1)}` : '暂无评分'}
                  {subject.platform ? ` · ${subject.platform}` : ''}
                  {subject.date ? ` · ${subject.date}` : ''}
                  {subject.totalEps ? ` · 全 ${subject.totalEps} 集` : ''}
                  {subject.airedEps != null ? ` · 已更新 ${subject.airedEps} 集` : ''}
                </p>
                {subject.tags.length > 0 && (
                  <div className="bgm-tags">
                    {subject.tags.slice(0, 8).map((tag) => <span key={tag}>{tag}</span>)}
                  </div>
                )}
              </div>
            </div>

            {subject.summary && <p className="bgm-summary">{subject.summary}</p>}

            <div className="bgm-ep-head">
              <span>分集</span>
              <i>{subject.episodes.length ? `${subject.episodes.length} 集` : '暂无分集'}</i>
            </div>
            {subject.episodes.length > 0 && (
              <ol className="bgm-ep-list">
                {subject.episodes.map((ep) => (
                  <li key={ep.no}>
                    <b>{ep.no}</b>
                    <span>{ep.title || '未命名'}</span>
                  </li>
                ))}
              </ol>
            )}

            {external && (
              <a
                className="bgm-open"
                href={external}
                target="_blank"
                rel="noopener noreferrer"
              >
                在 Bangumi 外站打开 ↗
              </a>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
