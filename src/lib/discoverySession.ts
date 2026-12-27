import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MediaHit, MediaSource } from '../../shared/media-discovery.mjs'
import { discoveryKinds, queryIssue, type Kind } from './discovery'
import { lookupKey, lookupPlan, lookupSource, type Lookup } from './discoverySearch'
import { localMatches } from './mediaCatalog'
import { mediaQuery } from './mediaQuery'
import type { DiscoveryProps } from './r7'

type Choices = Partial<Record<Kind, MediaSource[]>>
type Snapshot = { top?: number; anchor?: { bgmId: number; top: number }; text: string; tasks: Lookup[]; choices: Choices; page: number; filter: Kind | ''; submitted: boolean }
// 只留当前标签内的少数任务，不持久化搜索词、私人记录或正在进行的请求。
const sessions = new Map<string, Snapshot>()
const recent = new Map<string, string[]>()
const pause = (task: Lookup) => task.pending ? { ...task, pending: false, interrupted: true } : task
export function sessionKey({ category, query, mediaLab }: DiscoveryProps) {
  return JSON.stringify([mediaLab ? category : 'only-anime', query])
}

export function useDiscoverySearch(props: DiscoveryProps) {
  const { category, query, mediaLab } = props
  const id = sessionKey(props)
  const scope = mediaLab ? category : 'only-anime'
  const [snapshot] = useState(() => sessions.get(id))
  const [text, setText] = useState(snapshot?.text ?? query)
  const [filter, setFilter] = useState<Kind | ''>(snapshot?.filter ?? '')
  const [page, setPage] = useState(snapshot?.page ?? 1)
  const [choices, setChoices] = useState<Choices>(snapshot?.choices ?? {})
  const [tasks, setTasks] = useState<Lookup[]>(snapshot?.tasks ?? [])
  const [submitted, setSubmitted] = useState(snapshot?.submitted ?? false)
  const [history, setHistory] = useState(() => recent.get(scope) ?? [])
  const [error, setError] = useState('')
  const [catalog, setCatalog] = useState<{ term: string; items: MediaHit[]; failed: boolean }>()
  const term = text.trim()
  const author = mediaQuery('novel', term).author
  const kinds = useMemo(() => discoveryKinds(category, mediaLab), [category, mediaLab])
  const active = useMemo(() => kinds.filter(k => (!filter || k === filter) && (!author || k === 'novel' || k === 'manga')), [kinds, filter, author])
  const plan = active.flatMap(kind => lookupPlan(kind, choices[kind]))
  const pending = useRef(new Map<string, AbortController>())
  const busy = tasks.some(t => t.pending)
  function abort() {
    for (const task of pending.current.values()) task.abort()
    pending.current.clear()
  }
  const animeCard = (bgmId: number) => document.querySelector<HTMLElement>(`.dc-card[data-bgm-id="${bgmId}"]`)
  function markPreview(bgmId: number) {
    const current = sessions.get(id)
    const card = animeCard(bgmId)
    if (current && card) current.anchor = { bgmId, top: card.getBoundingClientRect().top }
  }
  useLayoutEffect(() => {
    if (snapshot?.top !== undefined) window.scrollTo({ top: snapshot.top, behavior: 'instant' })
    // 新收藏会在候选列表上方插入本机命中。等外层恢复页面滚动后，按原卡而非旧 scrollY 对齐。
    const anchor = snapshot?.anchor
    const frame = anchor && requestAnimationFrame(() => {
      const card = animeCard(anchor.bgmId)
      if (card) window.scrollBy({ top: card.getBoundingClientRect().top - anchor.top, behavior: 'instant' })
    })
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      const last = sessions.get(id)
      if (last) last.top = window.scrollY
      abort()
    }
  }, [id, snapshot])
  useLayoutEffect(() => {
    sessions.delete(id)
    sessions.set(id, { text, filter, page, choices, submitted, tasks: tasks.map(pause) })
    if (sessions.size > 8) sessions.delete(sessions.keys().next().value!)
  }, [id, text, filter, page, choices, submitted, tasks])
  useEffect(() => {
    if (queryIssue(term) || !active.some(k => k !== 'anime')) return
    let live = true
    const timer = setTimeout(async () => {
      const groups = await Promise.allSettled(active.map(k => k === 'anime' ? [] : localMatches(k, term)))
      if (live) setCatalog({ term, items: groups.flatMap(g => g.status === 'fulfilled' ? g.value : []),
        failed: groups.some(g => g.status === 'rejected') })
    }, 150)
    return () => { live = false; clearTimeout(timer) }
  }, [active, term])
  function clear() {
    abort()
    setError('')
    setTasks([])
    setPage(1)
    setSubmitted(false)
  }
  function remember(list: string[]) {
    recent.set(scope, list)
    setHistory(list)
  }
  function run(task: Lookup) {
    const key = lookupKey(task)
    if (pending.current.has(key)) return
    const ctrl = new AbortController()
    pending.current.set(key, ctrl)
    void lookupSource(task, term, ctrl.signal).then(result => {
      if (pending.current.get(key) !== ctrl) return
      pending.current.delete(key)
      setTasks(old => old.map(t => lookupKey(t) === key ? result ?? pause(t) : t))
    })
  }
  function retry(task: Lookup) {
    if (!submitted || task.pending || !active.includes(task.kind) || queryIssue(term)) return
    const key = lookupKey(task)
    setTasks(old => [...old.filter(t => lookupKey(t) !== key), { ...task, pending: true }])
    run(task)
  }
  function submit() {
    if (pending.current.size) return
    const message = queryIssue(term) || (!active.length ? '当前范围不支持作者限定，请只输入标题或年份。' : !plan.length ? '请选择至少一个来源。' : '')
    setError(message)
    if (message) return
    remember([term, ...history.filter(t => t !== term)].slice(0, 6))
    setPage(1)
    setSubmitted(true)
    setTasks(plan.map(t => ({ ...t, pending: true })))
    plan.forEach(run)
  }
  function toggle(kind: Kind, source: MediaSource) {
    clear()
    const current = plan.filter(t => t.kind === kind).map(t => t.source)
    setChoices({ ...choices, [kind]: current.includes(source) ? current.filter(s => s !== source) : [...current, source] })
  }
  function narrow(kind: Kind | '') {
    if (filter === kind) return
    setError('')
    setFilter(kind)
    setPage(1)
    if (!kind) return
    for (const task of tasks) {
      if (!task.pending || task.kind === kind) continue
      const key = lookupKey(task)
      pending.current.get(key)?.abort()
      pending.current.delete(key)
    }
    setTasks(list => list.map(t => t.kind === kind ? t : pause(t)))
  }
  return { kinds, active, text, term, error, plan, busy, tasks, page, history, filter, submitted, setPage, markPreview,
    submit, retry, toggle, clearHistory: () => remember([]), catalog: catalog?.term === term ? catalog : undefined,
    edit: (next: string) => { clear(); setText(next) }, narrow,
    stop: () => { abort(); setTasks(list => list.map(pause)) } }
}
