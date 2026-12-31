import { screenPages } from './media-screen.mjs'
import { wikidataItems, wikipediaItems, wikipediaUrl, bookIdentityUrl, bookAuthors, verifyBookIdentity, verifyScreenYears } from './media-wikidata.mjs'

/** 只读作品候选。来源的对象 ID、媒介和版本彼此独立，不从相似题名推算进度。 */
export const mediaKinds = ['movie', 'series', 'documentary', 'variety', 'novel', 'manga']
const screen = ['movie', 'series', 'documentary', 'variety']
const channels = { movie: '电影', series: '电视剧', documentary: '纪录片', variety: '综艺', novel: '小说', manga: '漫画' }
const clean = v => typeof v === 'string' ? v.trim().slice(0, 180) : ''
const idOf = v => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v)
  : typeof v === 'string' && /^[1-9]\d{0,25}$/.test(v) ? v : ''
export const mediaTitleKey = v => clean(v).normalize('NFKC').toLowerCase().replace(/[\s·・:：!！?？,，。—_-]/gu, '')
const key = mediaTitleKey
const yearOf = v => String(v ?? '').match(/^(?:18|19|20)\d{2}(?!\d)/)?.[0] ?? ''
const distinct = list => [...new Set(list.map(clean).filter(Boolean))].slice(0, 16)
const fromInfo = (info, names) => !Array.isArray(info) ? [] : info.flatMap(field => {
  if (!names.includes(field?.key)) return []
  return Array.isArray(field.value) ? field.value.map(x => clean(x?.v)) : [clean(field.value)]
}).filter(Boolean)
export function bangumiBody(kind, query) {
  if (!mediaKinds.includes(kind)) throw new Error('未知分类')
  const type = kind === 'movie' ? [2, 6] : screen.includes(kind) ? [6] : [1]
  return { keyword: query, filter: { type, nsfw: false } }
}
function platformMatches(s, kind) {
  const label = clean(s.platform)
  if (kind === 'movie') return s.type === 2 ? label === '剧场版' : s.type === 6 && label === '电影'
  if (!screen.includes(kind)) return s.type === 1 && label === channels[kind]
  if (s.type !== 6) return false
  const drama = /^(华语剧|日剧|韩剧|欧美剧|英剧|美剧|泰剧|电视剧)$/.test(label)
  const documentary = label === '纪录片' || (drama && Array.isArray(s.tags) && s.tags.some(t => ['纪录片', '紀錄片'].includes(t?.name)))
  return kind === 'documentary' ? documentary : kind === 'series' ? drama && !documentary : label === '综艺'
}
export function parseBangumiMedia(json, kind, query) {
  if (!Array.isArray(json?.data) || json.error || (json.code != null && ![0, 200].includes(json.code))) throw new Error('无效资料响应')
  const items = []
  for (const s of json.data) {
    const sourceId = idOf(s?.id), title = clean(s?.name_cn) || clean(s?.name)
    if (!sourceId || !title || ![1, 2, 6].includes(s.type)) throw new Error('无效条目')
    if (s.nsfw || !platformMatches(s, kind)) continue
    const originalTitle = clean(s.name)
    const aliases = distinct([originalTitle, ...fromInfo(s.infobox, ['别名', '中文名', '其他名称'])]).filter(a => a !== title)
    const author = screen.includes(kind) ? '' : distinct(fromInfo(s.infobox, ['作者', '原作', '作画', '原作者'])).join('、').slice(0, 180)
    const originalVolume = s.type === 1 && originalTitle !== title && bookVolume(originalTitle)
    items.push({ kind, source: 'bgm', sourceType: 'subject', sourceId, title, originalTitle, aliases,
      ...(originalVolume && !bookVolume(title) && { summary: `原题标注：${originalVolume.mark}` }),
      year: yearOf(s.date), author, region: fromInfo(s.infobox, ['国家/地区', '地区', '制片国家/地区'])[0] || '',
      platform: clean(s.platform), pageUrl: `https://bgm.tv/subject/${sourceId}`, level: 'info' })
  }
  return rankMedia(items, kind, query)
}

