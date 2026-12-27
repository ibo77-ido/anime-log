const count = (value) => Number.isSafeInteger(value) && value > 0 ? value : null
const videoId = (value) => typeof value === 'string' && /^X[A-Za-z0-9+_-]+=*$/.test(value)

export function youkuVideoId(pathname) {
  return pathname.match(/^\/(?:v_show|video)\/id_(X[A-Za-z0-9+_-]+=*)(?:\.html)?\/?$/)?.[1] ?? null
}

export function parseYoukuShow(html, requestedVideoId, now = Date.now()) {
  const raw = html.match(/<script>\s*window\.__INITIAL_DATA__\s*=\s*([\s\S]*?)<\/script>/)?.[1]
  if (!raw) return null
  let data
  try { data = JSON.parse(raw.trim().replace(/;$/, '')) } catch { return null }
  const show = data?.pageMap?.extra
  if (!show?.showId || !requestedVideoId || show.videoId !== requestedVideoId) return null

  const announced = count(show.episodeTotal)
  // episodeLast 可能只走到普通会员档。当前正片自己的上线时间能确认「提前看」也已上线。
  const publishAt = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(show.videoPublishTime ?? '')
    ? Date.parse(`${show.videoPublishTime.replace(' ', 'T')}+08:00`) : NaN
  // isNewReservation 也会出现在已上线的 SVIP 页；用正片及其流规格确认不是预约占位。
  const playable = Number(show.duration) > 0 && Array.isArray(show.streamTypes) && show.streamTypes.some(Boolean)
  const publishedStage = show.videoType === '正片' && playable && publishAt <= now ? count(show.showVideoStage) : null
  const reportedAired = count(show.episodeLast) ?? (show.completed === true ? announced : null)
  const airedEps = Math.max(publishedStage ?? 0, reportedAired ?? 0) || null
  const totalEps = announced != null && airedEps > announced ? null : announced
  const episodes = new Map()
  const pendingEpisodes = new Map()
  const alternateVideos = []
  for (const module of data.moduleList ?? []) {
    for (const component of module.components ?? []) {
      if (component.type !== 10013) continue
      for (const row of component.itemList ?? []) {
        const no = count(row.stage)
        if (row.action?.extra?.showId !== show.showId || row.episodeInfo?.isZp !== true || !no) continue
        const title = String(row.title ?? '').trim().slice(0, 40)
        if (airedEps != null && no <= airedEps) {
          if (title || !episodes.has(no)) episodes.set(no, { no, title })
        } else if (row.action?.type === 'JUMP_TO_VIDEO' && videoId(row.action.value) && row.action.value !== requestedVideoId) {
          // 目录可以提前挂出正片入口，必须再核对播放页，不能直接按最大集号算。
          if (title || !pendingEpisodes.has(no)) pendingEpisodes.set(no, { no, title, videoId: row.action.value })
        }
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
    pendingEpisodes: [...pendingEpisodes.values()].sort((a, b) => b.no - a.no),
    alternateVideos: [...new Set(alternateVideos)].filter((id) => id !== requestedVideoId),
  }
}

export async function completeYoukuShow(main, load) {
  const { pendingEpisodes, alternateVideos, ...out } = main
  const candidates = new Set(pendingEpisodes.slice(0, 2).map((ep) => ep.videoId))
  if (out.airedEps > out.episodes.length) for (const id of alternateVideos) candidates.add(id)
  const pages = (await Promise.all([...candidates].map(load))).filter((page) => page?.showId === out.showId)

  const airedEps = Math.max(out.airedEps ?? 0, ...pages.map((page) => page.airedEps ?? 0)) || null
  const episodes = new Map()
  for (const page of [main, ...pages]) {
    for (const { no, title } of [...page.episodes, ...page.pendingEpisodes]) {
      if (no <= airedEps && !episodes.get(no)?.title) episodes.set(no, { no, title })
    }
  }
  return {
    ...out, airedEps, totalEps: out.totalEps != null && airedEps > out.totalEps ? null : out.totalEps,
    episodes: [...episodes.values()].sort((a, b) => a.no - b.no),
  }
}
