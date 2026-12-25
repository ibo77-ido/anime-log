/**
 * 腾讯视频 / 爱奇艺 的详情解析。
 *
 * 这两家没有优酷那种「一个页面里塞 episodeTotal/episodeLast」的简单结构，
 * 但都有稳定的公开 JSON 接口：
 * - 腾讯：data.video.qq.com 给专辑的 episode_all / episode_updated / video_ids，
 *   union.video.qq.com 按 vid 批量给分集标题与 category_map（只取「正片」）。
 * - 爱奇艺：pcw-api.iqiyi.com 给 total / latestOrder / epsodelist。
 *
 * 已播优先读专辑摘要；有可核实的同专辑已上线正片时，可纠正滞后的摘要。
 * 爱奇艺分集接口的 total 可能只是目前目录数量，不等于最终总集数。
 */

import { createHash } from 'node:crypto'
import { biliSearchAliases } from './bili-search.mjs'
import { mediaTypeOf } from './media-type.mjs'
import { regionOfArea } from './region.mjs'
import { oneTitleEdit, searchTitleKey, titleMatchGrade } from '../shared/search-title.mjs'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const TENCENT_APPID = '10001005'
const TENCENT_APPKEY = '0d1a9ddd94de871b'
const TENCENT_UNION_APPID = '20001238'
const TENCENT_UNION_APPKEY = '6c03bbe9658448a4'
const CACHE_MS = 10 * 60_000
const cache = new Map()
const iqiyiRelease = new Map()

const num = (value) => {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

const text = (value) => String(value ?? '').trim()

/** 腾讯接口返回的是 QZOutputJson={...}; 这种非标准 JSON */
function parseQz(raw) {
  const body = String(raw ?? '')
    .trim()
    .replace(/^QZOutputJson=/, '')
    .replace(/;?\s*$/, '')
  return JSON.parse(body)
}

const within = (ms, signal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)

function cached(key) {
  const hit = cache.get(key)
  if (!hit || Date.now() - hit.at >= CACHE_MS) return null
  return hit.data
}

function remember(key, data) {
  cache.set(key, { at: Date.now(), data })
  return data
}

function rememberIqiyiRelease(id, finished, totalEps) {
  if (typeof finished !== 'boolean') return
  iqiyiRelease.delete(id)
  if (iqiyiRelease.size >= 1024) iqiyiRelease.delete(iqiyiRelease.keys().next().value)
  iqiyiRelease.set(id, { at: Date.now(), finished, totalEps })
}

async function fetchQz(url, signal) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://v.qq.com/' },
    signal: within(15000, signal),
  })
  if (!res.ok) throw new Error(`腾讯接口返回 HTTP ${res.status}`)
  return parseQz(await res.text())
}

async function tencentAlbums(ids, signal) {
  const url = 'https://data.video.qq.com/fcgi-bin/data?otype=json&tid=431' +
    `&idlist=${encodeURIComponent(ids.join(','))}&appid=${TENCENT_APPID}&appkey=${TENCENT_APPKEY}`
  const data = await fetchQz(url, signal)
  if (!Array.isArray(data?.results)) throw new Error('腾讯专辑响应格式异常')
  return new Map(data.results.filter((row) => row.retcode === 0 && row.fields).map((row) => [row.id, row.fields]))
}

function tencentCounts(fields) {
  const total = num(fields.episode_all)
  const progress = text(fields.episode_updated)
  const airedEps = num(progress.match(/^(?:(?:更新至|全)\s*)?(\d+)(?:\s*[集话])?$/)?.[1])
  return { totalEps: total != null && (airedEps ?? 0) > total ? null : total, airedEps }
}

const titleKey = (value) => searchTitleKey(text(value))

