const beijingDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const beijingTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const positiveId = (value) => Number.isSafeInteger(value) && value > 0
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const timestamp = (value) => positiveId(value) && value < 4_102_444_800 ? value * 1000 : null

export function parseBiliTimeline(payload) {
  if (payload?.code !== 0 || !Array.isArray(payload.result)) throw new Error('B 站国创排期未返回有效数据')
  const dates = new Set()
  const items = new Map()
  for (const day of payload.result) {
    const midnight = timestamp(day?.date_ts)
    if (midnight === null || !Array.isArray(day.episodes)) continue
    const date = beijingDay.format(midnight)
    dates.add(date)
    for (const entry of day.episodes) {
      const title = text(entry?.title, 160)
      if (!title || !positiveId(entry.season_id)) continue
      const delayed = Number(entry.delay) > 0
      const published = !delayed && Number(entry.published) === 1
      const at = timestamp(entry.pub_ts)
      const episode = text(entry.pub_index, 80)
      const episodeId = positiveId(entry.episode_id) ? entry.episode_id : null
      const key = `${entry.season_id}:${date}:${episodeId ?? episode}:${at ?? ''}`
      const cover = [entry.cover, entry.square_cover].map((value) => text(value, 2048))
        .find((value) => /^(?:https?:)?\/\/i\d+\.hdslb\.com\/bfs\//i.test(value))
        ?.replace(/^(?:https?:)?\/\//i, 'https://') ?? null
      items.set(key, { key, seasonId: entry.season_id, episodeId, title, date,
        at, time: at !== null ? beijingTime.format(at) : null, episode, delayed, published,
        delayReason: delayed ? text(entry.delay_reason, 300) : '', cover })
    }
  }
  if (!dates.size) throw new Error('B 站国创排期没有有效日期')
  return { dates: [...dates].sort(), items: [...items.values()] }
}

export async function fetchBiliTimeline(signal, request = fetch) {
  const response = await request('https://api.bilibili.com/pgc/web/timeline?types=4&before=6&after=7', {
    headers: { Referer: 'https://www.bilibili.com/guochuang/', 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  })
  if (!response.ok) throw new Error(`B 站返回 HTTP ${response.status}`)
  return parseBiliTimeline(await response.json())
}
