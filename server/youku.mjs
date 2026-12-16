const count = (value) => Number.isSafeInteger(value) && value > 0 ? value : null
const videoId = (value) => typeof value === 'string' && /^X[A-Za-z0-9+_-]+=*$/.test(value)

export function youkuVideoId(pathname) {
  return pathname.match(/^\/(?:v_show|video)\/id_(X[A-Za-z0-9+_-]+=*)(?:\.html)?\/?$/)?.[1] ?? null
}

export function parseYoukuShow(html, requestedVideoId) {
  const raw = html.match(/<script>\s*window\.__INITIAL_DATA__\s*=\s*([\s\S]*?)<\/script>/)?.[1]
  if (!raw) return null
  let data
  try { data = JSON.parse(raw.trim().replace(/;$/, '')) } catch { return null }
  const show = data?.pageMap?.extra
  if (!show?.showId || !requestedVideoId || show.videoId !== requestedVideoId) return null

  const aired = count(show.episodeLast)
  const announced = count(show.episodeTotal)
  const totalEps = aired != null && announced != null && announced < aired ? null : announced
  const airedEps = aired ?? (show.completed === true ? totalEps : null)
  const episodes = new Map()
  const alternateVideos = []
  for (const module of data.moduleList ?? []) {
    for (const component of module.components ?? []) {
      if (component.type !== 10013) continue
      for (const row of component.itemList ?? []) {
        const no = count(row.stage)
        if (row.action?.extra?.showId !== show.showId || row.episodeInfo?.isZp !== true ||
            !no || (airedEps != null && no > airedEps)) continue
        const title = String(row.title ?? '').trim().slice(0, 40)
        if (title || !episodes.has(no)) episodes.set(no, { no, title })
      }
      const current = component.series?.find((row) => row.current && row.showId === show.showId)
      if (videoId(current?.lastEpisodeVideoId)) alternateVideos.push(current.lastEpisodeVideoId)
      const first = component.itemList?.find((row) => row.stage === 1 && row.action?.extra?.showId === show.showId)
      if (videoId(first?.action?.value)) alternateVideos.push(first.action.value)
    }
  }
  return {
    showId: show.showId, title: show.showName || null, totalEps, airedEps,
    episodes: [...episodes.values()].sort((a, b) => a.no - b.no),
    alternateVideos: [...new Set(alternateVideos)].filter((id) => id !== requestedVideoId),
  }
}