export function parseTencentSearch(data, query) {
  if (data?.errcode !== 0 || data.normalList?.errcode !== 0 || !Array.isArray(data.normalList.itemList)) {
    throw new Error('腾讯搜索响应异常')
  }
  const key = titleKey(query)
  const boxes = [...(Array.isArray(data.areaBoxList) ? data.areaBoxList : []), data.normalList]
  const albums = new Map()
  for (const box of boxes) {
    for (const row of Array.isArray(box?.itemList) ? box.itemList : []) {
      const { doc, videoInfo: video } = row ?? {}
      const cid = doc?.id
      if (doc?.dataType !== 2 || typeof cid !== 'string' || !/^[A-Za-z0-9]{5,40}$/.test(cid) || albums.has(cid)) continue
      // 优先用腾讯的媒体编号限定检索范围，界面照录其分类文字。
      const isSupported = video?.videoType ? video.videoType === 1 || video.videoType === 3
        : video?.typeName === '动漫' || video?.typeName === '电影'
      if (!video?.coverDoc || !isSupported ||
          !Array.isArray(video.playSites) || !video.playSites.some((site) => site?.enName === 'qq')) continue
      const title = text(video.title).replace(/<\/?em>|[\u200b-\u200d\ufeff]/gi, '').trim()
      const { englishName, byName } = video.coverDoc
      const aliases = [englishName, ...(Array.isArray(byName) ? byName : [])]
        .filter((name) => typeof name === 'string' && name.trim() && name !== title)
      if (!title || !key || ![title, ...aliases].some((name) => {
        const candidate = titleKey(name)
        return candidate.includes(key) || oneTitleEdit(key, candidate)
      })) continue
      // 搜索的 totalEpisode 混有预告和精编片段，只信专辑详情里的集数。
      albums.set(cid, {
        title, ...(aliases.length && { searchAliases: [...new Set(aliases)] }),
        ...(aliases.includes(englishName) && { englishName: englishName.trim() }),
        cover: text(video.imgUrl).replace(/^http:/, 'https:') || null,
        sourceTypeLabel: text(video.typeName) || null,
        type: mediaTypeOf(video.typeName, title),
        region: regionOfArea([video.area]),
        yearSeason: num(video.year) ? String(video.year) : null,
      })
    }
  }
  return [...albums].slice(0, 12)
}

export async function tencentSearch(query, signal) {
  const url = 'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vversion_platform=2'
  const res = await fetch(url, {
    method: 'POST', signal: within(4500, signal),
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Origin: 'https://v.qq.com', Referer: 'https://v.qq.com/' },
    body: JSON.stringify({ query, clientType: 1, pagenum: 0, pagesize: 16 }),
  })
  if (!res.ok) throw new Error(`腾讯搜索返回 HTTP ${res.status}`)
  const json = await res.json()
  if (json.ret !== 0) throw new Error(`腾讯搜索暂不可用（${json.ret ?? '响应异常'}）`)
  const albums = parseTencentSearch(json.data, query)
  if (!albums.length) return []
  const metadata = await tencentAlbums(albums.map(([cid]) => cid), within(2400, signal)).catch(() => new Map())
  signal?.throwIfAborted()
  return albums.map(([cid, { englishName, ...album }]) => {
    const fields = metadata.get(cid) ?? {}
    const { totalEps, airedEps } = tencentCounts(fields)
    // 腾讯搜索给普通话和日语版相同的卡片标题，专辑标题里才写明配音版本。
    const canonical = text(fields.title)
    const title = titleKey(canonical).startsWith(titleKey(album.title)) && /[\[【(（][^\]】)）]+(?:语|话|配)版[\]】)）]$/.test(canonical)
      ? canonical : album.title
    // 番库仍存数值字段用于兼容旧数据，腾讯条目的实际去重身份是专辑 CID。
    const seasonId = Number.parseInt(createHash('sha256').update(`tencent:${cid}`).digest('hex').slice(0, 13), 16) + 1
    return {
      ...album, title,
      // 更名后只保留同一张卡的英文名，作为人工确认依据。
      ...(title !== album.title && { searchAliases: undefined, ...(englishName && { catalogAliases: [englishName] }) }),
      cover: album.cover ?? (text(fields.new_pic_vt).replace(/^http:/, 'https:') || null),
      seasonId, source: 'iqiyi', site: '腾讯视频', directSearch: true,
      pageUrl: `https://v.qq.com/x/cover/${cid}.html`, totalEps, airedEps, styles: '', episodes: [],
      indexShow: totalEps != null && airedEps === totalEps ? `全 ${totalEps} 集`
        : [airedEps && `更新至 ${airedEps} 集`, totalEps && `共 ${totalEps} 集`].filter(Boolean).join(' · '),
    }
  })
}

