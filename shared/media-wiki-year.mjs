// 仅取整部作品的无条件声明。地区、版本、分集、重播等限定都不能证明首次年份。
function wholeWorkSnak(claim, property) {
  const snak = claim?.mainsnak
  if (!['normal', 'preferred'].includes(claim?.rank) || snak?.property !== property || snak.snaktype !== 'value') return
  if (claim.type !== undefined && claim.type !== 'statement') return
  const qualifiers = claim.qualifiers
  if (qualifiers !== undefined && (!qualifiers || typeof qualifiers !== 'object' || Object.keys(qualifiers).length)) return
  if (claim['qualifiers-order']?.length) return
  return snak
}

// 媒介已由调用方核对；只有纪录片需要按实例类型区分发行和首播。
function dateProperties(kind, claims) {
  if (kind === 'movie' || kind === 'novel') return ['P577']
  if (kind === 'series' || kind === 'variety') return ['P580']
  if (kind === 'manga') return ['P577', 'P580']
  if (kind !== 'documentary' || !Array.isArray(claims.P31)) return []

  const types = claims.P31.map(c => wholeWorkSnak(c, 'P31')?.datavalue?.value?.id)
  const film = types.some(id => ['Q11424', 'Q202866', 'Q20650540', 'Q506240', 'Q24862'].includes(id))
  const tv = types.some(id => ['Q5398426', 'Q15416', 'Q7603925'].includes(id))
  if (film && tv) return []
  if (tv) return ['P580']
  return film || types.includes('Q93204') ? ['P577'] : []
}

function statementYear(snak) {
  if (snak?.datatype !== 'time' || (snak.datavalue?.type !== undefined && snak.datavalue.type !== 'time')) return
  const value = snak.datavalue?.value
  if (typeof value?.time !== 'string') return
  const { time, precision, before = 0, after = 0, timezone = 0, calendarmodel } = value
  if (!Number.isInteger(precision) || precision < 9 || precision > 14 || before !== 0 || after !== 0 || timezone !== 0) return
  if (calendarmodel !== undefined && (typeof calendarmodel !== 'string' || !/^https?:\/\/www\.wikidata\.org\/entity\/Q1985727$/.test(calendarmodel))) return

  // 与本地版本筛选的年份范围一致。零月、零日只允许作为精度不足的占位符。
  const match = /^\+((?:1\d|20)\d{2})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)Z$/.exec(time)
  if (!match) return
  const [, year, mm, dd, hour, minute, second] = match
  if ((precision < 12 && hour !== '00') || (precision < 13 && minute !== '00') || (precision < 14 && second !== '00')) return
  const month = Number(mm), day = Number(dd)
  if (!month) return precision === 9 && !day ? year : undefined
  if (month > 12 || (!day && precision >= 11)) return
  if (day > new Date(Date.UTC(Number(year), month, 0)).getUTCDate()) return
  return year
}

export function withWikiYear(hit, entity) {
  const id = hit?.sourceId
  if (typeof id !== 'string' || !/^Q[1-9]\d{0,18}$/.test(id) || entity?.id !== id ||
    entity.missing != null || entity.invalid != null || !entity.claims) return hit
  if ((hit.source !== undefined && !['wikidata', 'wikipedia'].includes(hit.source)) ||
    (hit.sourceType !== undefined && hit.sourceType !== 'item') || (entity.type !== undefined && entity.type !== 'item')) return hit

  const years = new Set()
  for (const property of dateProperties(hit.kind, entity.claims)) {
    const statements = entity.claims[property]
    if (!Array.isArray(statements)) continue
    for (const claim of statements) {
      const year = statementYear(wholeWorkSnak(claim, property))
      if (year) years.add(year)
    }
  }
  if (!years.size) return hit
  // 不按顺序或优先级猜年份；有反证时旧年份也不能再命中版本筛选。
  const [candidate] = years
  const year = years.size === 1 && (!hit.year || hit.year === candidate) ? candidate : ''
  return hit.year === year ? hit : { ...hit, year }
}