// 页面只有专辑和平台相符才作为作品页；视频页、私有协议和中转页都不能证明是哪一集。
// 只从电视剧专辑卡取腾讯 CID。仅解读字符串，不访问中转页、不沿用 VID，综艺可能落在先导片，禁止套用。
function tencentSeriesPage(raw) {
  const prefix = 'https://www.iqiyi.com/common/redirect.html?url='
  let target = raw
  if (raw.startsWith(prefix)) {
    try { target = decodeURIComponent(raw.slice(prefix.length)) } catch { return '' }
    if (prefix + encodeURIComponent(target) !== raw) return ''
  }
  const match = /^https:\/\/v\.qq\.com\/x\/cover\/([a-z0-9]{15})\/[a-z0-9]{11}\.html$/.exec(target)
  return match ? 'https://v.qq.com/x/cover/' + match[1] + '.html' : ''
}
function albumPage(a, kind) {
  const url = clean(a.pageUrl)
  if (url !== a.pageUrl) return ''
  if (a.siteId === 'iqiyi' && /^https:\/\/www\.iqiyi\.com\/a_[a-z0-9]+\.html$/i.test(url) &&
    /(?:^|;)albumid=(\d+)(?:;|$)/.exec(clean(a.playUrl))?.[1] === idOf(a.qipuId)) return url
  if (a.siteId === 'imgo' && /^https:\/\/www\.mgtv\.com\/h\/\d+\.html$/.test(url)) return url
  if (a.siteId === 'qq' && kind === 'series') {
    const page = tencentSeriesPage(url)
    if (page) return page
  }
  if (a.siteId === 'qq' && kind !== 'variety' && /^https:\/\/v\.qq\.com\/x\/cover\/[a-z0-9]+\.html$/.test(url)) return url
  return ''
}
export function parseIqiyiMedia(json, kind, query) {
  if (!Array.isArray(json?.data?.templates) || json.error || (json.code != null && ![0, '0', 200, '200', 'A00000'].includes(json.code))) throw new Error('无效聚合响应')
  const items = []
  if (!screen.includes(kind)) return items
  const template = kind === 'movie' ? 103 : kind === 'variety' ? 102 : 101
  for (const card of json.data.templates) {
    const a = card?.albumInfo
    if (!a || card.template !== template || clean(a.channel).split(',')[0] !== channels[kind]) continue
    const sourceId = idOf(a.qipuId), title = clean(a.title)
    if (!sourceId || !title || /预告片|先导片|花絮|纯享版|解说|片花|抢先看|幕后特辑|制作特辑|加更版/.test(title)) continue
    const pageUrl = albumPage(a, kind)
    items.push({ kind, source: 'iqiyi', sourceType: 'card', sourceId, title, year: yearOf(a.year?.value),
      region: clean(a.region?.value), platform: clean(a.siteName) || clean(a.siteId),
      ...(pageUrl ? { pageUrl, level: 'work' } : {}) })
  }
  return rankMedia(items, kind, query)
}
const season = /第([〇零一二三四五六七八九十百两\d]+)季$/u
function seasonNumber(name) {
  return ordinalNumber(season.exec(name)?.[1])
}
function ordinalNumber(value) {
  if (!value || /^\d+$/.test(value)) return Number(value) || 0
  const digit = c => '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c)
  if (value.length === 1 && digit(value) > 0) return digit(value)
  if (/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(value)) {
    const [tens, ones] = value.split('十')
    return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0)
  }
  return value
}
// 先在原题名上读卷标，再归一化书名和副题。裸数字、年份、总卷数和“第几部”不能证明卷号。
const volumeMark = /(?:第\s*(\d{1,3}|[一二三四五六七八九十两]{1,3})\s*[卷巻册冊]|\(\s*(\d{1,3})\s*\)|\bvol(?:ume)?\.?\s*(\d{1,3}))(?=$|[\s:–—~+\/至-])/iu
function bookVolume(name) {
  const text = clean(name).normalize('NFKC')
  const match = volumeMark.exec(text)
  if (!match) return
  const base = key(text.slice(0, match.index))
  const number = ordinalNumber(match[1] || match[2] || match[3])
  const tail = text.slice(match.index + match[0].length).trim()
  if (!base || !Number.isInteger(number) || !number || /^[-–—~+/至]/u.test(tail) || volumeMark.test(tail)) return
  return { base, seriesTitle: text.slice(0, match.index).trim(), number, subtitle: key(tail), mark: match[0] }
}
// 小说题名编号不是卷号。保留冒号边界，避免 NFKC 后的 II 误中 III、壹误中拾壹。
const roman = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii']
const capitals = ['', ...'壹贰叁肆伍陆柒捌玖']
function numberForms(n) {
  const forms = [String(n)]
  if (roman[n]) forms.push(roman[n])
  if (n < 100) {
    const tens = Math.floor(n / 10)
    const financial = (tens ? capitals[tens] + '拾' : '') + capitals[n % 10]
    forms.push(financial)
    if (tens === 1) forms.push(financial.slice(1))
  }
  return forms
}
const titleNumbers = new Map()
for (let n = 1; n < 100; n++) for (const form of numberForms(n)) titleNumbers.set(form, n)
function numberedTitle(name) {
  const raw = clean(name)
  const text = raw.normalize('NFKC')
  const m = /^(.+?\p{Script=Han})(?:\s*(\d{1,3}|[ivx]{1,4})|\s+([壹贰叁肆伍陆柒捌玖拾]{1,3}))(?:\s*:\s*(.+))?$/iu.exec(text)
  if (!m) return
  // 单个拉丁字母也可能就是书名的一部分；只有罗马数字字符本身能证明单字符编号。
  if (/^[ivx]$/i.test(m[2]) && !/[ⅠⅤⅩⅰⅴⅹ]\s*(?:[:：]|$)/u.test(raw)) return
  const number = Number(m[2]) || titleNumbers.get((m[2] || m[3]).toLowerCase())
  if (number) return { base: key(m[1]), seriesTitle: m[1], number, subtitle: key(m[4]) }
}
// 用户点选后才允许按主书名取候选。发往原资料站的词和最终核对的完整题名必须分开。
export function bookSearchBase(kind, query) {
  if (kind !== 'novel' && kind !== 'manga') return ''
  const part = bookVolume(query) || (kind === 'novel' && numberedTitle(query))
  if (!part || part.base.length < 2 || part.seriesTitle.length > 100 || /[\x00-\x1f]|:\/\//.test(part.seriesTitle)) return ''
  return part.seriesTitle
}
export function novelTitlePrefixes(kind, query) {
  const part = kind === 'novel' && numberedTitle(query)
  if (!part) return []
  const forms = numberForms(part.number)
  for (const width of [2, 3]) forms.push(String(part.number).padStart(width, '0'))
  return [...new Set(forms.map(form => part.base + form))]
}
function titleNumberScore(names, q, wanted) {
  if (!wanted) return names.slice(0, 2).some(name => numberedTitle(name)?.base === q) ? 0 : undefined
  const parts = names.map(numberedTitle)
  // 原题常只有编号，中文题才含副题。缺省不是冲突，但仍须有完整匹配，别名也不能覆盖明确冲突。
  const same = p => p?.base === wanted.base && p.number === wanted.number && (!wanted.subtitle || p.subtitle === wanted.subtitle)
  if (parts.slice(0, 2).some(p => p?.base === wanted.base &&
    (p.number !== wanted.number || (wanted.subtitle && p.subtitle && p.subtitle !== wanted.subtitle)))) return 0
  if (key(names[0]) === q) return 5
  return parts.some(same) || names.some(name => key(name) === q) ? 4 : 0
}
// 已有本机目录的索引保留卷标写法；仅扩大索引候选范围，不能把查询词写入候选别名。
export function volumeIndexPrefixes(kind, query) {
  const part = (kind === 'manga' || kind === 'novel') && bookVolume(query)
  return part ? mediaTerms(kind, part.base, true).flatMap(base => ['第', '(', 'vol'].map(marker => key(base) + marker)) : []
}
// 只处理 Bangumi 阅读条目。未涉及分册时沿用普通匹配；0 表示明确不能命中，不再回退到前缀。
function volumeScore(names, kind, q, wanted) {
  const volumes = names.map(bookVolume)
  const [title, original] = volumes
  const part = title || original
  if (!part) return wanted ? 0 : undefined
  if (title && original && title.number !== original.number) return 0
  if (wanted) {
    // 同条目主标题或原名须有卷号证据，别名只能佐证同卷，不能覆盖冲突或把系列升级成分册。
    if (part.number !== wanted.number) return 0
    const bases = mediaTerms(kind, wanted.base, true).map(key)
    const i = volumes.findIndex(v => v && v.number === wanted.number && bases.includes(v.base) &&
      (!wanted.subtitle || v.subtitle === wanted.subtitle))
    if (i === -1) return 0
    return i === 0 && key(names[0]) === q ? 5 : 4
  }
  // 系列词优先无卷标的同名作品和精确译名。小说后卷不能充整本；漫画可作为分卷候选。
  if (names.some((name, i) => (volumes[i]?.base ?? key(name)) === q)) {
    return kind === 'novel' && part.number !== 1 ? 0 : 2
  }
}
// 版次以主标题、原名和明确版次字段为证。别名只能召回，不能否定这些字段。
const editionMarks = /导演剪辑版|院线版|剧场版|重制版?|重製版?|原版|旧译本|新译本|初译本|普通版|标准版|典藏版|精装版|平装版|修订[版本]|初版|再版|增订版|珍藏版|完整版|删减版|限定版|第[一二三四五六七八九十\d]+版/gu
function versionMarks(raw) {
  const text = clean(raw).normalize('NFKC').toLowerCase()
  const season = /第\s*([一二三四五六七八九十两\d]+)\s*季|(?:^|[^a-z])s(?:eason\s*)?0*(\d{1,3})(?![a-z\d])/u.exec(text)
  const part = /(上篇|下篇|前篇|后篇|後篇|上部|下部|上半篇|下半篇|前编|后编|後編)(?=$|[\s):])/u.exec(text)?.[1]
  const special = /番外|外传|外傳|特别篇|特別篇|总集篇|總集篇|(?:^|\s)sp(?:$|\s)/u.test(text)
  const editions = (text.match(editionMarks) ?? []).map(m => m.replace('修订本', '修订版').replace('製', '制').replace(/^重制$/, '重制版'))
  return { season: season && ordinalNumber(season[1] || season[2]), part: part?.replace('後', '后'), special, editions }
}
function conflict(hit, query, wanted, volume) {
  const evidence = [hit.title, hit.originalTitle, hit.edition].filter(Boolean).map(versionMarks)
  const editions = evidence.flatMap(e => e.editions)
  if (editions.length && wanted.editions.some(m => !editions.includes(m))) return '版次不一致'
  if (wanted.season && evidence.some(e => e.season && e.season !== wanted.season)) return '季号不一致'
  if (wanted.part && evidence.some(e => e.part && e.part !== wanted.part)) return '分篇不一致'
  if (!wanted.special && (wanted.season || /正篇|正传|本篇/u.test(query)) && evidence.some(e => e.special)) return '番外不能代替正篇'
  if (wanted.special && !evidence.some(e => e.special) && evidence.some(e => e.season)) return '正季不能代替番外'
  if (volume && [hit.title, hit.originalTitle, hit.edition].some(name => {
    const part = bookVolume(name)
    return part && (part.number !== volume.number || (part.base === volume.base && part.subtitle && volume.subtitle && part.subtitle !== volume.subtitle))
  })) return '卷号或副题不一致'
  return ''
}
export function hasEditionEvidence(hit) {
  const explicit = clean(hit.edition)
  if (explicit && (!key(explicit) || /^(?:默认版?|普通|未知|未注明|不详|待定|待核对|无|未填[写]?|暂无|unknown|n\/?a)$/iu.test(explicit))) return false
  const marks = new Set([hit.title, hit.originalTitle, explicit].flatMap(name => versionMarks(name).editions))
  // 译本和装帧可以并存，但互斥的两版不能因为其中一个词吻合就放行。
  for (const group of [['典藏版', '普通版', '标准版'], ['新译本', '旧译本', '初译本'], ['精装版', '平装版'], ['初版', '再版'], ['原版', '重制版'], ['完整版', '删减版']]) {
    if (group.filter(m => marks.has(m)).length > 1) return false
  }
  return !!explicit || versionMarks(hit.title).editions.length > 0
}
export function mediaVersionConflict(hit, query) {
  return conflict(hit, query, versionMarks(query), bookVolume(query))
}

