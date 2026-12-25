const STANDALONE_TITLE =
  /番外|外传|外傳|剧场版|劇場版|OVA|OAD|特别篇|特別篇|特典|前传|前傳|总集篇|總集篇|院线电影|劇場|映画|\bSP\d*\b/i
const STRONG_STANDALONE_TAGS = new Set([
  '番外', '番外篇', '外传', '外傳', '剧场版', '劇場版', '特别篇', '特別篇',
  '特典', '前传', '前傳', '总集篇', '總集篇', '院线电影',
])
const STANDALONE_SOURCE_TYPE = /^(?:OVA|OAD|SP)\s*\d*$/i
const MOVIE_SOURCE_TYPE = /^(?:电影|電影|动画电影|動畫電影|剧场版|劇場版|movie)$/i
const MAIN_SOURCE_TYPE = /^(?:TV|WEB|ONA|TV动画|TV動畫|电视剧|電視劇|电视动画|電視動畫)$/i

export function isStandalone(title, tags = [], sourceTypeLabel = null) {
  if (STANDALONE_TITLE.test(title ?? '')) return true

  const type = typeof sourceTypeLabel === 'string' ? sourceTypeLabel.normalize('NFKC').trim() : ''
  if (STANDALONE_SOURCE_TYPE.test(type) || MOVIE_SOURCE_TYPE.test(type)) return true
  if (MAIN_SOURCE_TYPE.test(type)) return false

  return (Array.isArray(tags) ? tags : []).some((tag) =>
    typeof tag === 'string' && STRONG_STANDALONE_TAGS.has(tag.normalize('NFKC').trim()))
}

function biliSourceTypeLabel(label) {
  if (typeof label !== 'string') return null
  const value = label.normalize('NFKC').trim()
  if (/^(?:TV|WEB|ONA|OVA|OAD|SP)\s*\d*$/i.test(value)) return value.toUpperCase().replace(/\s+/g, '')
  if (MOVIE_SOURCE_TYPE.test(value) || /院线电影|院線電影/.test(value)) return value
  return null
}

export function biliSeasonMetadata(result, seasonId) {
  const season = Array.isArray(result?.seasons)
    ? result.seasons.find((entry) => Number(entry?.season_id) === Number(seasonId))
    : null
  const sourceTypeLabel = biliSourceTypeLabel(season?.season_title) ??
    (Number(result?.show_season_type) === 2 ? '剧场版' : null)
  const seriesTitle = String(result?.series?.series_title || result?.title || '').trim()
  const title = String(result?.title || season?.season_title || '').trim()
  return {
    ...(seriesTitle ? { seriesTitle } : {}),
    sourceTypeLabel,
    standalone: isStandalone(title, [], sourceTypeLabel),
  }
}
