import { fetchDomesticSchedule } from './domestic-schedule.mjs'
import { fetchBiliTimeline } from './bili-timeline.mjs'
import { regionOfArea, regionOfBangumi } from './region.mjs'
import http from 'node:http'
import os from 'node:os'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { Agent, ProxyAgent, fetch as undiciFetch, setGlobalDispatcher } from 'undici'
import { allowTrialRequest } from './trial.mjs'
import { assistantConfig, createAssistant, isLocalAssistantRequest, parseAssistantConnection } from './assistant.mjs'
import { createChatCompletionProvider, listChatModels } from './assistant-provider.mjs'
import { assistantImageMaxCount } from '../shared/assistant-image-limits.mjs'
import { assistantVisionProbe } from './assistant-image.mjs'
import { createCloudSettingsStore } from './assistant-cloud-settings.mjs'
import { createAssistantResearch } from './assistant-research.mjs'
import { bangumiEpisodeOffset } from './bgm-episode-number.mjs'
import { loadBgmCatalog } from './bgm-catalog.mjs'
import { bgmCount, bgmCover, bgmTagNames, createBangumiMeta } from './bgm-meta.mjs'
import { createRequestShare } from './request-share.mjs'
import { bangumiScriptAliasMatches, bangumiScriptQuery, enrichBangumiMatches, mergeBangumiPages, rankBangumiPage, searchBangumiScripts, searchBangumiTypo, searchWithBangumiSeason } from './bgm-search.mjs'
import { mediaTypeOf } from './media-type.mjs'
import { biliSeasonMetadata, isStandalone } from './media-classification.mjs'
import { biliSearchAliases, searchBiliCatalog } from './bili-search.mjs'
import { readBiliEpisodes } from './bili-episodes.mjs'
import { completeYoukuShow, parseYoukuShow, youkuVideoId } from './youku.mjs'
import { iqiyiSearch, iqiyiShow, tencentSearch, tencentShow } from './external.mjs'
import { catalogAliasMatches, readCatalogAliases, titleMatchGrade } from '../shared/search-title.mjs'
import { handlePeer } from './peer.mjs'
import { createPeerTunnel } from './peer-tunnel.mjs'
import { mergeJournal, validJournalVersion } from '../shared/journal.mjs'
import { projectShelf } from '../shared/media-shelf.mjs'
import { sliceSince, validMediaShelf } from './sync-snapshot.mjs'

/** 直连通道：代理不可用时的退路 */
const directAgent = new Agent()
const defaultAssistantConnection = assistantConfig()
const fetchLocalAssistant = (url, init) => undiciFetch(url, { ...init, dispatcher: directAgent })
const providerForConfig = config => createChatCompletionProvider(config, fetchLocalAssistant)
const cloudSettings = createCloudSettingsStore()
const getCloudProvider = () => createChatCompletionProvider(cloudSettings.getConfig())
const assistantWebKey = process.env.ANIME_LOG_AI_BRAVE_KEY?.trim()
const assistant = createAssistant(providerForConfig(defaultAssistantConnection), {
  providerForConfig, getCloudProvider, webSearchConfigured: !!assistantWebKey,
  resolvePublicFact: (tool, receipt, turnId) => assistantResearch.resolveFact(tool, receipt, turnId),
  allowModelWrites: process.env.ANIME_LOG_AI_ENABLE_MODEL_WRITES === '1',
})
const assistantRoutes = new Set(['/api/assistant/status', '/api/assistant/interpret', '/api/assistant/models', '/api/assistant/test', '/api/assistant/step', '/api/assistant/research', '/api/assistant/cloud-settings'])
let probingAssistant = false
import QRCode from 'qrcode'


// Node 的 fetch 不读 HTTP_PROXY，要显式挂上代理，否则开了梯子也连不上 Bangumi
const PROXY = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
if (PROXY) {
  try {
    setGlobalDispatcher(new ProxyAgent(PROXY))
    console.log('[anime-log] 已启用上游代理')
  } catch (e) {
    console.warn('[anime-log] 代理设置失败：', e?.message || e)
  }
}

const PORT = Number(process.env.PORT || 5274)
const trial = process.env.ANIME_LOG_PUBLIC_TRIAL === '1'
const peerTunnel = createPeerTunnel({
  /*
   * 公网探针优先直连，直连被网络/代理环境挡住时再走全局 fetch。
   * 只走 directAgent 时，开了系统代理的机器会误判「公网不可达」，
   * 结果明明隧道已建立，界面却退成局域网码或干脆不出码。
   */
  fetchPublic: async (input, init) => {
    try {
      return await fetch(input, { ...init, dispatcher: directAgent })
    } catch (error) {
      if (init?.signal?.aborted) throw error
      return fetch(input, init)
    }
  },
})
const bgmCatalog = loadBgmCatalog(process.env.ANIME_LOG_BGM_CATALOG)
const BGM_OFFICIAL = 'https://api.bgm.tv'
const BGM_API = (process.env.ANIME_LOG_BGM_API || 'https://bgmapi.anibt.net').trim().replace(/\/$/, '')
if (![BGM_OFFICIAL, 'https://api.bgmapi.com', 'https://bgmapi.anibt.net'].includes(BGM_API)) {
  throw new Error('ANIME_LOG_BGM_API 只能配置为官方 API 或受支持的 Bangumi 镜像')
}
const BGM_SOURCES = [BGM_API, BGM_API === 'https://bgmapi.anibt.net' ? 'https://api.bgmapi.com' : 'https://bgmapi.anibt.net']
// 常驻（生产）模式要监听所有网卡：手机原来靠 vite 转发才摸得到 /api，
// 单进程跑的时候没有 vite，得自己把门打开。开发模式保持 127.0.0.1。
const HOST = trial ? '127.0.0.1' : process.env.HOST || '127.0.0.1'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/** wbi 混淆表，B 站前端 JS 里就是这个数组 */
const TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]

/*
 * 匿名抓来的 cookie（buvid3 等）每次都一样，可以共用；
 * 用户自己填了 SESSDATA 的会话要单独缓存，别和匿名态串号。
 */
const authCache = new Map()
const shareBiliAuth = createRequestShare()
const biliIdentity = (sessdata) => sessdata ? createHash('sha256').update(sessdata).digest('hex') : 'anon'
const within = (ms, signal) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
function rememberCached(cache, key, value, limit) {
  cache.delete(key)
  if (cache.size >= limit) cache.delete(cache.keys().next().value)
  cache.set(key, value)
}

async function ensureAuth(sessdata = '', force = false, signal) {
  const k = biliIdentity(sessdata)
  const hit = authCache.get(k)
  if (!force && hit && Date.now() - hit.at < 3_600_000) return hit
  if (force) return loadBiliAuth(sessdata, k, signal)

  let started = false
  try {
    const auth = await shareBiliAuth(k, signal, (sharedSignal) => {
      started = true
      return loadBiliAuth(sessdata, k, sharedSignal)
    })
    signal?.throwIfAborted()
    return auth
  } catch (error) {
    if (started || signal?.aborted) throw error
    // 共用请求失败时，其他等待者各自保留原先的一次准备机会。
    return loadBiliAuth(sessdata, k, signal)
  }
}

async function loadBiliAuth(sessdata, k, signal) {
  let cookie = ''
  try {
    const r = await fetch('https://www.bilibili.com', {
      headers: { 'User-Agent': UA }, signal: within(3000, signal),
    })
    const list = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []
    cookie = list.map((c) => c.split(';')[0]).join('; ')
    await r.body?.cancel()
  } catch {
    /* 拿不到 cookie 也先试，有时不影响 */
  }
  signal?.throwIfAborted()

  /*
   * 关键：匿名态下 nav 返回的是全网默认的 wbi key，用它签名必然 -111。
   * 拼上用户自己的 SESSDATA，nav 才会下发这台设备真实的 key。
   * 只读请求用，不涉及任何写操作。
   */
  if (sessdata) cookie = cookie ? `${cookie}; SESSDATA=${sessdata}` : `SESSDATA=${sessdata}`

  const navRes = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com', Cookie: cookie },
    signal: within(4000, signal),
  })
  const nav = await navRes.json()
  const wbi = nav?.data?.wbi_img
  if (!wbi?.img_url || !wbi?.sub_url) throw new Error('拿不到 wbi key')

  const imgKey = String(wbi.img_url).split('/').pop().split('.')[0]
  const subKey = String(wbi.sub_url).split('/').pop().split('.')[0]
  const orig = imgKey + subKey
  const mixin = TAB.map((i) => orig[i] || '').join('').slice(0, 32)

  const a = { cookie, mixin, at: Date.now(), signedIn: !!nav?.data?.isLogin, uname: nav?.data?.uname || '', face: nav?.data?.face || '', mid: nav?.data?.mid || 0 }
  signal?.throwIfAborted()
  rememberCached(authCache, k, a, 128)
  return a
}

