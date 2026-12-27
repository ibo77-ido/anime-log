// B 站主选集也可能同时挂出「第 4 集预告」和同号正片，先区分类型再按集号合并。
export function readBiliEpisodes(result, now = Date.now()) {
  const byNumber = new Map()
  for (const e of Array.isArray(result.episodes) ? result.episodes : []) {
    if (!e || (e.section_type != null && Number(e.section_type) !== 0) || /预告|PV|花絮|预约|试看/i.test(e.badge ?? '')) continue
    const no = Number(e.title ?? e.index)
    if (!Number.isSafeInteger(no) || no <= 0) continue
    const at = Number(e.pub_time) * 1000
    const publishedAt = Number.isSafeInteger(at) && at > 0 ? at : null
    const aired = publishedAt != null ? publishedAt <= now : Number(e.section_type) === 0 && [2, 13].includes(Number(e.status))
    const title = String(e.long_title || e.share_copy || '').slice(0, 40)
    const saved = byNumber.get(no)
    if (!saved || (aired && !saved.aired) || (aired === saved.aired && title && !saved.episode.title)) {
      byNumber.set(no, { aired, episode: { no, title, ...(publishedAt != null && { publishedAt }) } })
    }
  }
  const ordered = [...byNumber.values()].sort((a, b) => a.episode.no - b.episode.no)
  const airedEps = ordered.findLast((row) => row.aired)?.episode.no ?? null
  const announced = Number(result.total)
  const total = Number.isSafeInteger(announced) && announced > 0 ? announced : null
  const finished = Number(result.publish?.is_finish) === 1
  const totalEps = finished ? Math.max(total ?? 0, airedEps ?? 0) || null
    : airedEps != null && total > airedEps ? total : null
  return { episodes: ordered.map((row) => row.episode), airedEps, totalEps, finished }
}
