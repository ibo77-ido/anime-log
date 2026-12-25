export function bangumiEpisodeOffset(rows) {
  const first = rows.reduce((min, row) => {
    const number = Number(row.sort ?? row.ep)
    return Number.isFinite(number) && number > 0 && number < min ? number : min
  }, Infinity)
  return Number.isFinite(first) ? first - 1 : null
}

// The first valid row might not be the first episode (a bad upstream record may have been skipped).
export function bangumiResearchOffset(firstPage, matchingFirst, matchingPage) {
  const hints = new Set([...matchingFirst, ...matchingPage].flatMap(({ sort, ep }) => {
    const n = sort - ep
    return Number.isFinite(ep) && ep > 0 && Number.isInteger(n) && n >= 0 ? [n] : []
  }))
  if (hints.size > 1) return null
  const guessed = bangumiEpisodeOffset(matchingFirst)
  const completeStart = firstPage.length > 0 && matchingFirst.includes(firstPage[0])
  const [hint] = hints
  if (hint !== undefined) {
    // A record claiming later-than-first at the head can be a truncated list. Use consistent explicit ep.
    if (completeStart && hint === 0 && guessed > 0) return null
    return guessed !== null && hint <= guessed ? hint : null
  }
  return completeStart ? guessed : null
}