function signQuery(params, mixin) {
  const p = { ...params, wts: Math.floor(Date.now() / 1000) }
  const keys = Object.keys(p).sort()
  const q = keys
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(p[k])}`)
    .join('&')
  const w_rid = createHash('md5').update(q + mixin).digest('hex')
  return `${q}&w_rid=${w_rid}`
}

/**
 * 搜索结果缓存。
 *
 * B 站对「搜索」这个接口单独做了频率限制：短时间请求多了会返回验证页或 -111，
 * 而视频详情、番剧详情这些接口照常。前端的关键词放宽重试（looseQueries）
 * 会把同一个词打好几次，正好撞在限流上。
 * 有候选时缓存 5 分钟；空页只缓存 15 秒，避免临时漏检反复返回同一空页。
 */
const searchCache = new Map()
const biliCatalogCache = new Map()
/** Bangumi 发现页数据：每日放送 / 排行榜/新作分页，短期复用 */
const bgmDiscoverCache = new Map()
let biliTimelineCache
const bgmBrowseScopes = new Map()
const BGM_BROWSE_LIMIT = 20
const BGM_SEARCH_WINDOW = 1000
let defaultBrowseCatalog
const shareBangumiSearch = createRequestShare()

/**
 * Bangumi 条目的真实分类标记。
 *
 * 搜索接口（/search/subject）不返回 tags，详情接口（/v0/subjects）才给。
 * 「番外 / OVA / 剧场版」是 Bangumi 自己标的，不是我们猜的——
 * 靠标题正则判断「番外篇是不是独立作品」会把《鬼灭之刃 柱训练篇》和
 * 《沧元图 元初山番外篇》混为一谈，只有数据源的 tag 分得清。
 *
 * 每个镜像的成功资料短期复用；集数暂未公布不等于接口出错。
 */
const fetchBangumiMeta = createBangumiMeta(BGM_SOURCES, (origin, id, signal) =>
  fetchBgmJson(origin, `/v0/subjects/${encodeURIComponent(id)}`, 3000, signal))

/**
 * 一条 Bangumi 条目的「真名 + tags」。
 *
 * 同一个 v0 接口两样都有，没必要查两次。
 * 标题必须拿：国产番的番外经常一条 tag 都没打（《沧元图 东宁府番外篇》的 tags
 * 全是「国产/玄幻/3D」），只靠 tags 分不出它是不是季。
 */
async function bgmMeta(id, missing = {}, signal) {
  const local = bgmCatalog?.get(id)
  if (local) return { title: local.name_cn || local.name, tags: local.tags, region: regionOfBangumi(local), cover: null, totalEps: local.eps_count, catalogAliases: local.aliases, failed: false }
  return fetchBangumiMeta(id, missing, signal)
}

async function biliSearch(keyword, sessdata = '', signal) {
  /*
   * 登录态和匿名态的缓存必须分开，而且**不同账号之间也要分开**。
   * 原来只写了 `u:${keyword}`，所有登录用户共用同一个坑位：
   * 换个号再搜同一个词，拿到的还是上一个号的结果；退登后匿名态也读不到自己的。
   * 凭证按完整摘要隔离，搜索和登录检查使用同一身份。
   */
  const ck = `${biliIdentity(sessdata)}:${keyword}`
  const cached = searchCache.get(ck)
  if (cached && Date.now() - cached.at < (cached.items.length ? 5 * 60_000 : 15_000)) return cached.items

  const a = await ensureAuth(sessdata, false, signal)
  const q = signQuery({ search_type: 'media_bangumi', keyword }, a.mixin)
  /*
   * 超时是**必须**的：这是唯一一条曾经裸露的对外请求。
   * 没有它，B 站挂住时这里会一直等 undici 的默认上限（300 秒），
   * 而熔断器只认「返回错误」——超时既不报错也不熔断，
   * 用户看到的就是「搜索永远转圈」，而且重试还是同一条路。
   * 12 秒和 bgm/search 对齐：正常响应通常 1 秒内，超过就说明对方有问题。
   */
  let res
  try {
    res = await fetch(`https://api.bilibili.com/x/web-interface/wbi/search/type?${q}`, {
      headers: {
        'User-Agent': UA,
        Referer: 'https://www.bilibili.com',
        Cookie: a.cookie,
      },
      signal: within(12000, signal),
    })
  } catch (e) {
    const name = String(e?.name || '')
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error('B 站搜索超时了（12 秒没响应），这次记一次失败，冷却后会自动重试')
    }
    throw new Error(`B 站搜索连不上：${String(e?.message || e)}`)
  }

  // 被限流时返回的是 HTML 验证页而不是 JSON
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('B 站搜索被限流了（返回验证页），过几分钟再试，或者直接用 Bangumi')
  }

  if (json.code !== 0) {
    if (json.code === -111 || json.code === -412) {
      // 不重试：重试只会让限流更久
      throw new Error('B 站搜索被限流了（签名校验失败），过几分钟再试，或者直接用 Bangumi')
    }
    throw new Error(`bili ${json.code}: ${json.message || ''}`)
  }

  const items = json.data?.result ?? []
  rememberCached(searchCache, ck, { at: Date.now(), items }, 512)
  return items
}

function parseIndexShow(s = '') {
  const full = String(s).match(/^全\s*(\d+)\s*话/)
  if (full) return { totalEps: Number(full[1]), airedEps: Number(full[1]) }
  const up = String(s).match(/更新至第?\s*(\d+)\s*话/)
  if (up) return { totalEps: null, airedEps: Number(up[1]) }
  return { totalEps: null, airedEps: null }
}

function quarterOf(ts) {
  if (!ts) return null
  const d = new Date(ts * 1000)
  const m = d.getMonth() + 1
  const q = m <= 3 ? '冬' : m <= 6 ? '春' : m <= 9 ? '夏' : '秋'
  return `${d.getFullYear()} ${q}`
}

/** B 站原图 2MB 起，CDN 支持 @240w_320h.jpg 缩略，压到 20KB 左右 */
function withThumb(url, w = 240, h = 320) {
  if (!url) return null
  const u = String(url).replace(/^http:/, 'https:')
  if (u.includes('@')) return u
  return `${u}@${w}w_${h}h.jpg`
}

function normalize(it) {
  const title = String(it.title || '').replace(/<[^>]+>/g, '').trim()
  const ep = parseIndexShow(it.index_show)
  const cover = withThumb(it.cover)
  const sourceTypeLabel = it.season_type_name?.trim() || null

  // 分集列表：B 站返回的 eps 里 title 是集号、long_title 才是标题
  const episodes = Array.isArray(it.eps)
    ? it.eps
        .slice(0, 120)
        .map((e) => {
          const no = Number(e.index_title || e.title)
          if (!Number.isFinite(no) || no <= 0) return null
          return { no, title: String(e.long_title || '').slice(0, 40) }
        })
        .filter(Boolean)
    : []

  return {
    seasonId: it.season_id ?? null,
    source: 'bili',
    title,
    searchAliases: biliSearchAliases(title, it.org_title, it.original_title),
    cover: cover || null,
    indexShow: it.index_show || '',
    totalEps: ep.totalEps,
    airedEps: ep.airedEps,
    sourceTypeLabel,
    type: mediaTypeOf(sourceTypeLabel, title),
    styles: it.styles || [],
    region: regionOfArea(it.areas),
    yearSeason: quarterOf(it.pubdate),
    episodes,
    // 用正式标题和季度类型判定番外；不依赖社区标签。
    standalone: isStandalone(title, [], sourceTypeLabel),
  }
}

/** 排序权重：中配版、剧场版降权，集数明确的加权 */
function rankItem(it) {
  let s = 0
  if (/中配版|国语版|普通话|粤语/.test(it.title)) s -= 30
  if (/剧场版|劇場版/.test(it.title)) s -= 8
  if (it.totalEps != null) s += 5
  return s
}

async function biliCatalogDetail(id, signal) {
  if (!Number.isSafeInteger(id) || id <= 0 || signal.aborted) return null
  const hit = biliCatalogCache.get(id)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data
  try {
    const res = await fetch(`https://api.bilibili.com/pgc/view/web/season?season_id=${id}`, {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com' }, signal: within(2500, signal),
    })
    if (!res.ok) { await res.body?.cancel(); return null }
    const json = await res.json()
    const r = json.result
    if (json.code !== 0 || r?.season_id !== id || !r.title) return null
    const metadata = biliSeasonMetadata(r, id)
    const sourceTypeLabel = metadata.sourceTypeLabel
    const item = normalize({ ...r, index_show: r.new_ep?.desc?.replace(/^已完结[,，]\s*/, ''), season_type_name: sourceTypeLabel })
    Object.assign(item, metadata)
    item.searchAliases = biliSearchAliases(item.title, r.season_title, r.alias, r.jp_title)
    if (sourceTypeLabel === '剧场版') {
      item.searchAliases.push(`${item.title.replace(/剧场版|劇場版|电影版/g, '').trim()} 剧场版`)
    }
    const data = { item, related: r.seasons }
    rememberCached(biliCatalogCache, id, { at: Date.now(), data }, 512)
    return data
  } catch { return null }
}

/**
 * Bangumi 在线搜索：默认国内可直连的镜像，可通过环境变量切换上游。
 * 用老版公开接口，不需要 token；UA 必须带项目标识，否则会被拒。
 */
const BGM_UA = 'anime-log/0.1 (local personal tool)'

/**
 * 先按全局 dispatcher（可能挂着代理）发，失败再用直连重试一次。
 *
 * 踩过的坑：环境变量里留着 HTTPS_PROXY=http://127.0.0.1:64424，
 * 后来改用 TUN 模式，那个本地端口已经不监听，于是所有请求都连不上；
 * 而同一时间用 curl 直连是通的——排查时非常容易误判成「接口挂了」。
 */
async function fetchSmart(url, opts = {}) {
  try {
    return await fetch(url, opts)
  } catch (e) {
    if (opts.signal?.aborted) throw e
    try {
      return await fetch(url, { ...opts, dispatcher: directAgent })
    } catch {
      throw e
    }
  }
}

