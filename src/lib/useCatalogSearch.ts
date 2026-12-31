import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MediaHit } from '../../shared/media-discovery.mjs'
import type { Kind } from './discovery'
import { activeCatalog, canSearchInside, localMatches, searchInsideTitles } from './mediaCatalog'
import { queryIssue } from './mediaQuery'

type CatalogResult = { key: string; items: MediaHit[]; rejected: string[]; failed: boolean; available: boolean; authors: boolean; revision?: string }
type Inside = { key: string; status: 'running' | 'cancelled' | 'error' | 'done'; checked: number; total: number; message?: string }

export function useCatalogSearch(active: Kind[], term: string) {
  const [request, setRequest] = useState(0)
  const [result, setResult] = useState<CatalogResult>()
  const [inside, setInside] = useState<Inside>()
  const key = JSON.stringify([active, term, request])
  const task = useRef<AbortController | undefined>(undefined)
  const catalog = result?.key === key ? result : undefined
  const kind = active.length === 1 && active[0] !== 'anime' ? active[0] : undefined
  const eligible = !!(kind && catalog?.revision && !catalog.failed && !catalog.items.length && canSearchInside(kind, term))

  function abort() {
    task.current?.abort()
    task.current = undefined
  }
  useLayoutEffect(() => {
    setInside(undefined)
    setResult(undefined)
    return abort
  }, [key])
  useEffect(() => {
    if (queryIssue(term) || !active.some(k => k !== 'anime')) return
    let live = true
    const timer = setTimeout(async () => {
      const manifest = await activeCatalog().catch(() => null)
      if (!live) return
      const rejected = new Set<string>()
      const groups = await Promise.allSettled(active.map(k => k === 'anime' ? [] : localMatches(k, term, rejected)))
      const items = groups.flatMap(g => g.status === 'fulfilled' ? g.value : [])
      const failed = manifest === null || groups.some(g => g.status === 'rejected') || items.some(h => h.catalogRevision !== manifest?.revision)
      if (live) setResult({ key, rejected: failed ? [] : [...rejected], available: !!manifest, authors: !!manifest?.authors, revision: manifest?.revision, items: failed ? [] : items, failed })
    }, 150)
    return () => { live = false; clearTimeout(timer) }
  }, [key, active, term])

  async function start() {
    if (task.current || !eligible || !kind || !catalog?.revision) return
    const control = new AbortController()
    task.current = control
    const running = (checked: number, total: number) => {
      if (control === task.current) setInside({ key, status: 'running', checked, total })
    }
    running(0, 0)
    try {
      const items = await searchInsideTitles(kind, term, catalog.revision, control.signal, running)
      if (control !== task.current) return
      setResult({ ...catalog, items })
      setInside(old => old && { ...old, status: 'done' })
    } catch (error) {
      if (control !== task.current) return
      const message = error instanceof Error && error.message.startsWith('目录已变化') ? error.message : '本机目录暂不可用，可重新导入或手动收录。'
      setInside(old => old && { ...old, status: 'error', message })
    } finally {
      if (task.current === control) task.current = undefined
    }
  }
  function cancel() {
    abort()
    setInside(old => old && { ...old, status: 'cancelled' })
  }
  return { catalog, inside: inside?.key === key ? inside : undefined, eligible, start, cancel,
    refresh: () => setRequest(old => old + 1) }
}