/** 腾讯单集标题：优先源里的 title，没有就退回「第 N 季 第 N 集」 */
function tencentEpisodesFrom(results, cid, requested) {
  const out = new Map()
  for (const row of results ?? []) {
    const f = row?.fields
    if (!f || row?.retcode !== 0 || (row.id != null && !requested.has(row.id))) continue
    const covers = Array.isArray(f.cover_list) ? f.cover_list : null
    if (covers && !covers.includes(cid)) continue
    const cats = Array.isArray(f.category_map) ? f.category_map : []
    // category_map 里混着预告/花絮；只有带「正片」的才是本季分集
    if (!cats.includes('正片')) continue
    const no = num(f.episode)
    if (no == null) continue
    const title = text(f.title) || text(f.series_part_title)
    const old = out.get(no)
    // 超过摘要时只认同一专辑片单中有明确正片类型和时长的视频，不能用片单长度推算。
    const verified = covers?.includes(cid) === true && requested.has(row.id) && row.id === f.vid &&
      Number(f.positive_trailer) === 1 && num(f.duration) != null
    out.set(no, { no, title: old?.title || title, verified: old?.verified || verified })
  }
  return [...out.values()].sort((a, b) => a.no - b.no)
}

export async function tencentShow(cid, signal, summary = false) {
  const key = `tencent:${cid}`
  const hit = cached(key)
  if (hit) return hit

  const fields = (await tencentAlbums([cid], within(6000, signal))).get(cid)
  if (!fields) return null

  const { totalEps, airedEps: updated } = tencentCounts(fields)
  const album = {
    title: text(fields.title) || null, totalEps,
    cover: text(fields.new_pic_vt) || text(fields.new_pic_hz) || null,
  }
  if (summary) return { ...album, airedEps: updated, episodes: [] }
  const vids = Array.isArray(fields.video_ids) ? fields.video_ids.filter(Boolean) : []

  const episodes = new Map()
  // 按 30 个 vid 分批，超过时限就保留已拿到的分集。
  const episodeSignal = within(9000, signal)
  for (let i = 0; i < vids.length; i += 30) {
    if (episodeSignal.aborted) break
    const batch = vids.slice(i, i + 30)
    const idlist = batch.join(',')
    const url =
      'https://union.video.qq.com/fcgi-bin/data?otype=json&tid=682' +
      `&appid=${TENCENT_UNION_APPID}&appkey=${TENCENT_UNION_APPKEY}` +
      `&union_platform=1&idlist=${encodeURIComponent(idlist)}`
    try {
      const j = await fetchQz(url, episodeSignal)
      for (const ep of tencentEpisodesFrom(j?.results, cid, new Set(batch))) {
        const old = episodes.get(ep.no)
        episodes.set(ep.no, { ...ep, title: old?.title || ep.title, verified: old?.verified || ep.verified })
      }
    } catch {
      // 单批失败不拖垮整季：已经有总集数和已更新数，分集能拿多少算多少
    }
  }

  const eps = [...episodes.values()].sort((a, b) => a.no - b.no)
  const airedEps = Math.max(updated ?? 0, eps.findLast((ep) => ep.verified)?.no ?? 0) || null

  const result = {
    ...album,
    totalEps: totalEps != null && airedEps > totalEps ? null : totalEps,
    airedEps,
    episodes: eps.filter((ep) => ep.no <= airedEps).map(({ no, title }) => ({ no, title })),
  }
  // 有分集缺失时允许下次刷新再补。
  return !episodeSignal.aborted && (airedEps == null || eps.length >= airedEps) ? remember(key, result) : result
}