async function fetchBgmJson(origin, route, timeout = 5500, signal, body) {
  if (signal?.aborted) return null
  try {
    const r = await fetchSmart(origin + route, {
      headers: { 'User-Agent': BGM_UA, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
      signal: within(timeout, signal),
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    })
    if (r.ok) return await r.json()
    await r.body?.cancel()
  } catch { /* 交给备用源 */ }
  return null
}

const assistantResearch = createAssistantResearch({ webKey: assistantWebKey, async fetchCatalog(route, signal, body) {
  for (const origin of ['https://api.bgm.tv', ...BGM_SOURCES.filter(o => o !== 'https://api.bgm.tv')]) {
    signal.throwIfAborted()
    const result = await fetchBgmJson(origin, route, 3200, signal, body)
    if (Array.isArray(result?.data)) return result
  }
  return null
} })

function browseCatalog() {
  if (bgmCatalog) return bgmCatalog
  if (defaultBrowseCatalog === undefined) {
    try {
      defaultBrowseCatalog = loadBgmCatalog(path.resolve('data/bangumi-catalog.json'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      defaultBrowseCatalog = null
    }
  }
  return defaultBrowseCatalog
}

async function fetchBgmHeat(tags, offset, signal) {
  const route = `/v0/search/subjects?limit=${BGM_BROWSE_LIMIT}&offset=${offset}`
  const body = { keyword: '', sort: 'heat', filter: { type: [2], tag: tags, nsfw: false } }
  const budget = within(15000, signal)
  for (const origin of BGM_SOURCES) {
    const page = await fetchBgmJson(origin, route, 6500, budget, body)
    if (Array.isArray(page?.data) && page.offset === offset && (page.data.length || offset >= page.total)) return page
  }
  return null
}

async function browseBgmHeat(tags, offset, signal) {
  const key = JSON.stringify(tags)
  let scope = bgmBrowseScopes.get(key)
  // 只在回到第一页时刷新热门前缀，逐页走时保持同一份去重目录。
  if (!scope || (offset === 0 && Date.now() - scope.at >= 10 * 60_000)) {
    const online = await fetchBgmHeat(tags, 0, signal)
    if (signal.aborted) return null
    const catalog = (!online || online.total > BGM_SEARCH_WINDOW) ? browseCatalog() : null
    if (!online && !catalog) throw new Error('Bangumi 浏览列表没读到')
    scope = { at: Date.now(), online, items: catalog?.browse(tags, online?.data) }
    rememberCached(bgmBrowseScopes, key, scope, 48)
  }
  const base = { offset, limit: BGM_BROWSE_LIMIT, tags }
  if (scope.items) {
    const budget = within(2400, signal)
    const items = await Promise.all(scope.items.slice(offset, offset + BGM_BROWSE_LIMIT).map(async (item) => {
      if (item.images || !item.aliases) return item
      const { id, name, name_cn, tags, air_date, eps_count } = item
      const { cover, platform } = await fetchBangumiMeta(id, { cover: true }, budget)
      return { id, name, name_cn, tags, air_date, eps_count, platform, cover }
    }))
    return { ...base, total: scope.items.length, catalog: true, items }
  }
  if (offset >= scope.online.total) return { ...base, total: scope.online.total, items: [] }
  if (offset >= BGM_SEARCH_WINDOW) throw new Error('当前分类超过在线翻页范围，且未安装 Bangumi 动画归档。')
  const online = offset === 0 ? scope.online : await fetchBgmHeat(tags, offset, signal)
  if (!online) throw new Error('Bangumi 这一页没读到，请重试。')
  return { ...base, total: online.total, items: online.data }
}

async function findBangumiMatches(keyword, budget, onPrimaryMiss) {
  const legacyRoute = `/search/subject/${encodeURIComponent(keyword)}?type=2&responseGroup=large&max_results=12`
  const body = { keyword, filter: { type: [2], nsfw: false } }
  const stop = new AbortController()
  const signal = AbortSignal.any([budget, stop.signal])
  const attempts = [
    [BGM_SOURCES[0], true, 0], [BGM_SOURCES[0], false, 650],
    [BGM_SOURCES[1], false, 1100], [BGM_SOURCES[1], true, 1700],
  ]
  let winner
  const pages = []
  try {
    await Promise.any(attempts.map(async ([origin, modern, delay], priority) => {
      if (delay) await sleep(delay, undefined, { signal })
      const json = await fetchBgmJson(origin, modern ? '/v0/search/subjects?limit=12' : legacyRoute,
        6000, signal, modern ? body : undefined)
      const rows = modern ? json?.data : json?.list ?? (Array.isArray(json) ? json : json?.results === 0 ? [] : null)
      if (!Array.isArray(rows) || signal.aborted) throw new Error('未取到检索结果')
      const anime = rows.filter((j) => j?.id && (j.name_cn || j.name) && !j.nsfw &&
        (modern ? j.type === 2 : j.type == null || j.type === 2))
      const { matches, titleHit, uniqueAlias, uniqueScope } = rankBangumiPage(keyword, anime)
      const found = { origin, matches, priority }
      if (titleHit || (priority === 0 && (uniqueAlias || uniqueScope))) {
        winner = found
        return
      }
      if (priority === 0 && onPrimaryMiss) {
        onPrimaryMiss([found, ...pages].flatMap((page) => page.matches.map((subject) => ({ subject, origin: page.origin }))))
      }
      pages.push(found)
      throw new Error('没有精确命中')
    }))
  } catch { /* 没有精确结果时仍保留可用候选 */ }
  finally { stop.abort() }
  if (winner) return winner.matches.slice(0, 12).map((subject) => ({ subject, origin: winner.origin }))
  if (pages.length) return mergeBangumiPages(pages, 12)
}

async function findBangumiTypos(keyword, budget) {
  const [origin] = BGM_SOURCES
  const matches = await searchBangumiTypo(keyword, async (probe, signal) => {
    const json = await fetchBgmJson(origin, '/v0/search/subjects?limit=12', 1900, signal,
      { keyword: probe, filter: { type: [2], nsfw: false } })
    return json?.data
  }, budget)
  return matches.map((subject) => ({ subject, origin }))
}

async function bangumiSearch(keyword, signal, typo = false) {
  const local = typo ? null : bgmCatalog?.search(keyword)
  if (local?.length) {
    return local.map((s) => ({
      ...bangumiSearchItem(s),
      directSearch: true,
      tags: s.tags,
      standalone: isStandalone(s.name_cn || s.name, s.tags, s.platform),
    }))
  }
  const budget = within(typo ? 2300 : 15500, signal)
  const simplified = typo ? keyword : bangumiScriptQuery(keyword)
  const find = (warmSeason) => searchBangumiScripts(keyword, simplified,
    (onPrimaryMiss) => findBangumiMatches(keyword, within(8000, budget), (page) => {
      warmSeason(page)
      onPrimaryMiss?.(page)
    }), async (query, signal) => {
      const [origin] = BGM_SOURCES
      const json = await fetchBgmJson(origin, '/v0/search/subjects?limit=12', 1800, signal,
        { keyword: query, filter: { type: [2], nsfw: false } })
      return Array.isArray(json?.data) ? json.data.filter((subject) => subject?.type === 2 && !subject.nsfw &&
        Number.isSafeInteger(subject.id) && subject.id > 0 && (subject.name_cn || subject.name))
        .map((subject) => ({ subject, origin })) : null
    }, budget)
  const { result, related } = typo ? { result: await findBangumiTypos(keyword, budget), related: null } :
    await searchWithBangumiSeason(keyword, find, (origin, route, signal) => fetchBgmJson(origin, route, 1600, signal), budget)
  if (!result) {
    throw new Error(
      '连不上 Bangumi 实时检索' + (bgmCatalog ? '，离线索引也没有匹配条目' : '') + '。'
    )
  }

  return enrichBangumiMatches(result, related, async ({ subject: j, origin }, recovered) => {
    const item = bangumiSearchItem(j, origin)
    if (recovered) item.relatedSeasonQuery = keyword
    const tags = Array.isArray(j.tags) ? bgmTagNames(j) : null
    const meta = tags && item.cover && item.totalEps ? null
      : await bgmMeta(item.seasonId, { cover: !item.cover, totalEps: !item.totalEps }, budget)
    if (!item.catalogAliases.length && meta?.catalogAliases?.length) item.catalogAliases = meta.catalogAliases
    // 仅转换这个条目的完整登记别名，保持人工确认级别，不作为自动收录证据。
    if (!typo && !catalogAliasMatches(keyword, item) && bangumiScriptAliasMatches(keyword, item.catalogAliases)) {
      item.catalogAliases = [...item.catalogAliases, keyword]
    }
    item.tags = tags ?? meta?.tags ?? []
    item.region ??= meta?.region ?? null
    if (!item.sourceTypeLabel && meta?.platform) {
      item.sourceTypeLabel = meta.platform
      item.type = mediaTypeOf(meta.platform, item.title)
    }
    item.cover ??= meta?.cover ?? null
    item.totalEps ??= meta?.totalEps ?? null
    if (!item.indexShow && item.totalEps) item.indexShow = `全 ${item.totalEps} 话`
    item.standalone = isStandalone(item.title, item.tags, item.sourceTypeLabel)
    if (!tags && meta?.failed) item.tagsUnknown = true
    return item
  })
}

function bangumiSearchItem(it, origin = BGM_API) {
  const count = bgmCount(it.eps_count) ?? bgmCount(it.eps)
  const date = it.date || it.air_date
  const title = it.name_cn || it.name || ''
  const sourceTypeLabel = it.platform?.trim() || null
  return {
    seasonId: it.id,
    source: 'bgm',
    directSearch: origin !== BGM_OFFICIAL,
    title,
    ...(it.name && it.name !== title ? { originalTitle: it.name } : {}),
    searchAliases: biliSearchAliases(title, it.name, it.name_cn),
    catalogAliases: it.aliases ?? readCatalogAliases(it.infobox),
    cover: bgmCover(it),
    indexShow: count ? `全 ${count} 话` : '',
    totalEps: count,
    airedEps: null,
    sourceTypeLabel,
    type: mediaTypeOf(sourceTypeLabel, title),
    region: regionOfBangumi(it),
    styles: '',
    yearSeason: /^\d{4}/.test(date) && !date.startsWith('0000') ? date.slice(0, 4) : null,
    episodes: [],
  }
}

/** B 站番剧详情：拿分集标题和当前封面 */
async function biliSeasonDetail(seasonId) {
  const url = `https://api.bilibili.com/pgc/view/web/season?season_id=${encodeURIComponent(seasonId)}`
  let res
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com' },
      signal: AbortSignal.timeout(15000),
    })
  } catch (e) {
    throw new Error('连不上 B 站。原始错误：' + (e?.message || e))
  }
  if (!res.ok) throw new Error(`B 站返回 HTTP ${res.status}`)

  const j = await res.json()
  if (j.code !== 0) throw new Error(`B 站返回 ${j.code}: ${j.message || ''}`)

  const r = j.result || {}
  if (r.season_id != null && Number(r.season_id) !== Number(seasonId)) throw new Error('B 站返回了不同的季度')

  return {
    /*
     * 真名。原来没返回，于是前端查「这一季到底是什么」时，
     * B 站条目只能靠库里的季名猜——而假季的季名正是要核对的东西。
     * season_title 是「第二季」这种，title 是正片名。
     */
    title: String(r.season_title || r.title || ''),
    seasonId: Number(seasonId),
    ...readBiliEpisodes(r),
    region: regionOfArea(r.areas),
    cover: withThumb(r.cover),
  }
}

/** Bangumi 条目详情：搜索不返回分集，得单独查一次 */
async function bangumiSubject(id, signal) {
  const local = bgmCatalog?.get(id)
  try {
    const live = await fetchBangumiSubject(id, signal)
    // 在线元数据能返回，但没有分集时，仍可用归档兜底。
    return local?.eps?.length && !live.episodes.length ? normalizeBangumiSubject(local) : live
  } catch (error) {
    if (!local || signal?.aborted) throw error
    return normalizeBangumiSubject(local)
  }
}

