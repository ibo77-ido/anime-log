/** 只按当前排序和筛选后的行取范围，两端都包含。 */
export function addSelectionRange(picked: Set<string>, ids: readonly string[], anchor: string | null, target: string): Set<string> {
  const end = ids.indexOf(target)
  if (end < 0) return picked
  const start = anchor == null ? -1 : ids.indexOf(anchor)
  const from = start < 0 ? end : start
  const range = ids.slice(Math.min(from, end), Math.max(from, end) + 1)
  return range.every((id) => picked.has(id)) ? picked : new Set([...picked, ...range])
}