const iqiyiAlbumId = (album) => num(text(album?.playUrl).match(/(?:^|;)albumid=(\d+)(?:;|$)/)?.[1])
const iqiyiOfficialPage = (album) => /^https?:\/\/www\.iqiyi\.com\/(a|v)_[a-z0-9]+\.html(?:\?playertype=comic)?$/i.exec(text(album?.pageUrl))
const verifiedIqiyiAlbum = (card) => card?.template === 101 && card.albumInfo?.siteId === 'iqiyi' &&
  iqiyiOfficialPage(card.albumInfo) && iqiyiAlbumId(card.albumInfo) === num(card.albumInfo.qipuId)

function iqiyiUpcomingUrl(card, album, seasonId) {
  if (card.template !== 104 || album.siteId !== 'iqiyi' || album.startUpdateTime !== '即将上线') return null
  const page = iqiyiOfficialPage(album)
  if (!page) return null
  // 预约视频页可能是预告片；只认卡片确认过的专辑编号，不能用 PV 的视频编号。
  if (page[1].toLowerCase() === 'v' && iqiyiAlbumId(album) !== seasonId) return null
  return page[0].replace(/^http:/i, 'https:')
}

async function iqiyiCatalogMatches(keyword, signal, parent) {
  const url = `https://search.video.iqiyi.com/o?if=html5&pagesize=6&key=${encodeURIComponent(keyword)}`
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal })
  if (!res.ok || !res.body) {
    await res.body?.cancel()
    return []
  }
  const chunks = []
  let size = 0
  // 备用检索有时带整批分集与视频摘要，只读取有大小上限的响应。
  for await (const chunk of res.body) {
    size += chunk.byteLength
    if (size > 2 * 1024 * 1024) return []
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))?.data
  if (data?.code !== 0 || !Array.isArray(data.docinfos)) return []
  const matches = []
  for (const row of data.docinfos.slice(0, 24)) {
    const a = row?.albumDocInfo
    const seasonId = num(a?.albumId), title = text(a?.albumTitle)
    if (!seasonId || num(a.qipu_id) !== seasonId || (parent && parent !== seasonId) || a.siteId !== 'iqiyi' ||
        a.series !== true || a.videoDocType !== 1 || titleMatchGrade(keyword, { title }) < 2) continue
    const url = iqiyiOfficialPage({ pageUrl: a.albumLink })
    if (url?.[1].toLowerCase() !== 'a') continue
    const sourceTypeLabel = text(a.channel).split(',')[0].trim() || null
    const airedEps = num(a.newest_item_number)
    const totalEps = a.is_finished === true && airedEps === num(a.itemTotalNumber) ? airedEps : null
    if (a.is_finished === false || totalEps != null) rememberIqiyiRelease(seasonId, a.is_finished, totalEps)
    const year = text(a.releaseDate).match(/^(?:19|20)\d{2}/)?.[0]
    const cover = text(a.albumVImage || a.albumImg)
    matches.push({
      seasonId, source: 'iqiyi', site: '爱奇艺', title, searchAliases: biliSearchAliases(title),
      sourceTypeLabel, type: mediaTypeOf(sourceTypeLabel, title), yearSeason: year ?? null,
      pageUrl: url[0].replace(/^http:/i, 'https:'), cover: cover.replace(/^http:/i, 'https:') || null,
      indexShow: totalEps ? `${totalEps}集全` : airedEps ? `更新至${airedEps}集` : '',
      region: regionOfArea([a.region]),
      totalEps, airedEps, styles: [], episodes: [],
    })
    if (matches.length === 4) break
  }
  return matches
}

