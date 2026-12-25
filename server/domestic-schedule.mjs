const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const dateText = /^(\d{4})-?(\d{2})-?(\d{2})$/
const weekdays = new Map(['Mon', 'Tues', 'Wed', 'Thur', 'Fri', 'Sat', 'Sun'].map((text, index) => [`jmd_${text}`, index + 1]))
const titleText = (value) => typeof value === 'string' ? value.trim().slice(0, 180) : ''
const compactTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null
const positive = (value) => /^\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value)) && Number(value) > 0
const https = (value) => /^(?:https?:)?\/\/[\w.-]+\//i.test(value ?? '') ? value.replace(/^(?:https?:)?\/\//i, 'https://') : null

function dateOf(value) {
  const parts = dateText.exec(value ?? '')
  if (!parts) return null
  const ymd = parts.slice(1).join('-')
  const stamp = new Date(`${ymd}T00:00:00Z`)
  return Number.isFinite(+stamp) && stamp.toISOString().startsWith(ymd) ? ymd : null
}

function aroundDate(today, label) {
  const [, month, day] = /^(\d{1,2})[.月](\d{1,2})日?$/.exec(label ?? '') ?? []
  if (!day) return null
  const year = Number(today.slice(0, 4))
  const current = Date.parse(today)
  return [year - 1, year, year + 1].map((y) => dateOf(`${y}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`))
    .filter(Boolean).sort((a, b) => Math.abs(Date.parse(a) - current) - Math.abs(Date.parse(b) - current))[0] ?? null
}

export function parseIqiyiSchedule(json) {
  const tabs = json?.items?.find((item) => item.title === '追番表')?.video
  if (json?.code !== 0 || !Array.isArray(tabs)) throw new Error('爱奇艺追番表不可用')
  const items = new Map()
  const covered = new Set()
  for (const tab of tabs) {
    const weekday = weekdays.get(tab.block_id)
    if (!weekday || !['cartoon_zhuifan', 'resource'].includes(tab.card_source) || !Array.isArray(tab.data)) continue
    covered.add(weekday)
    for (const card of tab.data) {
      const id = String(card.entity_id)
      const title = titleText(card.display_name || card.title)
      if (!title || !positive(id) || card.isAd || card.is_episode === true || Number(card.channel_id) !== 4) continue
      const key = `iqiyi:${id}:${weekday}`
      const pageUrl = https(card.page_url)
      items.set(key, { key, source: 'iqiyi', id, title, weekday, cover: https(card.image_url_normal || card.image_url),
        pageUrl: /^https:\/\/www\.iqiyi\.com\/[av]_/.test(pageUrl ?? '') ? pageUrl : null,
        note: titleText(card.dq_updatestatus) })
    }
  }
  if (!covered.size) throw new Error('爱奇艺未返回有效星期')
  return { weekdays: [...covered], items: [...items.values()] }
}

export function parseYoukuSchedule(html, today) {
  const script = html.match(/window\.__INITIAL_DATA__\s*=\s*([\s\S]*?)<\/script>/)?.[1]
  // SSR serializes missing fields as undefined. Keep JSON string contents intact.
  const json = script?.trim().replace(/;$/, '').replace(/"(?:\\.|[^"\\])*"|\bundefined\b/g, (token) => token === 'undefined' ? 'null' : token)
  const data = json && JSON.parse(json)
  const calendar = data?.moduleList?.flatMap((module) => module.components ?? [])
    .find((part) => part.typeName === 'KU_FLIX_MULTI_TAB_A' && part.title === '每日更新')
  if (!Array.isArray(calendar?.tabList) || !Array.isArray(calendar.itemList)) throw new Error('优酷每日更新表不可用')
  const items = new Map()
  const dates = new Set()
  for (const [index, tab] of calendar.tabList.entries()) {
    const date = aroundDate(today, tab.date)
    const rows = calendar.itemList[index]
    if (!date || !Array.isArray(rows)) continue
    dates.add(date)
    for (const card of rows) {
      const id = card.action_value
      const title = titleText(card.title)
      if (!title || card.action_type !== 'JUMP_TO_SHOW' || !/^[a-f0-9]{16,32}$/i.test(id ?? '')) continue
      const key = `youku:${id}:${date}`
      items.set(key, { key, source: 'youku', id, title, date, cover: https(card.img),
        pageUrl: `https://v.youku.com/video?s=${id}`, note: titleText(card.lbTexts) })
    }
  }
  if (!dates.size) throw new Error('优酷未返回有效日期')
  return { dates: [...dates], items: [...items.values()] }
}

const tencentId = (value) => /^[a-z0-9]{5,40}$/i.test(value ?? '')
const paramsOf = (card) => card?.children_list?.list?.cards?.map((child) => child.params ?? {}) ?? []

