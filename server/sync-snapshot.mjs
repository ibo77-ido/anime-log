import { checkedShelf } from '../shared/media-shelf.mjs'

// 与本机导入共用白名单。服务器不接受被规范化时丢弃的额外字段（含嵌套私人书签）。
export function validMediaShelf(value) {
  if (!Array.isArray(value)) return false
  try {
    const rows = checkedShelf(value)
    const sameFields = (a, b) => Object.keys(a).every(key => Object.hasOwn(b, key))
    return rows.every((row, i) => {
      const raw = value[i]
      return sameFields(raw, row) && sameFields(raw.position, row.position) &&
        raw.links.every((link, j) => sameFields(link, row.links[j]))
    })
  } catch { return false }
}

function recordAt(x) {
  return Math.max(Number(x?.updatedAt ?? x?.at ?? 0) || 0, Number(x?.originAt) || 0, Number(x?.resumeAt) || 0,
    Number(x?.airingWeekdayAt) || 0, Number(x?.progressAt) || 0, Number(x?.linksAt) || 0,
    Number(x?.deletedAt) || 0, Number(x?.restoredAt) || 0)
}

export function sliceSince(data, since) {
  const keep = arr => (Array.isArray(arr) ? arr.filter(row => recordAt(row) > since) : [])
  const journal = data?.journal && Object.fromEntries(Object.entries(data.journal).map(([key, rows]) => [key,keep(rows)]))
  return { ...data, ...(journal && { journal }), works: keep(data?.works), seasons: keep(data?.seasons), logs: keep(data?.logs),
    graves: keep(data?.graves), mediaShelf: keep(data?.mediaShelf) }
}
