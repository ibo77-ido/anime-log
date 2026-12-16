import { useState } from 'react'
import type { FormEvent } from 'react'
import type { ResumePoint, Season } from '@/types'
import { epCeiling } from '@/lib/runstate'
import { formatResumeTime, parseResumeTime } from '@/lib/resume'

export default function ResumeEditor({ season, isMovie, onSave }: {
  season: Season
  isMovie: boolean
  onSave: (point: ResumePoint | null) => Promise<boolean>
}) {
  const [editing, setEditing] = useState(false)
  const [episode, setEpisode] = useState('')
  const [time, setTime] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const first = isMovie ? 1 : season.watchedEps + 1
  const last = isMovie ? 1 : epCeiling(season)
  const point = season.resume && season.resume.episode > season.watchedEps ? season.resume : null
  if (season.status === 'done' || season.status === 'dropped' ||
      (!point && (isMovie ? season.watchedEps >= 1 : last != null && first > last))) return null

  const start = () => {
    setEpisode(String(point?.episode ?? first))
    setTime(point ? formatResumeTime(point.seconds) : '')
    setMessage('')
    setEditing(true)
  }
  const cancel = () => {
    setEditing(false)
    setMessage('')
  }
  const save = async (value: ResumePoint | null) => {
    setBusy(true)
    try {
      if (await onSave(value)) cancel()
      else setMessage('观看进度已变化，请重新选择未看完的已播集。')
    } catch {
      setMessage('没能保存续看位置，请重试。')
    } finally {
      setBusy(false)
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const seconds = parseResumeTime(time)
    if (seconds == null) {
      setMessage('请输入大于 0 的分:秒，例如 12:34；秒数应为两位。')
      return
    }
    void save({ episode: isMovie ? 1 : Number(episode), seconds })
  }

  return (
    <div className="resume-editor">
      {!editing && (
        <div className="resume-summary">
          {point && <span>{isMovie ? '正片' : `第 ${point.episode} 集`}看到 {formatResumeTime(point.seconds)}</span>}
          <button className="catchup-btn" onClick={start}>{point ? '编辑续看位置' : '记看到哪'}</button>
        </div>
      )}
      {editing && (
        <form onSubmit={submit} onKeyDown={(e) => {
          if (e.key === 'Escape' && !document.fullscreenElement && !busy) {
            e.preventDefault()
            cancel()
          }
        }}>
          {!isMovie && (
            <label>集号<input required type="number" min={first} max={last ?? undefined} value={episode} onChange={(e) => setEpisode(e.target.value)} /></label>
          )}
          <label>看到（分:秒）<input required type="text" placeholder="12:34" value={time} onChange={(e) => setTime(e.target.value)} /></label>
          <button className="catchup-btn" type="submit" disabled={busy}>保存</button>
          <button className="catchup-btn" type="button" onClick={cancel} disabled={busy}>取消</button>
          {point && <button className="catchup-btn" type="button" onClick={() => void save(null)} disabled={busy}>清除续看</button>}
          {message && <p className="resume-error" role="alert">{message}</p>}
        </form>
      )}
    </div>
  )
}
