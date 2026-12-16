export function createRequestShare() {
  const pending = new Map()

  return async (key, signal, load) => {
    if (signal?.aborted) return null
    let active = pending.get(key)
    if (!active) {
      const controller = new AbortController()
      const request = Promise.resolve().then(() =>
        controller.signal.aborted ? null : load(controller.signal)
      ).finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key)
      })
      active = { controller, request, waiters: 0 }
      pending.set(key, active)
    }

    // 调用方各自取消，只有最后一个等待者离开才终止底层请求。
    active.waiters++
    const stop = signal && Promise.withResolvers()
    const abort = () => stop.resolve(null)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      return await (stop ? Promise.race([active.request, stop.promise]) : active.request)
    } finally {
      signal?.removeEventListener('abort', abort)
      if (--active.waiters === 0 && pending.get(key) === active) {
        pending.delete(key)
        active.controller.abort()
      }
    }
  }
}