export function parseTencentDay(card, date, now) {
  if (card?.type !== 'channel_play_schedule' || !Array.isArray(card?.children_list?.list?.cards)) throw new Error('腾讯每日更新表不可用')
  const items = new Map()
  const timed = new Set()
  for (const p of paramsOf(card)) {
    const id = p.cid
    const title = titleText(p.title)
    if (!title || !tencentId(id) || p.is_trailer !== '0') continue
    const pageUrl = `https://v.qq.com/x/cover/${id}.html`
    const note = titleText(p.update_notify_desc)
    for (const [tier, time, episode] of [['会员', compactTime(p.pay_time), p.pay_episode], ['免费', compactTime(p.free_time), p.free_episode]]) {
      if (!time || !positive(episode)) continue
      const key = `tencent:${id}:${date}:${time}:${episode}`
      const aired = Number(titleText(p.episode_updated).match(/^(?:更新至|全)\s*(\d+)/)?.[1]) || null
      const published = Date.parse(`${date}T${time}:00+08:00`) <= now && aired !== null && Number(episode) <= aired
      if (items.has(key)) continue
      timed.add(id)
      items.delete(`tencent:${id}:${date}`)
      items.set(key, { key, source: 'tencent', id, title, date, time, episode: `第 ${Number(episode)} 集`, tier, published,
        cover: https(p.image_url), pageUrl, note })
    }
    if (!timed.has(id)) {
      const key = `tencent:${id}:${date}`
      items.set(key, { key, source: 'tencent', id, title, date, cover: https(p.image_url), pageUrl, note })
    }
  }
  return [...items.values()]
}

function tencentNotices(cards, today) {
  const notices = new Map()
  for (const card of cards) for (const p of paramsOf(card)) {
    const id = p.cid
    const title = titleText(p.mz_title || p.title)
    const note = titleText(p.holly_online_time)
    const match = /(?:暂停更新|停更).*?(\d{1,2}月\d{1,2}日)(?:正式)?恢复/.exec(note)
    if (title && tencentId(id) && (match || /(?:正片内容暂停更新|正片暂停更新|暂时停更)/.test(note))) {
      const nextDate = match ? aroundDate(today, match[1]) : null
      if (!nextDate || nextDate >= today) notices.set(id, { source: 'tencent', id, title, note, nextDate,
        pageUrl: `https://v.qq.com/x/cover/${id}.html` })
    }
  }
  return [...notices.values()]
}

const origins = { iqiyi: 'https://www.iqiyi.com', tencent: 'https://v.qq.com', youku: 'https://www.youku.com' }
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36'

export async function fetchDomesticSchedule(source, request = fetch, now = Date.now()) {
  const today = dayFormat.format(now)
  const origin = origins[source]
  if (!origin) throw new Error('不支持的排期来源')
  const get = async (url, body) => {
    const res = await request(url, { headers: { 'User-Agent': UA, Referer: `${origin}/`, ...(body && { Origin: origin, 'Content-Type': 'application/json' }) },
      signal: AbortSignal.timeout(8500), ...(body && { method: 'POST', body: JSON.stringify(body) }) })
    if (!res.ok) { await res.body?.cancel(); throw new Error(`排期上游返回 HTTP ${res.status}`) }
    return source === 'youku' ? res.text() : res.json()
  }
  if (source === 'iqiyi') return parseIqiyiSchedule(await get('https://mesh.if.iqiyi.com/portal/lw/v7/channel/cartoon?mode=page&page=1&width=1280&from=web'))
  if (source === 'youku') return parseYoukuSchedule(await get(`${origin}/channel/webcomic`), today)

  const rpc = (method, data) => get(`https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/${method}?video_appid=3000010&vversion_platform=2`, data)
  const params = { page_type: 'channel', page_id: '100119', scene: 'channel', new_mark_label_enabled: '1' }
  const response = await rpc('getPage', { page_params: params, page_bypass_params: { scene: 'channel',
    params: { ...params, platform_id: '2', caller_id: '3000010', data_mode: 'default', user_mode: 'default' } } })
  const cards = response?.data?.CardList
  const schedule = cards?.find((card) => card.type === 'channel_play_schedule')
  if (!/^[\w-]{1,48}$/.test(schedule?.id ?? '')) throw new Error('腾讯每日更新模块不可用')
  const tabs = paramsOf(schedule).filter((p) => /^\d{8}$/.test(p.week ?? '') && dateOf(p.week))
  if (!tabs.length) throw new Error('腾讯未返回有效日期')
  const days = await Promise.allSettled(tabs.map(async (tab) => {
    const date = dateOf(tab.week)
    const card = tab.selected === '1' && tab.week === today.replaceAll('-', '') ? schedule : (await rpc('getCard', {
      page_params: { ...params, un_mod_id: schedule.id, un_module_key: '', week: tab.week },
      flip_info: { page_module_id: schedule.id, flip_params: { is_mvl: '1', page_num: '0' } },
    }))?.data?.card
    return { date, items: parseTencentDay(card, date, now) }
  }))
  const available = days.flatMap((day) => day.status === 'fulfilled' ? [day.value] : [])
  if (!available.length) throw new Error('腾讯未返回可用排期')
  return { dates: available.map(({ date }) => date), items: available.flatMap(({ items }) => items),
    partial: available.length < tabs.length, notices: tencentNotices(cards, today) }
}