// 两个维基入口用同一 QID 作为资料身份，不重复挤占首屏。
export function mediaRef(hit) { return [hit.source === 'wikipedia' ? 'wikidata' : hit.source === 'wereadNovel' ? 'weread' : hit.source, hit.sourceType, hit.sourceId].join(':') }
export function rankMedia(hits, kind, query) {
  const q = key(query), requested = seasonNumber(q)
  if (!q || !mediaKinds.includes(kind)) return []
  const reading = kind === 'novel' || kind === 'manga'
  const wanted = reading && bookVolume(query)
  const marks = versionMarks(query)
  const numbered = kind === 'novel' && !wanted && numberedTitle(query)
  const translated = kind === 'manga' ? mediaTerms(kind, query, true).slice(1).map(key) : []
  const scored = new Map()
  for (const [index, h] of hits.entries()) {
    if (h.kind !== kind || !h.sourceId || !h.title) continue
    const title = key(h.title), candidate = seasonNumber(title)
    if (requested && candidate && requested !== candidate) continue
    if (conflict(h, query, marks, wanted)) continue
    const names = [h.title, h.originalTitle, ...(h.aliases ?? [])]
    const book = reading && h.source === 'bgm' && h.sourceType === 'subject'
    let bookScore = book ? volumeScore(names, kind, q, wanted) : undefined
    if (book && kind === 'novel') bookScore ??= titleNumberScore(names, q, numbered)
    let score = bookScore ?? 0
    if (bookScore === undefined) {
      for (const name of names) {
        const n = key(name)
        if (!n) continue
        if (q === n) score = Math.max(score, n === title ? 5 : 4)
        else if (book && translated.includes(n)) score = Math.max(score, 4)
        else if (book && /\d$/.test(q)) {
          // 数字题名可接明确副题，但 1 不是 10 的前缀，也不匹配别书的年份。
          const head = /^(.+\d)\s*:/u.exec(name.normalize('NFKC'))?.[1]
          if (key(head) === q) score = Math.max(score, 1)
        } else if (requested && requested === seasonNumber(n) && q.replace(season, '') === n.replace(season, '')) score = Math.max(score, 4)
        else if (!requested && ['series', 'variety', 'documentary'].includes(kind) && n.replace(season, '') === q) score = Math.max(score, 3)
        else if (!requested && q.length >= 2 && (n.startsWith(q) || (q.length > 2 && n.includes(q)))) score = Math.max(score, 1)
      }
    }
    if (!score) continue
    const ref = mediaRef(h)
    const prior = scored.get(ref)
    if (!prior || (prior.h.reviewKind && !h.reviewKind) || (!!prior.h.reviewKind === !!h.reviewKind && prior.score < score)) scored.set(ref, { h, score, index })
  }
  return [...scored.values()].sort((a, b) => b.score - a.score || a.index - b.index).map(x => x.h)
}
/** 同一媒介中人工核过的公开别名，不用模型自动编造，也不发送库内备注。 */
export function mediaTerms(kind, raw, local = false) {
  const q = clean(raw)
  // 首测 36：系列为「帐」，各单行本为「帳」。仅在已返回的候选和本机目录内对照。
  if (local && kind === 'manga' && /^夏目友人[帐帳]$/u.test(key(q))) {
    return [q, key(q) === '夏目友人帐' ? '夏目友人帳' : '夏目友人帐']
  }
  const comicNames = ['航海王', 'ONE PIECE', '海贼王', '海賊王']
  if (kind === 'manga' && comicNames.some(name => key(name) === key(q))) {
    // 本机索引可查询整组互译；联网仍最多另查一次，不能扩大外发范围。
    const terms = [...new Set([q, ...comicNames])]
    return local ? terms : terms.slice(0, 2)
  }
  const n = seasonNumber(key(q))
  if (['series', 'documentary', 'variety'].includes(kind) && typeof n === 'number' && n > 0 && n < 10) {
    const alternate = q.replace(season, (_, v) => `第${v === String(n) ? '零一二三四五六七八九'[n] : n}季`)
    if (alternate !== q) return [q, alternate]
  }
  return [q]
}
export async function requestMedia(kind, query, source, signal, request = fetch, agent = '') {
  const started = Date.now()
  const resolveSeason = source === 'wikidataBili' && screen.includes(kind)
  const yearDetails = source === 'wikidataYear' && screen.includes(kind)
  const authorDetails = source === 'wikidataAuthor' && ['novel','manga'].includes(kind)
  const byBook = source === 'bgmBook' || source === 'bgmMirrorBook'
  const useMirror = source === 'bgmMirror' || source === 'bgmMirrorBook'
  const bgm = source === 'bgm' || useMirror || byBook, wiki = source === 'wikidata' || resolveSeason || yearDetails || authorDetails, encyclopedia = source === 'wikipedia'
  if (!mediaKinds.includes(kind) || (!bgm && !wiki && !encyclopedia && (source !== 'iqiyi' || !screen.includes(kind))) ||
    typeof query !== 'string' || !query.trim() || query.length > 100 || /[\x00-\x1f]|:\/\//.test(query)) return { state: 'invalid', items: [] }
  if (encyclopedia && /[|#\[\]{}<>]/u.test(query)) return { state:'invalid',items:[] }
  const url = encyclopedia ? wikipediaUrl(kind, query) : wiki ? 'https://www.wikidata.org/w/api.php?' + new URLSearchParams({
    action: 'wbsearchentities', format: 'json', language: 'zh', uselang: 'zh', origin: '*', type: 'item', limit: '10', search: query,
  }) : useMirror ? 'https://bgmapi.anibt.net/v0/search/subjects?limit=10'
    : bgm ? 'https://api.bgm.tv/v0/search/subjects?limit=10' : `https://mesh.if.iqiyi.com/portal/lw/search/homePageV3?key=${encodeURIComponent(query)}&pageNum=1&pageSize=30`
  const headers = { Accept: 'application/json', ...(agent ? { 'User-Agent': agent } : {}) }
  const init = { signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', headers }
  if (bgm) {
    headers['Content-Type'] = 'application/json'
    init.method = 'POST'
    const keyword = byBook ? bookSearchBase(kind, query) : query
    if (!keyword) return { state: 'invalid', items: [] }
    init.body = JSON.stringify(bangumiBody(kind, keyword))
  }
  try {
    const res = await request(url, init)
    if (res.status !== 200) {
      await res.body?.cancel()
      return { state: [401, 403, 429].includes(res.status) ? 'blocked' : 'http', items: [] }
    }
    const text = await res.text()
    if (!text.trimStart().startsWith('{')) return { state: /验证码|安全验证|captcha|just a moment/i.test(text) ? 'blocked' : 'invalid', items: [] }
    try {
      const json = JSON.parse(text)
      if ((wiki || encyclopedia) && ['ratelimited', 'maxlag', 'readapidenied'].includes(json?.error?.code)) return { state: 'blocked', items: [] }
      const items = encyclopedia ? rankMedia(await wikipediaItems(json, kind, query), kind, query)
        : wiki ? rankMedia(await wikidataItems(json, kind, query), kind, query) : bgm ? parseBangumiMedia(json, kind, query) : parseIqiyiMedia(json, kind, query)
      // 补充资料使用首查剩余时间。超时不丢掉已有的核对结果。
      const getJson = async url => {
        const remaining = 4250 - (Date.now() - started)
        if (remaining < 250 || signal?.aborted) throw Error('补查超时')
        const timeout = AbortSignal.timeout(remaining)
        const guard = signal ? AbortSignal.any([signal,timeout]) : timeout
        const res = await request(url,{...init,signal:guard})
        if (res.status !== 200) { await res.body?.cancel(); throw Error('补查暂不可用') }
        return res.json()
      }
      if (resolveSeason && items.length) {
        try {
          const entities = await getJson(bookIdentityUrl(items))
          const verified = verifyScreenYears(items, entities)
          if (!verified.length) return {state:'empty',items:[]}
          try { return {state:'ok',items:await screenPages(verified,entities,getJson,resolveSeason)} }
          catch { return {state:'ok',items:verified,supplementFailed:true} }
        } catch { return {state:'ok',items,supplementFailed:true} }
      }
      if (wiki && items.length && (yearDetails || ['novel','manga'].includes(kind))) {
        if (signal?.aborted) return {state:'timeout',items:[]}
        const more = await request(bookIdentityUrl(items),init).catch(() => null)
        if (!more) return {state:signal?.aborted?'timeout':'network',items:[]}
        if (more.status !== 200) {
          await more.body?.cancel()
          return {state:[401,403,429].includes(more.status)?'blocked':'http',items:[]}
        }
        const details = await more.json()
        if (['ratelimited','maxlag','readapidenied'].includes(details?.error?.code)) return {state:'blocked',items:[]}
        const verified = yearDetails ? verifyScreenYears(items, details) : verifyBookIdentity(items, details)
        if (authorDetails && verified.length) {
          try { return {state:'ok',items:await bookAuthors(verified, details, getJson)} }
          catch { return {state:'ok',items:verified,supplementFailed:true} }
        }
        return {state:verified.length?'ok':'empty',items:verified}
      }
      return { state: items.length ? 'ok' : 'empty', items }
    } catch { return { state: 'invalid', items: [] } }
  } catch (e) {
    return { state: signal?.aborted || e?.name === 'TimeoutError' ? 'timeout' : 'network', items: [] }
  }
}
