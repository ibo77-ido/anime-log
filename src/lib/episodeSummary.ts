import type { EpisodeMeta } from '@/types'

export function summarizeEpisodes(episodes?: EpisodeMeta[] | null) {
  const byNo = new Map<number, EpisodeMeta>()
  for (const ep of episodes ?? []) {
    if (!Number.isFinite(ep.no) || ep.no <= 0) continue
    if (ep.title?.trim() || !byNo.has(ep.no)) byNo.set(ep.no, ep)
  }
  const ordered = [...byNo.values()].sort((a, b) => a.no - b.no)
  return {
    count: ordered.length,
    named: ordered.filter((ep) => ep.title?.trim()).length,
    first: ordered[0],
    last: ordered.at(-1),
  }
}
