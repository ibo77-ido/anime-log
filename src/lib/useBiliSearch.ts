import { useEffect, useMemo, useState } from 'react'
import { searchSource, type SearchOutcome } from '@/lib/query'
import { coolingLeft, markSourceOk, type SourceKey } from '@/lib/sourceHealth'

const delays: Record<SourceKey, number> = { bili: 400, bgm: 300, iqiyi: 220, tencent: 250 }
const empty: SearchOutcome = { items: [], usedQuery: '', error: null }

export function useBiliSearch(keyword: string, source: SourceKey = 'bili') {
  const [nonce, setNonce] = useState(0)
  const term = keyword.trim()
  const request = useMemo(() => ({ term, source, nonce }), [term, source, nonce])
  const [result, setResult] = useState<{ request: typeof request; outcome: SearchOutcome; done: boolean }>()
  const cooldown = term ? coolingLeft(source) : 0

  useEffect(() => {
    if (!request.term) return
    const controller = new AbortController()
    let timer: number
    const run = async () => {
      setResult(undefined)
      const outcome = await searchSource(request.source, request.term, controller.signal, {
        onPartial(outcome) {
          if (!controller.signal.aborted) setResult({ request, outcome, done: false })
        },
      })
      if (controller.signal.aborted) return
      setResult({ request, outcome, done: true })
      const cooldown = coolingLeft(request.source)
      if (cooldown) timer = window.setTimeout(run, cooldown)
    }
    timer = window.setTimeout(run, Math.max(delays[request.source], coolingLeft(request.source)))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [request])

  const current = result?.request === request ? result : undefined
  return {
    ...(current?.outcome ?? empty),
    loading: !!term && !current?.done && !cooldown,
    cooldown,
    retry() {
      markSourceOk(source)
      setNonce((n) => n + 1)
    },
  }
}