async function fetchBangumiSubject(id, signal) {
  const route = `/subject/${encodeURIComponent(id)}?responseGroup=large`
  const [primary, backup] = BGM_SOURCES
  const budget = within(16500, signal)
  const j = await fetchBgmJson(primary, route, 5500, budget)
  const first = Number(j?.id) === Number(id) ? j : { id: Number(id) }
  const missingEpisodes = (subject) => {
    const eps = bgmEpisodes(subject.eps, id)
    const total = bgmCount(subject.eps_count)
    return !total || total > eps.length ||
      eps.some((e) => !(e.name_cn || e.name) || !bgmAirKnown(e))
  }
  const needEpisodes = missingEpisodes(first)
  if (!needEpisodes && bgmCount(first.eps_count) && bgmCover(first) && (first.name_cn || first.name)) {
    return normalizeBangumiSubject(first)
  }

  // 旧版详情残缺时，并行问备用详情、条目资料和独立分集接口。
  const episodeRoute = `/v0/episodes?subject_id=${encodeURIComponent(id)}&type=0&limit=100`
  const [other, meta, page] = await Promise.all([
    fetchBgmJson(backup, route, 5500, budget),
    bgmMeta(Number(id), { cover: !bgmCover(first), totalEps: !bgmCount(first.eps_count) }, budget),
    needEpisodes ? fetchBgmJson(primary, episodeRoute, 3500, budget) : null,
  ])
  const second = Number(other?.id) === Number(id) ? other : {}
  const total = bgmCount(first.eps_count) ?? bgmCount(second.eps_count) ?? meta.totalEps
  const eps = new Map()
  const add = (rows) => {
    for (const e of bgmEpisodes(rows, id)) {
      const no = Number(e.sort ?? e.ep)
      const kept = eps.get(no) ?? {}
      eps.set(no, {
        sort: no,
        name: kept.name || e.name_cn || e.name,
        airdate: bgmAirDate(kept) ? kept.airdate : e.airdate,
        status: kept.status === 'Air' ? kept.status : e.status,
      })
    }
  }
  add(first.eps)
  add(second.eps)
  const addPage = (result) => {
    if (Array.isArray(result?.data)) add(result.data.filter((e) => Number(e?.subject_id) === Number(id)))
  }
  const incomplete = () => !eps.size || (total ?? 0) > eps.size || [...eps.values()].some((e) => !e.name || !bgmAirKnown(e))
  addPage(page)
  if (needEpisodes && incomplete()) {
    const alternate = !page?.data?.length || [...eps.values()].some((e) => !e.name || !bgmAirKnown(e))
      ? await fetchBgmJson(backup, episodeRoute, 3500, budget) : null
    addPage(alternate)
    const count = Math.max(total ?? 0, bgmCount(page?.total) ?? 0, bgmCount(alternate?.total) ?? 0)
    for (let offset = 100; offset < count && !budget.aborted; offset += 100) {
      const request = `${episodeRoute}&offset=${offset}`
      let next = await fetchBgmJson(primary, request, 2500, budget)
      if (!next?.data?.length) next = await fetchBgmJson(backup, request, 2500, budget)
      if (!next?.data?.length) break
      addPage(next)
    }
  }
  const title = first.name_cn || second.name_cn || meta.title || first.name || second.name
  if (!title && !eps.size) throw new Error('连不上 Bangumi 条目详情')
  const region = regionOfBangumi(first) ?? meta.region ?? regionOfBangumi(second)
  return { ...normalizeBangumiSubject({
    id: Number(id), name_cn: title,
    platform: first.platform || second.platform || meta.platform,
    images: { common: bgmCover(first) ?? bgmCover(second) ?? meta.cover },
    eps_count: total, eps: [...eps.values()].sort((a, b) => a.sort - b.sort),
    summary: first.summary || second.summary,
    rating: first.rating || second.rating,
    date: first.date || second.date,
    tags: first.tags || second.tags,
  }), region }
}

function bgmEpisodes(rows, id) {
  return Array.isArray(rows) ? rows.filter((e) => {
    const no = Number(e?.sort ?? e?.ep)
    return Number.isFinite(no) && no > 0 && (e.type ?? 0) === 0 &&
      (e.subject_id == null || Number(e.subject_id) === Number(id))
  }) : []
}

const bgmAirDate = (e) => /^\d{4}-\d{2}-\d{2}$/.test(e.airdate) && !e.airdate.startsWith('0000-')
const bgmAirKnown = (e) => e.status === 'Air' || bgmAirDate(e)

const bgmDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

function normalizeBangumiSubject(j) {
  const rawEps = bgmEpisodes(j.eps, j.id)
  const today = bgmDay.format(Date.now())
  // Bangumi 的 sort 可能是跨季累计集号；保留季内编号，只用正片的已播证据推进。
  const offset = bangumiEpisodeOffset(rawEps) ?? 0
  const episodes = new Map()
  const confirmed = new Set()
  let firstScheduled = false
  for (const e of rawEps) {
    const no = Number(e.sort ?? e.ep) - offset
    if (!Number.isFinite(no) || no <= 0) continue
    const airDate = bgmAirDate(e) ? e.airdate : null
    const title = String(e.name_cn || e.name || '').slice(0, 40)
    if (!episodes.get(no)?.title) episodes.set(no, { no, title, ...(airDate && { airDate }) })
    if (airDate ? airDate <= today : e.status === 'Air') confirmed.add(no)
    if (no === 1 && airDate && airDate > today) firstScheduled = true
  }
  const eps = [...episodes.values()].sort((a, b) => a.no - b.no)
  const totalEps = bgmCount(j.eps_count)
  // 未来分集资料不齐也不抹掉已确认的正片；遇到缺号或缺播出证据就停。
  let prefix = 0
  while ((totalEps == null || prefix < totalEps) && confirmed.has(prefix + 1)) prefix += 1
  const airedEps = prefix || (firstScheduled ? 0 : null)

  const sourceTypeLabel = j.platform?.trim() || null
  const title = j.name_cn || j.name || ''
  const score = Number(j.rating?.score)
  const airDate = String(j.date || j.air_date || '')
  return {
    seasonId: j.id,
    source: 'bgm',
    title,
    sourceTypeLabel,
    ...(sourceTypeLabel && { type: mediaTypeOf(sourceTypeLabel, title) }),
    region: regionOfBangumi(j),
    cover: bgmCover(j),
    totalEps,
    airedEps,
    episodes: eps,
    // 发现页和本地详情要用的展示字段；老调用方会忽略多出来的字段
    summary: String(j.summary || '').replace(/\r\n?/g, '\n').trim().slice(0, 4000) || null,
    score: Number.isFinite(score) && score > 0 ? score : null,
    airDate: /^\d{4}-\d{2}-\d{2}/.test(airDate) ? airDate.slice(0, 10) : null,
    tags: bgmTagNames(j).slice(0, 12),
  }
}

/* ---------- 封面本地缓存 ---------- */

const COVER_DIR = path.resolve('covers')

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const MAX_COVER_BYTES = 5 * 1024 * 1024
const BILI_THUMB_BYTES = 256 * 1024
const BILI_THUMB_TTL = 30 * 60_000
const biliThumbCache = new Map()

/** Bangumi 复用落盘缓存，周历的 B 站缩略图短期保存在内存。 */
async function serveCachedImage(rawUrl, res) {
  let target
  try {
    target = new URL(rawUrl)
  } catch {
    res.writeHead(400)
    return res.end('bad url')
  }
  const mirrorCover = target.hostname === 'bgmimg.anibt.net' && /^\/(?:r\/\d+\/)?pic\/cover\//.test(target.pathname)
  const biliThumb = /^i\d+\.hdslb\.com$/.test(target.hostname) && !target.search && !target.hash &&
    /^\/bfs\/(?:bangumi|archive)\/[\w/.-]+\.(?:jpe?g|png|webp)@120w_160h\.jpg$/i.test(target.pathname)
  if (!/^https?:$/.test(target.protocol) || (!['lain.bgm.tv', 'bgm.tv'].includes(target.hostname) && !mirrorCover && !biliThumb) ||
      target.port || target.username || target.password) {
    res.writeHead(400)
    return res.end('不支持这个封面来源')
  }

  target.protocol = 'https:'
  const legacy = new URL(target)
  legacy.protocol = 'http:'
  const coverKey = (url) => createHash('md5').update(url.href).digest('hex')
  const key = coverKey(target)
  const cacheControl = trial ? 'no-store' : biliThumb ? 'public, max-age=1800' : 'public, max-age=31536000, immutable'
  const sendImage = (type, body) => {
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' })
    return res.end(body)
  }
  if (biliThumb) {
    const cached = biliThumbCache.get(key)
    if (cached && Date.now() - cached.at < BILI_THUMB_TTL) return sendImage(cached.type, cached.body)
    biliThumbCache.delete(key)
  } else await fs.mkdir(COVER_DIR, { recursive: true })

  for (const cacheKey of biliThumb ? [] : [key, coverKey(legacy)]) {
    for (const ext of Object.keys(MIME_BY_EXT)) {
      try {
        const buf = await fs.readFile(path.join(COVER_DIR, cacheKey + ext))
        return sendImage(MIME_BY_EXT[ext], buf)
      } catch {
        /* 没缓存，往下走去下载 */
      }
    }
  }

  const targets = [target]
  if (mirrorCover || (target.hostname === 'lain.bgm.tv' && /^\/(?:r\/\d+\/)?pic\/cover\//.test(target.pathname))) {
    const other = new URL(target)
    other.hostname = mirrorCover ? 'lain.bgm.tv' : 'bgmimg.anibt.net'
    targets.push(other)
  }
  for (const candidate of targets) {
    try {
      const r = await fetchSmart(candidate, {
        headers: biliThumb ? { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.bilibili.com/' } : { 'User-Agent': BGM_UA },
        redirect: 'error', signal: AbortSignal.timeout(3500),
      })
      const maxBytes = biliThumb ? BILI_THUMB_BYTES : MAX_COVER_BYTES
      const type = r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      const ext = Object.keys(MIME_BY_EXT).find((ext) => MIME_BY_EXT[ext] === type)
      if (!r.ok || !ext || !r.body || Number(r.headers.get('content-length')) > maxBytes) {
        await r.body?.cancel()
        continue
      }
      const chunks = []
      let size = 0
      for await (const chunk of r.body) {
        size += chunk.length
        if (size > maxBytes) throw new Error('封面过大')
        chunks.push(chunk)
      }
      if (!size) continue
      const buf = Buffer.concat(chunks, size)
      if (biliThumb) rememberCached(biliThumbCache, key, { at: Date.now(), type, body: buf }, 100)
      else await fs.writeFile(path.join(COVER_DIR, key + ext), buf)
      return sendImage(type, buf)
    } catch { /* 尝试同一封面的备用地址 */ }
  }
  res.writeHead(502)
  res.end('封面暂时不可用')
}

function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

/* ---------- 口令同步 ---------- */

const SYNC_DIR = path.resolve('data', 'sync')
const MAX_BODY = 24 * 1024 * 1024

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('数据太大（超过 24MB）'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * 口令只用来决定「存在哪个文件」。
 * 本地单机工具，不做账号体系，也就不存口令原文——只存它的散列。
 */
function syncFileOf(pass) {
  const key = createHash('sha256').update('anime-log:' + pass).digest('hex')
  return path.join(SYNC_DIR, key.slice(0, 32) + '.json')
}

/**
 * 同一个口令的推送排队执行。
 *
 * 「读版本号 → 比对 → 写入」中间有 await（读文件），两台设备同时推时
 * 完全可能都读到旧版本号、都通过比对、先后写进去——后写的那份赢了，
 * 先写的那台却收到成功回执，它的改动就这么没了。
 * 进程内按文件串起来，一次只让一个走完这段。
 */
const pushLocks = new Map()

function withPushLock(file, fn) {
  const prev = pushLocks.get(file) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  pushLocks.set(file, next)
  return next.finally(() => {
    if (pushLocks.get(file) === next) pushLocks.delete(file)
  })
}

/* ---------- 优酷详情：同一剧集条目的集数和分集 ---------- */

const youkuCache = new Map()
const domesticScheduleCache = new Map()
const domesticScheduleRequests = new Map()

async function youkuShow(id, identityOnly = false) {
  const hit = youkuCache.get(id)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data

  const budget = within(12000)
  const load = async (vid, timeout) => {
    try {
      const r = await fetch(`https://v.youku.com/v_show/id_${vid}.html`, {
        headers: { 'User-Agent': UA, Referer: 'https://www.youku.com/' },
        signal: within(timeout, budget),
        redirect: 'error',
      })
      return r.ok ? parseYoukuShow(await r.text(), vid) : null
    } catch { return null }
  }
  const main = await load(id, 9000)
  if (!main) return hit?.data ?? null
  if (identityOnly) return { showId: main.showId }
  const result = await completeYoukuShow(main, (vid) => load(vid, 3000))
  rememberCached(youkuCache, id, { at: Date.now(), data: result }, 256)
  return result
}

/**
 * B 站扫码登录：比让用户抄 SESSDATA 体面得多，也是唯一能「自动拿到 cookie」的正路。
 * 浏览器里的 Cookie 是 HttpOnly，前端 JS 读不到；但走官方扫码流程，
 * 服务端在 poll 成功时能直接从 Set-Cookie 里拿到 SESSDATA。
 */
async function biliQrGenerate() {
  const r = await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
    headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com' },
    signal: AbortSignal.timeout(15000),
  })
  const j = await r.json()
  if (j.code !== 0 || !j.data?.url) throw new Error('生成二维码失败：' + (j.message || j.code))
  const image = await QRCode.toDataURL(j.data.url, { margin: 1, width: 240 })
  return { key: j.data.qrcode_key, image }
}

async function biliQrPoll(key) {
  const r = await fetch(
    `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`,
    {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com' },
      signal: AbortSignal.timeout(15000),
    },
  )
  const j = await r.json()
  const inner = j?.data?.code
  // 外层 code 表示「请求成功」，内层 data.code 才是扫码状态
  if (j.code === 0 && inner === 0) {
    const list = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []
    let sess =
      list.map((c) => c.split(';')[0]).find((c) => c.startsWith('SESSDATA=')) || ''
    let sessdata = sess ? sess.slice('SESSDATA='.length) : ''

    /*
     * getSetCookie 在部分 Node 版本 / 代理链路下拿不到 Cookie，
     * 这时 poll 仍然返回 code 0。原来这里直接回 state:'ok' + 空 sessdata，
     * 前端看到 `j.state === 'ok' && j.sessdata` 不成立就什么都不做——
     * 二维码一直挂着转，用户以为没登上，其实早登上了。
     *
     * 兜底：成功响应里的 data.url 本身就带 SESSDATA 查询参数，从那儿再捞一次。
     */
    if (!sessdata) {
      try {
        const u = new URL(String(j.data?.url || ''))
        sessdata = u.searchParams.get('SESSDATA') || ''
      } catch {
        /* data.url 不存在就继续走下面的失败分支 */
      }
    }

    // 两条路都拿不到，就得如实说「没拿到凭证」，让前端提示手动粘贴，而不是假装成功
    if (!sessdata) {
      return {
        state: 'no-token',
        error: '扫码确认了，但没取到 SESSDATA。请用下面的输入框手动粘贴一次。',
      }
    }
    return { state: 'ok', sessdata }
  }
  if (inner === 86090) return { state: 'scanned' }
  if (inner === 86038) return { state: 'expired' }
  if (inner === 86101) return { state: 'waiting' }
  return { state: 'waiting', detail: j?.message || '' }
}

/**
 * 验证一份 SESSDATA 到底有没有用。
 *
 * 只打 nav 这一个只读接口：isLogin 为真、且能拿到用户名，才算真的登录上了。
 * 没有这一步，用户填错了也只会看到「已填写凭证」，然后搜索照样 -111，
 * 完全不知道问题出在凭证本身。
 */
async function biliMe(sessdata) {
  if (!sessdata) return { ok: true, isLogin: false }
  const a = await ensureAuth(sessdata, true)
  return {
    ok: true,
    isLogin: !!a.signedIn,
    uname: a.uname,
    face: a.face,
    mid: a.mid,
  }
}

function validPass(pass) {
  return typeof pass === 'string' && pass.trim().length >= 4
}

/** 缺失才代表空库；读权限、磁盘故障和损坏不能默认为空。 */
async function readSyncFile(file) {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!data || data.app !== 'anime-log' || !Array.isArray(data.works) ||
        !Array.isArray(data.seasons) || !Array.isArray(data.logs) ||
        (data.graves != null && !Array.isArray(data.graves)) ||
        !validJournalVersion(data) || (data.mediaShelf !== undefined && !validMediaShelf(data.mediaShelf))) throw new Error('快照格式不对')
    return data
  } catch (e) {
    if (e?.code === 'ENOENT') return null
    throw e
  }
}