export function parseIqiyiSearch(json, keyword = '') {
  if (!Array.isArray(json?.data?.templates)) throw new Error('外站聚合响应异常')
  const items = []
  for (const card of json.data.templates) {
    const a = card?.albumInfo
    const title = text(a?.title), seasonId = num(a?.qipuId)
    if (!title || !seasonId) continue
    const sub = text(a.subscriptContent)
    const full = sub.match(/^(\d+)\s*集全$/)
    const up = sub.match(/^更新至\s*(\d+)\s*集/)
    const n = num(full?.[1] ?? up?.[1])
    const upcomingUrl = !sub ? iqiyiUpcomingUrl(card, a, seasonId) : null
    const datePeriod = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])期$/.test(sub) &&
      titleMatchGrade(keyword, { title }) >= 2 && verifiedIqiyiAlbum(card)
    if (!n && !upcomingUrl && !datePeriod) continue
    const verified = verifiedIqiyiAlbum(card)
    if (n && verified) rememberIqiyiRelease(seasonId, !!full, full ? n : null)
    const sourceTypeLabel = text(a.channel).split(',')[0].trim() || null
    items.push({
      seasonId, source: 'iqiyi', title, searchAliases: biliSearchAliases(title),
      // imgH 是可直接读取的规格；img 的小图有时返回 404。
      cover: text(a.imgH).replace(/\.avif$/, '.jpg') || null,
      indexShow: upcomingUrl ? '即将上线' : sub,
      totalEps: full ? n : null, airedEps: n,
      ...(upcomingUrl && { upcoming: true }),
      sourceTypeLabel, type: mediaTypeOf(sourceTypeLabel, title), styles: [], episodes: [],
      yearSeason: a.year?.value ? String(a.year.value) : null,
      ...(verified && { region: regionOfArea([a.region?.value]) }),
      site: a.siteName || (a.siteId === 'youku' ? '优酷' : a.siteId === 'tencent' ? '腾讯' : '爱奇艺'),
      pageUrl: upcomingUrl || (datePeriod ? text(a.pageUrl).replace(/^http:/i, 'https:') : a.pageUrl) || null,
    })
  }
  return items
}

export async function iqiyiSearch(keyword, signal) {
  const budget = within(15000, signal)
  const search = async (key, requestSignal) => {
    const url = `https://mesh.if.iqiyi.com/portal/lw/search/homePageV3?key=${encodeURIComponent(key)}&pageNum=1&pageSize=30`
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: requestSignal })
    if (!res.ok) throw new Error(`爱奇艺返回 HTTP ${res.status}`)
    return res.json()
  }
  const response = await search(keyword, budget)
  const items = parseIqiyiSearch(response, keyword)
  const sameTitle = (title) => typeof title === 'string' && titleMatchGrade(keyword, { title }) >= 2
  if (items.some(item => item.site === '爱奇艺' && sameTitle(item.title)) ||
      !/^[\p{L}\p{N}\s]{4,30}$/u.test(keyword) || !/\p{Script=Han}/u.test(keyword) ||
      /普通话|国语|粵語|粤语|日语|英[语文]|[中日英粤]配|原声|原版/i.test(keyword)) return items

  const parents = new Set(response.data.templates.filter(card => card?.template === 106 &&
    card.albumInfo?.siteId === 'iqiyi' && sameTitle(card.albumInfo.title) && iqiyiOfficialPage(card.albumInfo))
    .map(card => iqiyiAlbumId(card.albumInfo)).filter(Boolean))
  if (parents.size > 1 || budget.aborted) return items
  const [parent] = parents
  const seen = new Set(items.map(item => item.seasonId))
  const append = (found) => {
    for (const item of found) {
      if (seen.has(item.seasonId)) continue
      items.push(item)
      seen.add(item.seasonId)
    }
  }
  try {
    const retry = await search(`${keyword} ${parent ? '动漫' : '日语版'}`, within(2500, budget))
    const templates = retry?.data?.templates
    if (Array.isArray(templates)) {
      const matching = templates.filter(card => verifiedIqiyiAlbum(card) && sameTitle(card.albumInfo.title) &&
        (!parent || num(card.albumInfo.qipuId) === parent))
      append(parseIqiyiSearch({ data: { templates: matching } }, keyword))
    }
  } catch { /* 补查不可用时保留首次返回的候选。 */ }
  if (!budget.aborted && !items.some(item => item.site === '爱奇艺' && sameTitle(item.title))) {
    try { append(await iqiyiCatalogMatches(keyword, within(2300, budget), parent)) }
    catch { /* 备用索引只补充候选，不改变主检索状态。 */ }
  }
  return items
}

