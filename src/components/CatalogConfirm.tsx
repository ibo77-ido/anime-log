import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { confirmCatalogNovel, type Version } from '@/lib/discovery'
import { quickIssue, verifyCatalogSelection } from '@/lib/mediaIdentity'
import type { ShelfRecord } from '@/lib/mediaShelf'
import { readPref, writePref } from '@/lib/prefs'
import type { MediaHit } from '../../shared/media-discovery.mjs'

const preference = 'anime-log:r8:confirm-novel'
const enabled = () => readPref<'on' | 'off'>(preference, 'off', ['on', 'off']) === 'on'
export function useCatalogTrial() {
  const [trial, setTrial] = useState(enabled)
  useEffect(() => {
    function changed(event: StorageEvent) { if (!event.key || event.key === preference) setTrial(enabled()) }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [])
  return { trial, changeTrial: (value: boolean) => {
    writePref(preference, value ? 'on' : 'off')
    setTrial(value)
  } }
}

export type Confirmation = { term: string; localOnly: boolean; onSaved: (version: Version) => void; refresh: () => void }
const failure = (error: unknown) => error instanceof Error && /请|离线|目录/.test(error.message) ? error.message : '无法核实原条目，请刷新目录或普通核对。'

export default function CatalogConfirm({ hit, shelf, action }: { hit: MediaHit; shelf: ShelfRecord[]; action: Confirmation }) {
  const reason = !action.localOnly ? '仅限单独查找本机小说。' : !navigator.locks ? '当前浏览器不支持跨窗口核对。' : quickIssue(hit, action.term, shelf)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const lock = useRef<AbortController | undefined>(undefined)
  // 组件以批次、原词和条目编号为 key；更换卡片或收起试用入口即撤销在途确认。
  useLayoutEffect(() => () => { lock.current?.abort() }, [reason, hit])
  useEffect(() => {
    setReady(false)
    setError('')
    if (reason) return
    let live = true
    void verifyCatalogSelection(hit, true).then(() => {
      if (live) setReady(true)
    }, err => { if (live) setError(failure(err)) })
    return () => { live = false }
  }, [reason, hit])
  async function collect() {
    if (!ready || reason || lock.current) return
    const controller = new AbortController()
    lock.current = controller
    setBusy(true)
    try {
      const saved = await confirmCatalogNovel(hit, { term: action.term, signal: controller.signal, online: () => navigator.onLine !== false })
      if (!controller.signal.aborted) action.onSaved(saved)
    } catch (err) {
      if (!controller.signal.aborted) setError(failure(err))
    } finally {
      lock.current = undefined
      setBusy(false)
    }
  }
  if (reason) return <small className="dc-note">{reason}请使用普通核对。</small>
  if (error) return <div className="dc-quick"><span role="alert">{error}</span>
    <button type="button" onClick={action.refresh}>刷新本机目录</button></div>
  if (!ready) return <small role="status">正在核对本机编号和同名版本…</small>
  return <div className="dc-quick">
    <small>只收藏当前版本，不记进度。</small>
    <button type="button" disabled={busy} onClick={() => void collect()}>{busy ? '正在核对…' : '确认收藏此版'}</button>
  </div>
}