/** 只有本机（loopback）算「自己人」：调试口据此拒绝局域网调用 */
function isLoopback(req) {
  const addr = req.socket?.remoteAddress || ''
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

/*
 * 同步口令的失败限流。
 *
 * 口令最短只要求 4 位（一万种组合），而它决定了「数据存在哪个文件」。
 * 原来对失败次数没有任何限制：同一网络里跑个脚本，几分钟就能把口令空间试完。
 * 这里按来源 IP 记失败——10 分钟内错 8 次，锁 10 分钟；成功一次立刻清零。
 * 锁的是「猜」，不是「用」：口令对了的人永远碰不到这条规则。
 */
const SYNC_FAIL_WINDOW = 10 * 60_000
const SYNC_FAIL_MAX = 8
const syncFails = new Map()

function syncLockedFor(req) {
  const s = syncFails.get(req.socket?.remoteAddress || 'unknown')
  if (!s || s.blockedUntil <= Date.now()) return 0
  return s.blockedUntil - Date.now()
}

function noteSyncFail(req) {
  const k = req.socket?.remoteAddress || 'unknown'
  const now = Date.now()
  // 条目按 IP 存，长跑几个月也就几十个；超过 200 个才清一次，避免无界增长
  if (syncFails.size > 200) {
    for (const [ip, s] of syncFails) {
      if (s.blockedUntil <= now && now - s.first > SYNC_FAIL_WINDOW) syncFails.delete(ip)
    }
  }
  const s = syncFails.get(k)
  if (!s || now - s.first > SYNC_FAIL_WINDOW) {
    syncFails.set(k, { count: 1, first: now, blockedUntil: 0 })
    return
  }
  s.count += 1
  if (s.count >= SYNC_FAIL_MAX) {
    s.blockedUntil = now + SYNC_FAIL_WINDOW
    s.count = 0
    s.first = now
  }
}

function clearSyncFail(req) {
  syncFails.delete(req.socket?.remoteAddress || 'unknown')
}

/** 把增量按 id 并进云端已有的快照：同 id 用新的替换，别的一律不动 */
function mergeInto(base, delta) {
  const byId = (cur, next) => {
    const map = new Map((cur || []).filter((x) => x?.id).map((x) => [x.id, x]))
    for (const x of next || []) if (x?.id) map.set(x.id, x)
    return [...map.values()]
  }
  const graves = (cur, next) => {
    const key = (g) => `${g?.kind || 'work'}:${g?.id}`
    const map = new Map((cur || []).filter((g) => g?.id).map((g) => [key(g), g]))
    for (const g of next || []) if (g?.id) map.set(key(g), g)
    return [...map.values()]
  }
  return {
    ...(base || {}),
    app: base?.app || delta?.app,
    version: base?.version || delta?.version,
    works: byId(base?.works, delta?.works),
    seasons: byId(base?.seasons, delta?.seasons),
    logs: byId(base?.logs, delta?.logs),
    graves: graves(base?.graves, delta?.graves),
  }
}

function clientSignal(res) {
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  return controller.signal
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost')
    if (trial && !allowTrialRequest(req, res, url)) return
    // Cloudflare 入口只转发页面和设备配对，不开放原有落盘同步、登录或诊断接口。
    const publicPeer = !trial && (peerTunnel.isPublicHost(String(req.headers.host || '').toLowerCase()) ||
      Boolean(req.headers['cf-ray'] && req.headers['cf-connecting-ip']))
    if (publicPeer) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('Referrer-Policy', 'no-referrer')
    }
    if (publicPeer && ((url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/peer/') && url.pathname !== '/api/health') || url.pathname === '/dump.html')) {
      return send(res, 403, { ok: false, error: '此公网入口仅用于设备配对同步' })
    }
    const pwaPeer = publicPeer && req.headers.origin === 'https://ibo77-ido.github.io' &&
      ['/api/peer/join', '/api/peer/say', '/api/peer/recv'].includes(url.pathname)
    if (pwaPeer) {
      res.setHeader('Access-Control-Allow-Origin', 'https://ibo77-ido.github.io')
      res.setHeader('Vary', 'Origin')
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' })
        return res.end()
      }
    }
    if (url.pathname.startsWith('/api/') && !pwaPeer) {
      const { origin, host, 'sec-fetch-site': site } = req.headers
      if (site === 'cross-site' || (origin && origin !== `http://${host}` && origin !== `https://${host}`)) {
        return send(res, 403, { ok: false, error: '只允许番账页面调用接口' })
      }
    }
    if (assistantRoutes.has(url.pathname)) {
      if (trial || !isLocalAssistantRequest(req)) return send(res, 403, { ok: false, error: '模型配置和连接仅在本机地址可用' })
      const route = url.pathname.split('/').at(-1)
      const signal = clientSignal(res)
      let streaming = false
      const emit = (type, data) => { if (!res.destroyed) res.write(JSON.stringify({ type, ...data }) + '\n') }
      try {
        if (route === 'status' && req.method === 'GET') {
          const cloud = await cloudSettings.read()
          return send(res, 200, { ...assistant.status(), cloud, modelUsage: true, appActions: true, imageInput: true, imageMaxCount: assistantImageMaxCount })
        }
        if (route === 'cloud-settings' && req.method === 'DELETE') {
          return send(res, 200, { ok: true, cloud: await cloudSettings.remove() })
        }
        const method = route === 'cloud-settings' ? 'PUT' : 'POST'
        if (route === 'status' || req.method !== method) return send(res, 405, { ok: false, error: '请求方法不支持' })
        const limit = route === 'step' ? 8 * 1024 * 1024 + 64 * 1024 : 8192
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '') || Number(req.headers['content-length']) > limit) {
          return send(res, 400, { ok: false, error: `需要小于 ${limit / 1024} KB 的 JSON 请求` })
        }
        const input = await readBody(req, limit)
        signal.throwIfAborted()
        if (route === 'cloud-settings') return send(res, 200, { ok: true, cloud: await cloudSettings.save(input) })
        if (route === 'step' && Buffer.byteLength(JSON.stringify({ ...input, image: undefined, images: undefined })) > 64 * 1024) return send(res, 400, { ok: false, error: '对话文字超过大小上限' })
        if (input?.engine === 'cloud') await cloudSettings.read()
        signal.throwIfAborted()
        if ((route === 'step' || route === 'research') && (typeof input?.turnId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.turnId))) {
          return send(res, 400, { ok: false, error: '缺少有效的对话轮次，请重新发送' })
        }
        if (route === 'research') {
          const result = await assistantResearch.run(input, signal, input.turnId)
          if (!res.destroyed) return send(res, 200, result)
          return
        }
        if (route === 'models' || route === 'test') {
          if (probingAssistant) return send(res, 429, { ok: false, error: '正在检查本地模型，请稍后再试' })
          const cloud = input?.engine === 'cloud'
          const cloudProvider = cloud ? getCloudProvider() : null
          if (cloud && (route === 'models' || !cloudProvider || input.modelConfig !== undefined)) return send(res, 400, { ok: false, error: '请在 AI 设置中配置云端模型并保存' })
          const config = input?.modelConfig === undefined ? defaultAssistantConnection : parseAssistantConnection(input.modelConfig, { requireModel: route === 'test' })
          if (!cloud && !config) return send(res, 400, { ok: false, error: route === 'models' ? '请填写有效的本机服务地址' : '请填写有效的本机服务地址和模型 ID' })
          probingAssistant = true
          try {
            const timeout = AbortSignal.any([signal, AbortSignal.timeout(route === 'test' ? 30000 : 5000)])
            if (route === 'models') return send(res, 200, { ok: true, models: await listChatModels(config, timeout, fetchLocalAssistant) })
            const started = Date.now()
            let streamed = false
            const test = createAssistant(cloud ? cloudProvider : providerForConfig(config))
            const vision = input?.vision === true ? assistantVisionProbe() : null
            const result = await test.step({ text: vision?.text ?? '这是连接测试，请只回答「番账模型连接成功」。', ...(vision && { image: vision.image }), final: true, history: [], observations: [] }, timeout,
              input?.streaming === false ? undefined : progress => { if (progress.stage === 'receiving') streamed = true })
            const answer = result.next.kind === 'answer' ? result.next.args.message : ''
            if (vision ? answer.replace(/[^红绿蓝黄]/g, '') !== vision.expected : !answer.includes('番账模型连接成功')) {
              return send(res, 422, { ok: false, error: vision ? '模型有响应，但没有正确识别测试图。请检查所选模型和网关是否支持图像输入。' : '已收到模型响应，但它未通过番账的结构化兼容性测试', ...(result.usage && { usage: result.usage }) })
            }
            return send(res, 200, { ok: true, model: result.model, streamed, ...(vision && { vision: true }), milliseconds: Date.now() - started, ...(result.usage && { usage: result.usage }) })
          } finally { probingAssistant = false }
        }
        const wantStream = (route === 'step' || input?.contract === 2) && req.headers.accept?.includes('application/x-ndjson')
        const result = await (route === 'step' ? assistant.step : assistant.interpret)(input, signal, wantStream ? (progress) => {
          if (!streaming) {
            streaming = true
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
          }
          emit('progress', progress)
        } : undefined)
        if (!res.destroyed) {
          if (!streaming) return send(res, 200, result)
          emit('result', result)
          res.end()
        }
      } catch (error) {
        if (!res.destroyed) {
          const message = error.name === 'TimeoutError' ? '模型连接超时' : error.status || error.message === '请求体不是合法 JSON' ? error.message : '模型或配置服务暂不可用，请检查设置后重试'
          const usage = error.usage ? { usage: error.usage } : {}
          if (!streaming) return send(res, error.status ?? 502, { ok: false, error: message, ...usage })
          emit('error', { error: message, status: error.status ?? 502, ...usage })
          res.end()
        }
      }
      return
    }

    if (url.pathname === '/api/health') {
      return send(res, 200, { ok: true, at: Date.now(), ...(process.env.ANIME_LOG_DESKTOP_INSTANCE ? { desktopInstance: process.env.ANIME_LOG_DESKTOP_INSTANCE } : {}) })
    }

    if (url.pathname === '/api/media/search') {
      if (req.method !== 'GET') return send(res, 405, { state: 'invalid', items: [] })
      const kind = url.searchParams.get('kind'), source = url.searchParams.get('source')
      const q = url.searchParams.get('q') || ''
      const { requestMedia } = await import('../shared/media-discovery.mjs')
      const stopped = new AbortController()
      res.once('close', () => stopped.abort())
      const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(4650)])
      const personal = source === 'weread' || source === 'wereadNovel'
      if (personal && (trial || !isLocalAssistantRequest(req) || req.headers['x-anime-log-source'] !== 'weread')) {
        return send(res, 403, { state:'blocked',items:[] })
      }
      const result = personal
        ? await (await import('./media-weread.mjs')).requestWeread(kind, q, signal, process.env, fetch, source)
        : await requestMedia(kind, q, source, signal, fetch,
          'ibo77-ido/anime-log/0.4.0-rc.2 (https://github.com/ibo77-ido/anime-log)')
      if (!res.destroyed) {
        res.setHeader('Cache-Control', 'no-store')
        send(res, 200, result)
      }
      return
    }
    if (url.pathname === '/api/bili/search') {
      const kw = (url.searchParams.get('kw') || '').trim()
      if (!kw) return send(res, 400, { ok: false, error: '缺少关键词 kw' })
      // 前端可选地带上自己的 SESSDATA；只用于换取真实 wbi key，做只读请求
      const sessdata = trial ? '' : String(req.headers['x-bili-session'] || '')
      const signal = within(17500, clientSignal(res))
      const { items, usedQuery } = await searchBiliCatalog(kw, async (keyword) => {
        signal.throwIfAborted()
        const raw = await biliSearch(keyword, sessdata, signal)
        return raw.map(normalize).filter((item) => item.seasonId && item.title)
      }, (id) => biliCatalogDetail(id, signal))
      items.sort((a, b) => titleMatchGrade(kw, b) - titleMatchGrade(kw, a) || rankItem(b) - rankItem(a))
      return send(res, 200, { ok: true, count: items.length, items, usedQuery })
    }

    if (url.pathname === '/api/bili/qr') {
      try {
        const qr = await biliQrGenerate()
        return send(res, 200, { ok: true, ...qr })
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    if (url.pathname === '/api/bili/qr/poll') {
      const key = (url.searchParams.get('key') || '').trim()
      if (!key) return send(res, 400, { ok: false, error: '缺少 key' })
      try {
        const st = await biliQrPoll(key)
        return send(res, 200, { ok: true, ...st })
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    // 验证一份 SESSDATA 是否真的能登录：设置面板点「验证」时调
    if (url.pathname === '/api/bili/me') {
      const s = String(req.headers['x-bili-session'] || '').trim()
      try {
        const me = await biliMe(s)
        return send(res, 200, me)
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    // 清除凭证：把服务端按账号缓存的 wbi key 一起丢掉，否则退登后还在用旧身份
    if (url.pathname === '/api/bili/forget') {
      const s = String(req.headers['x-bili-session'] || '').trim()
      if (s) {
        const k = biliIdentity(s)
        authCache.delete(k)
        for (const ck of searchCache.keys()) {
          if (ck.startsWith(`${k}:`)) searchCache.delete(ck)
        }
      }
      return send(res, 200, { ok: true })
    }

    if (url.pathname === '/api/tencent/search') {
      const kw = (url.searchParams.get('kw') || '').trim()
      if (!kw || kw.length > 100) return send(res, 400, { ok: false, error: '请输入 1 到 100 字的关键词' })
      try {
        const items = await tencentSearch(kw, clientSignal(res))
        return send(res, 200, { ok: true, count: items.length, items })
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    if (url.pathname === '/api/iqiyi/search') {
      const kw = (url.searchParams.get('kw') || '').trim()
      if (!kw) return send(res, 400, { ok: false, error: '缺少关键词 kw' })
      const items = await iqiyiSearch(kw, clientSignal(res))
      return send(res, 200, { ok: true, count: items.length, items })
    }

    /*
     * 优酷详情。只允许优酷的域名——这个接口会替客户端发请求，
     * 不限定 host 就等于给了别人一个任意 URL 的代理（SSRF）。
     */
    if (url.pathname === '/api/youku/show') {
      const raw = url.searchParams.get('u') || ''
      let target
      try {
        target = new URL(raw)
      } catch {
        return send(res, 400, { ok: false, error: '链接格式不对' })
      }
      if (target.protocol !== 'https:' || target.username || target.password || target.port || !/^(v|m)\.youku\.com$/.test(target.hostname)) {
        return send(res, 400, { ok: false, error: '只支持优酷的剧集链接' })
      }
      const id = youkuVideoId(target.pathname)
      if (!id) return send(res, 400, { ok: false, error: '只支持优酷的剧集链接' })
      const d = await youkuShow(id, url.searchParams.get('identity') === '1')
      if (!d) return send(res, 502, { ok: false, error: '没读取到优酷条目详情' })
      return send(res, 200, { ok: true, ...d })
    }

    /*
     * 腾讯详情。只接受专辑 cid，不接受任意 URL——
     * 服务端替客户端发请求，放开 URL 就等于开了个 SSRF 代理。
     */
    if (url.pathname === '/api/tencent/show') {
      const cid = (url.searchParams.get('cid') || '').trim()
      if (!/^[A-Za-z0-9]{5,40}$/.test(cid)) {
        return send(res, 400, { ok: false, error: '腾讯专辑编号不对' })
      }
      try {
        const d = await tencentShow(cid, clientSignal(res), url.searchParams.get('summary') === '1')
        if (!d) return send(res, 502, { ok: false, error: '没读取到腾讯条目详情' })
        return send(res, 200, { ok: true, ...d })
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    /* 爱奇艺详情：只接受数字专辑 id，同样不开放任意 URL */
    if (url.pathname === '/api/iqiyi/show') {
      const aid = (url.searchParams.get('aid') || '').trim()
      if (!/^\d{1,20}$/.test(aid)) {
        return send(res, 400, { ok: false, error: '爱奇艺专辑编号不对' })
      }
      try {
        const keyword = (url.searchParams.get('kw') || '').trim().slice(0, 120)
        const d = await iqiyiShow(aid, clientSignal(res), keyword)
        if (!d) return send(res, 502, { ok: false, error: '没读取到爱奇艺条目详情' })
        return send(res, 200, { ok: true, ...d })
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    if (url.pathname === '/api/bgm/search') {
      const kw = (url.searchParams.get('kw') || '').trim()
      if (!kw) return send(res, 400, { ok: false, error: '缺少关键词 kw' })
      const typo = url.searchParams.get('typo') === '1'
      const signal = clientSignal(res)
      try {
        const items = await shareBangumiSearch(`${typo ? 'typo' : 'normal'}:${kw}`, signal,
          (sharedSignal) => bangumiSearch(kw, sharedSignal, typo))
        if (!signal.aborted) return send(res, 200, { ok: true, count: items.length, items })
      } catch (e) {
        if (!signal.aborted) return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
      return
    }

    if (url.pathname === '/api/platform/schedule') {
      const source = url.searchParams.get('source')
      if (!['iqiyi', 'tencent', 'youku'].includes(source)) return send(res, 400, { ok: false, error: '缺少有效来源' })
      const cached = domesticScheduleCache.get(source)
      const maxAge = cached?.partial ? 60_000 : 5 * 60_000
      if (cached && Date.now() - cached.fetchedAt < maxAge) return send(res, 200, { ok: true, ...cached })
      let pending = domesticScheduleRequests.get(source)
      if (!pending) {
        pending = fetchDomesticSchedule(source, fetchSmart).then((schedule) => {
          const snapshot = { ...schedule, fetchedAt: Date.now() }
          domesticScheduleCache.set(source, snapshot)
          return snapshot
        }).finally(() => domesticScheduleRequests.delete(source))
        domesticScheduleRequests.set(source, pending)
      }
      try {
        const snapshot = await pending
        return send(res, 200, { ok: true, ...snapshot })
      } catch {
        if (cached) return send(res, 200, { ok: true, ...cached, stale: true })
        return send(res, 502, { ok: false, error: '暂时读不到平台排期' })
      }
    }

    if (url.pathname === '/api/bili/timeline') {
      const signal = clientSignal(res)
      if (biliTimelineCache && Date.now() - biliTimelineCache.fetchedAt < 5 * 60_000) {
        return send(res, 200, { ok: true, ...biliTimelineCache })
      }
      try {
        const calendar = await fetchBiliTimeline(signal, fetchSmart)
        biliTimelineCache = { ...calendar, fetchedAt: Date.now() }
        return send(res, 200, { ok: true, ...biliTimelineCache })
      } catch (e) {
        if (!signal.aborted) {
          if (biliTimelineCache) return send(res, 200, { ok: true, ...biliTimelineCache, stale: true })
          return send(res, 502, { ok: false, error: String(e?.message || e) })
        }
      }
      return
    }

    if (url.pathname === '/api/bili/season') {
      const id = url.searchParams.get('id')
      if (!id) return send(res, 400, { ok: false, error: '缺少 id' })
      try {
        const detail = await biliSeasonDetail(id)
        return send(res, 200, { ok: true, ...detail })
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    if (url.pathname === '/api/bgm/subject') {
      const id = url.searchParams.get('id')
      if (!id) return send(res, 400, { ok: false, error: '缺少 id' })
      try {
        const detail = await bangumiSubject(id, clientSignal(res))
        return send(res, 200, { ok: true, ...detail })
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
    }

    /*
     * 发现页读取：每日放送 + 高分/新作分页。
     *
     * 这两类数据都被外站网页包在 HTML 里，直接开网页每次都要等 Anubis；
     * 这里只取 JSON，前端缓存后第二次就直接出封面墙。
     */
    if (url.pathname === '/api/bgm/calendar' || url.pathname === '/api/bgm/browse') {
      const signal = clientSignal(res)
      try {
        if (url.pathname === '/api/bgm/calendar') {
          const cached = bgmDiscoverCache.get('calendar')
          if (cached && Date.now() - cached.at < 30 * 60_000) {
            return send(res, 200, { ok: true, cached: true, days: cached.days, fetchedAt: cached.at })
          }
          let days = await fetchBgmJson(BGM_SOURCES[0], '/calendar', 12000, within(15000, signal))
          if (!Array.isArray(days)) {
            days = await fetchBgmJson(BGM_SOURCES[1], '/calendar', 12000, within(15000, signal))
          }
          if (!Array.isArray(days)) throw new Error('Bangumi 每日放送没读到')
          const fetchedAt = Date.now()
          rememberCached(bgmDiscoverCache, 'calendar', { at: fetchedAt, days }, 8)
          return send(res, 200, { ok: true, cached: false, days, fetchedAt })
        }

        const rawSort = url.searchParams.get('sort')
        const tags = [...new Set(url.searchParams.getAll('tag').map(tag => tag.trim().slice(0, 20)).filter(Boolean))].slice(0, 2)
        const heat = tags.length > 0 || rawSort === 'heat'
        const sort = rawSort === 'date' ? 'date' : 'rank'
        const limit = 24
        const rawOffset = Number(url.searchParams.get('offset') || 0)
        const offset = Number.isSafeInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0
        if (heat) {
          const page = await browseBgmHeat(tags, offset, signal)
          if (page && !signal.aborted) return send(res, 200, { ok: true, ...page })
          return
        }
        const key = `browse:${sort}:${offset}`
        const cached = bgmDiscoverCache.get(key)
        if (cached && Date.now() - cached.at < 10 * 60_000) {
          return send(res, 200, { ok: true, cached: true, ...cached.page })
        }

        const route = `/v0/subjects?type=2&sort=${sort}&limit=${limit}&offset=${offset}`
        let json = await fetchBgmJson(BGM_SOURCES[0], route, 12000, within(15000, signal))
        if (!Array.isArray(json?.data)) {
          json = await fetchBgmJson(BGM_SOURCES[1], route, 12000, within(15000, signal))
        }

        if (!Array.isArray(json?.data)) throw new Error('Bangumi 浏览列表没读到')
        const page = { total: Number(json.total) || 0, limit, offset, tags, items: json.data }
        rememberCached(bgmDiscoverCache, key, { at: Date.now(), page }, 24)
        return send(res, 200, { ok: true, cached: false, ...page })
      } catch (e) {
        if (!signal.aborted) return send(res, 502, { ok: false, error: String(e?.message || e) })
      }
      return
    }

    // 批量取 Bangumi 真实 tags：体检面板判断「哪些季是番外、被并进正片」用
    if (url.pathname === '/api/bgm/tags') {
      const ids = (url.searchParams.get('ids') || '')
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((x) => Number.isFinite(x) && x > 0)
        .slice(0, 60)
      const signal = clientSignal(res)
      const pairs = await Promise.all(ids.map(async (id) => [id, await bgmMeta(id, { region: true }, signal)]))
      return send(res, 200, {
        ok: true,
        tags: Object.fromEntries(pairs.map(([id, m]) => [id, m.tags])),
        regions: Object.fromEntries(pairs.map(([id, m]) => [id, m.region])),
        failed: pairs.filter(([, m]) => m.failed).map(([id]) => id),
      })
    }

    /*
     * 批量核对：这批 Bangumi 条目的真名 + tags + 是不是独立作品。
     *
     * 体检要回答的问题是「库里这条季到底是什么」，而库里的季名正是要核对的东西，
     * 拿它当证据等于自证。所以统一在这一处按数据源判，前端只负责展示。
     */
    if (url.pathname === '/api/bgm/meta') {
      const ids = (url.searchParams.get('ids') || '')
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((x) => Number.isFinite(x) && x > 0)
        .slice(0, 60)
      const failed = []
      const pairs = await Promise.all(
        ids.map(async (id) => {
          const m = await bgmMeta(id)
          // 没问到就明确列出来：调用方据此标「部分」，而不是当成「不是番外」
          if (m.failed) failed.push(id)
          return [id, { title: m.title, tags: m.tags, standalone: isStandalone(m.title, m.tags, m.platform), failed: m.failed }]
        })
      )
      return send(res, 200, { ok: true, items: Object.fromEntries(pairs), failed })
    }

    if (url.pathname === '/api/img') {
      const u = url.searchParams.get('u')
      if (!u) return send(res, 400, { ok: false, error: '缺少 u' })
      try {
        return await serveCachedImage(u, res)
      } catch (e) {
        res.writeHead(502)
        return res.end(String(e?.message || e))
      }
    }

    /*
     * 排查用：把浏览器里的全库落到 data/dump.json。
     * IndexedDB 只在浏览器侧，服务端看不到；用户点开 /dump.html 读库后 POST 过来。
     * 只写这一个固定文件，不执行内容，排查完可连同 dump.html 一起删掉。
     *
     * 只允许本机调用。原来它没有任何鉴权：一旦按 `prod:lan` 或 run-server.cmd
     * 监听 0.0.0.0，同一个 WiFi 下谁都能 POST 一次把这份文件覆盖掉。
     * 手机访问、口令同步都不受影响——限的只是这条写入磁盘的调试口。
     */
    if (url.pathname === '/api/_dump') {
      if (process.env.ANIME_LOG_ENABLE_DUMP !== '1') return send(res, 404, { ok: false, error: '诊断导出未开启' })
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
      if (!isLoopback(req)) return send(res, 403, { ok: false, error: '这个接口只允许在本机调用' })
      const body = await readBody(req)
      if (!Array.isArray(body?.works)) return send(res, 400, { ok: false, error: '格式不对' })
      const file = path.resolve('data', 'dump.json')
      await fs.mkdir(path.dirname(file), { recursive: true })
      const text = JSON.stringify(body, null, 1)
      await fs.writeFile(file, text)
      return send(res, 200, { ok: true, file, size: text.length })
    }

    /*
     * 设备同步：只做会合与转发，不落盘。
     * 房间、成员、消息全在内存里，15 分钟过期；两台设备直接交换快照，
     * 服务端既不保管番库，也不参与合并。
     */
    if (url.pathname.startsWith('/api/peer/')) {
      if (url.pathname === '/api/peer/probe') return send(res, 200, { ok: true, id: peerTunnel.id })
      /*
       * 公网入口的就绪状态。启动器靠它决定「现在开浏览器」还是「再等一会儿」——
       * 隧道没起来时二维码里只有局域网地址，外面的手机根本连不上，
       * 让用户扫到那张码等于骗人。
       */
      if (url.pathname === '/api/peer/tunnel') {
        return send(res, 200, {
          ok: true,
          wanted: Boolean(!trial && peerTunnel.started),
          ready: Boolean(peerTunnel.url),
          url: peerTunnel.url,
          temporary: peerTunnel.temporary,
        })
      }
      const lanAddress = !publicPeer && HOST === '0.0.0.0' && ['/api/peer/room', '/api/peer/invites'].includes(url.pathname) ? lanAddresses()[0] : undefined
      return await handlePeer(req, res, url, { send, readBody, lanAddress, publicPeer, publicUrl: peerTunnel.url, temporary: peerTunnel.temporary, pwaUrl: process.env.ANIME_LOG_DESKTOP_APP === '1' ? 'https://ibo77-ido.github.io/anime-log/' : undefined })
    }

    if (url.pathname === '/api/sync/pull') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
      const wait = syncLockedFor(req)
      if (wait) {
        return send(res, 429, {
          ok: false,
          error: `口令错误次数太多，${Math.ceil(wait / 60000)} 分钟后再试`,
        })
      }
      const body = await readBody(req)
      if (!validPass(body?.key)) {
        noteSyncFail(req)
        return send(res, 400, { ok: false, error: '口令至少 4 位' })
      }
      clearSyncFail(req)
      const file = syncFileOf(body.key)
      const since = Number(body.since) || 0
      const knownRev = body.rev == null ? null : Number(body.rev)
      /*
       * 主文件读不成 JSON 时退到上一次的备份。
       * 两个都坏才报错——报错比返回 null 安全：返回 null 会让客户端以为云端是空的，
       * 接着把自己的快照推上去，把唯一那份坏数据彻底盖掉。
       */
      let failed = false
      for (const src of [file, file + '.bak']) {
        try {
          const data = await readSyncFile(src)
          if (!data) continue
          const rev = Number(data?.rev) || 0
          // 备份只用于取回记录，不冒充当前版本；强制返回全量。
          if (src !== file) return send(res, 200, { ok: true, snapshotVersion: 2, data, at: data.savedAt ?? null, rev })
          /*
           * 版本号和客户端手上的一样：这一版它已经有了，不用再传一遍。
           * 十万条日志时整份快照接近 10 MB，而这里每 45 秒问一次——
           * 「没变化」时省下的正是这 10 MB。
           */
          if (knownRev != null && knownRev === rev) {
            return send(res, 200, {
              ok: true, snapshotVersion: 2,
              data: null,
              unchanged: true,
              at: data?.savedAt ?? null,
              rev,
            })
          }
          /*
           * 增量拉取：只回 since 之后动过的记录。
           * 客户端的合并本来就是「按 id 逐条比新旧」，喂它一份部分快照是安全的；
           * 没被提到的记录不会被删——这里绝不能顺手做「对账删除」。
           */
          if (since > 0) {
            return send(res, 200, {
              ok: true, snapshotVersion: 2,
              data: sliceSince(data, since),
              partial: true,
              at: data?.savedAt ?? null,
              rev,
            })
          }
          return send(res, 200, {
            ok: true, snapshotVersion: 2,
            data,
            at: data?.savedAt ?? null,
            // 老文件没有 rev：当成第 0 版，下一次推会升到 1
            rev,
          })
        } catch {
          failed = true
        }
      }
      if (!failed) return send(res, 200, { ok: true, snapshotVersion: 2, data: null, at: null, rev: 0 })
      return send(res, 502, {
        ok: false,
        error: '云端那份读不出来（文件损坏）。先别推，去 data/sync/ 看看那两个文件',
      })
    }

    if (url.pathname === '/api/sync/push') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
      const wait = syncLockedFor(req)
      if (wait) {
        return send(res, 429, {
          ok: false,
          error: `口令错误次数太多，${Math.ceil(wait / 60000)} 分钟后再试`,
        })
      }
      const body = await readBody(req)
      if (!validPass(body?.key)) {
        noteSyncFail(req)
        return send(res, 400, { ok: false, error: '口令至少 4 位' })
      }
      clearSyncFail(req)
      const data = body.data
      if (!data || data.app !== 'anime-log' || !Array.isArray(data.works) ||
          !Array.isArray(data.seasons) || !Array.isArray(data.logs) ||
          (data.graves != null && !Array.isArray(data.graves)) ||
          !validJournalVersion(data) || (data.mediaShelf !== undefined && !validMediaShelf(data.mediaShelf))) {
        return send(res, 400, { ok: false, error: '快照格式不对' })
      }
      await fs.mkdir(SYNC_DIR, { recursive: true })
      const file = syncFileOf(body.key)

      /*
       * 乐观并发：客户端推之前先拉过，会带上那份的版本号 baseRev。
       * 现在文件里的版本号对不上，说明「拉完到推上去」这段时间里另一台设备推过，
       * 这份快照没看见对方的改动——直接写会把对方的新记录整份盖掉。
       * 回 409 让客户端重拉一次再推，而不是默默覆盖。
       */
      return await withPushLock(file, async () => {
        let current
        try {
          current = await readSyncFile(file)
          if (!current && await readSyncFile(file + '.bak')) throw new Error('缺少主文件')
        } catch {
          return send(res, 502, { ok: false, error: '云端主文件不可用，已停止写入，请检查备份' })
        }
        const curRev = Number(current?.rev) || 0
        const baseRev = Number(body.baseRev) || 0
        if (curRev !== baseRev) {
          return send(res, 409, {
            ok: false,
            error: '云端已被另一台设备更新',
            code: 'conflict',
            rev: curRev,
          })
        }

        const merged = current && Number(body.since) > 0 ? mergeInto(current, data) : data
        // 旧版全量推送不含书架。删除/恢复由记录时间戳表示，不能用缺席或过时行覆盖。
        if (current?.mediaShelf || data.mediaShelf) {
          try { merged.mediaShelf = projectShelf(current?.mediaShelf ?? [], data.mediaShelf ?? []) }
          catch { return send(res, 400, { ok: false, error: '书架作品身份冲突，请核对本机记录' }) }
        }
        if (current?.journal && !data.journal) {
          return send(res, 400, { ok: false, error: '远端已使用新版个人记录，请先升级客户端并同步' })
        }
        if (data.journal) {
          try {
            merged.journal = mergeJournal(current?.journal, data.journal)
            merged.version = 2
          } catch { return send(res, 400, { ok: false, error: '个人记录存在冲突，已停止写入' }) }
        }
        const payload = { ...merged, savedAt: Date.now(), rev: curRev + 1 }
        // 留一份上一次的：写坏了还有的退（copyFile 不产生空窗，rename 才是原子替换）
        if (current) await fs.copyFile(file, file + '.bak')
        // 先写临时文件再改名，避免写一半断电留下坏文件
        const tmp = file + '.tmp'
        await fs.writeFile(tmp, JSON.stringify(payload))
        await fs.rename(tmp, file)
        return send(res, 200, { ok: true, at: payload.savedAt, rev: payload.rev })
      })
    }

    // 不是接口：dist 在就当静态页面伺候（生产模式），没有 dist 才回 404
    if (req.method === 'GET') {
      if (url.pathname === '/dump.html') {
        if (process.env.ANIME_LOG_ENABLE_DUMP !== '1' || !isLoopback(req)) {
          return send(res, 404, { ok: false, error: '诊断导出未开启' })
        }
      }
      if (await serveStatic(req, res, url.pathname)) return
    }
    send(res, 404, { ok: false, error: '没有这个接口' })
  } catch (e) {
    if (!res.headersSent) send(res, 502, { ok: false, error: trial ? '服务暂时不可用' : String(e?.message || e) })
  }
})

/* ---------- 生产模式：直接吐 dist，不开 vite ---------- */

const DIST = path.resolve('dist')
const gzipAsset = promisify(gzip)
const compressedAssets = new Map()
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

/**
 * 常驻跑的时候不需要 vite：开发服务器开着 300ms 的轮询 watcher，
 * 长期挂机纯烧 CPU（之前那个僵尸 vite 烧过 2400 秒）。dist 存在的话，
 * 同一个进程里页面 + /api 一起出。
 */
async function serveStatic(req, res, pathname) {
  let rel
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    return false
  }
  // 归一化后必须还落在 dist 里，防 %2e%2e 这类路径穿越
  const file = path.resolve(DIST, rel.replace(/^[/\\]+/, ''))
  if (file !== DIST && !file.startsWith(DIST + path.sep)) return false

  const stat = await fs.stat(file).catch(() => null)
  if (pathname !== '/' && !stat?.isFile()) return false
  const target = stat?.isFile() ? file : path.join(DIST, 'index.html')
  let body = await fs.readFile(target).catch(() => null)
  if (!body) return false

  const hashedAsset = /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(path.relative(DIST, target).split(path.sep).join('/'))
  const headers = {
    'Content-Type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
    // 入口页仍每次读取，只有内容带哈希的构建文件可以长期缓存。
    'Cache-Control': hashedAsset && !trial ? 'public, max-age=31536000, immutable' : 'no-store',
  }
  if (hashedAsset && body.length >= 1024) {
    headers.Vary = 'Accept-Encoding'
    const gzipAccepted = String(req.headers['accept-encoding'] ?? '').split(',').some((directive) => {
      const [encoding, weight] = directive.trim().toLowerCase().split(/\s*;\s*/, 2)
      if (encoding !== 'gzip') return false
      const quality = weight == null ? 1 : Number(weight.match(/^q\s*=\s*(\d+(?:\.\d*)?|\.\d+)$/)?.[1])
      return quality > 0 && quality <= 1
    })
    if (gzipAccepted) {
      let compressed = compressedAssets.get(target)
      if (!compressed) {
        compressed = gzipAsset(body).catch(() => {
          compressedAssets.delete(target)
          return null
        })
        rememberCached(compressedAssets, target, compressed, 32)
      }
      const bytes = await compressed
      if (bytes && bytes.length < body.length) {
        body = bytes
        headers['Content-Encoding'] = 'gzip'
      }
    }
  }
  res.writeHead(200, { ...headers, 'Content-Length': body.length })
  res.end(body)
  return true
}

/**
 * 局域网模式下把可用的 IPv4 都列出来。
 * 排除 198.18.0.0/15 —— 那是 Clash TUN 的 fake-IP 段，手机连上去也不会通；
 * 也排除 WSL/Hyper-V/VMware 的虚拟网卡，它们的地址只有本机自己认得，
 * 打出来只会让人对着一个连不通的地址试半天。
 */
const VIRTUAL_IFACE = /vEthernet|VMware|VirtualBox|Loopback|Bluetooth|Hyper-V|WSL|Tailscale|ZeroTier/i

function lanAddresses() {
  const rank = (ip) =>
    ip.startsWith('192.168.') ? 0
      : ip.startsWith('10.') ? 1
        : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2
          : 3
  const out = []
  for (const [face, list] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL_IFACE.test(face)) continue
    for (const it of list || []) {
      if (it.family !== 'IPv4' || it.internal) continue
      if (it.address.startsWith('169.254.')) continue
      if (/^198\.(18|19)\./.test(it.address)) continue
      out.push(it.address)
    }
  }
  return [...new Set(out)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

server.listen(PORT, HOST, () => {
  const port = server.address().port
  if (!trial && process.argv.includes('--resident')) {
    peerTunnel.start(port)
    process.once('exit', () => peerTunnel.stop())
  }
  const where = HOST === '0.0.0.0' ? '本机所有网卡' : HOST
  console.log(`[anime-log] 服务在 http://${where}:${port}（静态页面 + /api 一起出）`)
  if (HOST === '0.0.0.0') {
    const ips = lanAddresses()
    if (ips.length === 0) {
      console.warn('[anime-log] 没找到局域网地址：这台机器可能没连 Wi-Fi 或网线')
    } else {
      for (const ip of ips) console.log(`[anime-log] 局域网地址 http://${ip}:${port}`)
      console.log('[anime-log] 手机要和电脑连同一个 Wi-Fi；公共网络下别开这个模式')
    }
  }
})

// Desktop shutdown closes the public tunnel before terminating its HTTP service.
function stopService() {
  peerTunnel.stop()
  server.close(() => process.exit(0))
  server.closeAllConnections()
  setTimeout(() => process.exit(0), 1500).unref()
}
process.once('SIGTERM', stopService)
process.once('SIGINT', stopService)