async function iqiyiEpisodePage(aid, signal) {
  const size = 200 // 上游会把更大的 size 截成 200。
  const budget = within(12000, signal)
  const load = async (page) => {
    const url = `https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=${encodeURIComponent(aid)}&page=${page}&size=${size}`
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: 'https://www.iqiyi.com/' }, signal: within(page === 1 ? 9000 : 4500, budget),
    })
    if (!res.ok) throw new Error(`爱奇艺接口返回 HTTP ${res.status}`)
    const d = (await res.json())?.data
    // 返回的 page/hasMore 可能是另一分页组件的值，不能拿来否决正片页。
    if (!d || (d.albumId != null && num(d.albumId) !== num(aid))) return null
    return d
  }

  let data = await load(1)
  if (!data) return null
  const listed = num(data.total)
  const noFirstEpisode = Array.isArray(data.epsodelist) && !data.epsodelist.length && /^0$/.test(String(data.latestOrder))
  const episodes = new Map()
  let highestReported = 0
  let highestVerified = 0
  let incomplete = false
  const now = Date.now()
  for (let page = 1; ; page += 1) {
    highestReported = Math.max(highestReported, num(data.latestOrder) ?? 0)
    const rows = Array.isArray(data.epsodelist) ? data.epsodelist : []
    const before = episodes.size
    for (const row of rows) {
      const no = num(row?.order)
      const full = num(row?.contentType) === 1
      const publishAt = num(row?.publishTime)
      if (no == null || (!full && row.contentType != null) || row.effective === false || (publishAt != null && publishAt > now)) continue
      if (full && row.effective === true && publishAt >= 1e12 && iqiyiOfficialPage({ pageUrl: row.playUrl })) highestVerified = Math.max(highestVerified, no)
      const title = text(row.name) || text(row.shortTitle)
      if (!episodes.get(no)?.title) episodes.set(no, { no, title })
    }
    const more = data.hasMore === true || (rows.length >= size && Math.max(highestReported, listed ?? 0) > page * size)
    if (!more) break
    if (episodes.size === before || page >= 12 || budget.aborted) { incomplete = true; break }
    const next = await load(page + 1).catch(() => null)
    if (!next) { incomplete = true; break }
    data = next
  }
  signal?.throwIfAborted()
  const airedEps = Math.max(highestReported, highestVerified) || null
  return { listed, noFirstEpisode, airedEps, incomplete,
    episodes: [...episodes.values()].filter((ep) => airedEps == null || ep.no <= airedEps).sort((a, b) => a.no - b.no) }
}

export async function iqiyiShow(aid, signal, keyword = '') {
  const id = num(aid)
  if (!id) return null
  const key = `iqiyi:${id}`
  let page = cached(key)
  if (!page) {
    page = await iqiyiEpisodePage(id, signal)
    if (!page) return null
    if (!page.noFirstEpisode && !page.incomplete) remember(key, page)
  }
  const { listed, noFirstEpisode, airedEps, episodes } = page
  const label = () => {
    const hit = iqiyiRelease.get(id)
    return hit && Date.now() - hit.at < CACHE_MS ? hit : undefined
  }
  let release = label()
  const ambiguous = listed != null && listed === airedEps
  if (!release && ambiguous && keyword && !signal?.aborted) {
    try { await iqiyiCatalogMatches(keyword, within(2300, signal), id) }
    catch { /* 查不到完结状态也保留已确认的已播数和分集。 */ }
    release = label()
  }
  const finished = release?.finished && airedEps != null && release.totalEps < airedEps ? undefined : release?.finished
  const totalEps = noFirstEpisode || finished === false ? null
    : finished === true ? release.totalEps
    : ambiguous ? undefined : listed != null && airedEps > listed ? null : listed
  return { title: null, totalEps, airedEps, ...(finished != null && { finished }), cover: null, episodes }
}
