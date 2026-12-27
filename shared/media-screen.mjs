import { wikidataIdentity } from './media-wikidata.mjs'

// 只用公开的作品、季度、正片三层关系。资料页 DOM 中的 /ss 链接也可能全部来自相关推荐。
const types = { movie: [2, '电影'], series: [5, '电视剧'], documentary: [3, '纪录片'], variety: [7, '综艺'] }
const positive = n => Number.isSafeInteger(n) && n > 0
const key = name => typeof name === 'string' && name.normalize('NFKC').toLowerCase().replace(/[\s·・:：!！?？,，。—_-]/gu, '')
const matches = (hit, name) => key(name) && [hit.title, hit.originalTitle, ...(hit.aliases ?? [])].some(t => key(t) === key(name))
function singleMediaId(claims) {
  const ids = new Set((claims.P5733 ?? []).filter(c => ['preferred','normal'].includes(c?.rank) && c.mainsnak?.property === 'P5733' &&
    c.mainsnak.snaktype === 'value' && !c.qualifiers?.P582 && !c.qualifiers?.P518 && !c.qualifiers?.P1545).map(c => c.mainsnak.datavalue?.value))
  const [value] = ids
  if (ids.size === 1 && typeof value === 'string' && /^md[1-9]\d{0,11}$/.test(value)) return value.slice(2)
}
export async function screenPages(items, claims, getJson, resolveSeason) {
  if (claims?.success !== 1 || claims.error || !claims.entities) throw Error('无法核对平台资料')
  const rows = [], counts = new Map()
  for (const item of items) {
    const entity = claims.entities[item.sourceId]
    const identity = entity?.id === item.sourceId && entity.claims && entity.missing == null
      ? wikidataIdentity(item.kind, entity) : 'unknown'
    if (identity === 'conflict') continue
    const id = identity === 'confirmed' && types[item.kind] ? singleMediaId(entity.claims) : undefined
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    rows.push({ item, id })
  }
  // 一个查询至多核对一组；多个不同条目声称同一平台作品时不推荐。
  const unique = row => counts.get(row.id) === 1
  const safe = rows.map(row => unique(row) ? { ...row.item, biliMediaId: row.id } : row.item)
  const index = rows.findIndex(unique)
  if (!resolveSeason || index < 0) return safe
  const hit = safe[index]
  const [type, name] = types[hit.kind]
  const review = await getJson('https://api.bilibili.com/pgc/review/user?media_id=' + hit.biliMediaId)
  const m = review?.result?.media
  if (review.code !== 0 || !m) throw Error('未返回作品资料')
  if (m.type !== type || m.type_name !== name || m.media_id !== Number(hit.biliMediaId) || !matches(hit, m.title)) {
    safe[index] = rows[index].item
    return safe
  }
  const id = m.season_id
  if (!positive(id) || !positive(m.new_ep?.id)) return safe
  const detail = await getJson('https://api.bilibili.com/pgc/view/web/season?season_id=' + id)
  const s = detail?.result
  if (detail.code !== 0 || !s) throw Error('未返回季度资料')
  if (s.season_id !== id || s.media_id !== m.media_id || s.type !== type || !matches(hit, s.title) ||
      s.positive?.title !== '正片' || s.publish?.is_started !== 1 || !Array.isArray(s.episodes)) return safe
  const eps = s.episodes.filter(ep => ep?.id === m.new_ep.id)
  if (eps.length !== 1 || !positive(eps[0].cid) || !positive(eps[0].pub_time) || eps[0].pub_time * 1000 > Date.now() ||
      /预告|花絮|先导|番外|特别篇|试看|预约|\bPV\b/i.test([eps[0].badge,eps[0].title,eps[0].long_title].join(' '))) return safe
  return safe.map(h => h === hit ? { ...h, biliSeasonId: String(id) } : h)
}
