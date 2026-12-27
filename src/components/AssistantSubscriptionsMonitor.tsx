import { useEffect, useMemo, useRef } from 'react'
import { getSyncState, onSyncChange, syncReady } from '@/lib/sync'
import { isBroadcast } from '@/lib/assistantBriefingEvents'
import { briefingState, changeBriefing, useBriefing } from '@/lib/assistantBriefingStore'
import { collectBroadcasts, deliverBroadcasts, deviceEvents, selectedRows } from '@/lib/assistantBriefingSources'
import { reconcileBriefing, type BriefingState } from '@/lib/assistantBriefing'
import type { SeasonRow } from '@/types'

const permissions = (s: BriefingState) => s.paused ? '' : JSON.stringify(s.rules.filter(r => r.enabled))
const visible = () => document.visibilityState !== 'hidden'
const refresh = 'anime-log:check-briefing'
export const checkNow = () => window.dispatchEvent(new Event(refresh))

/** App 常驻；没有后台、系统通知或模型调用。只有前台打开、恢复、改订阅和手动检查才读取平台。 */
export function AssistantSubscriptionsMonitor({ rows }: { rows: SeasonRow[] }) {
  const state = useBriefing()
  const active = !state.paused && state.rules.some(r => r.enabled)
  const auth = active ? permissions(state) : ''
  const latest = useRef(rows)
  latest.current = rows
  // 进度与最近观看时间不作为网络检查的依赖。
  const identity = useMemo(() => {
    if (!auth || !state.rules.some(r => r.enabled && r.kinds.some(isBroadcast))) return ''
    return JSON.stringify(selectedRows(state, rows).map(({ season: s }) => [s.id, s.source, s.sourceId, s.biliSeasonId,
      s.pageUrl, s.sourceLinks?.map(link => [link.key, link.start, link.end])]))
  }, [rows, auth])

  useEffect(() => {
    if (!active) return
    const sync = () => {
      if (visible()) changeBriefing(s => deviceEvents(s, rows, Date.now(), getSyncState(), syncReady()))
    }
    return onSyncChange(sync)
  }, [rows, auth, state.backupAt, state.quiet?.from, state.quiet?.to])

  useEffect(() => {
    if (!active) return
    let request: AbortController | undefined
    const check = () => {
      request?.abort()
      if (!visible() || permissions(briefingState()) !== auth) return
      const now = Date.now()
      changeBriefing(s => deviceEvents(s, latest.current, now, getSyncState(), syncReady()))
      if (!identity || identity === '[]') return
      request = new AbortController()
      const { signal } = request
      const snapshot = briefingState()
      void collectBroadcasts(snapshot, latest.current, now, signal).then(({ events, limited, slots }) => {
        if (!signal.aborted && visible()) changeBriefing(s => permissions(s) !== auth ? s :
          deliverBroadcasts({ ...s, slots }, latest.current, events, Date.now(), limited))
      }).catch(() => {
        if (!signal.aborted) changeBriefing(s => permissions(s) !== auth ? s : { ...s, limited: true })
      })
    }
    // 首次挂载延后一轮，避免 StrictMode 重挂载发出重复请求。
    const start = window.setTimeout(check, 0)
    const pageShow = (event: PageTransitionEvent) => { if (event.persisted) check() }
    window.addEventListener(refresh, check)
    window.addEventListener('pageshow', pageShow)
    document.addEventListener('visibilitychange', check)
    // 前台仅释放本机队列；绝不定时联网或从观看行为派生消息。
    const timer = window.setInterval(() => {
      if (visible()) changeBriefing(s => reconcileBriefing(s, latest.current, [], Date.now()))
    }, 30_000)
    return () => {
      request?.abort()
      window.clearTimeout(start)
      window.clearInterval(timer)
      window.removeEventListener(refresh, check)
      window.removeEventListener('pageshow', pageShow)
      document.removeEventListener('visibilitychange', check)
    }
  }, [auth, identity])
  return null
}
