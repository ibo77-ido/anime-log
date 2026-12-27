import { mediaKinds } from './media-discovery.mjs'

// 私人书签只接受普通的公开 HTTPS 地址。拒绝用户信息、短期签名、内网 IP、隐藏字符与跳转参数。
export function bookmarkUrl(input) {
  if (typeof input !== 'string' || input.length > 1500 || !/^https:\/\//i.test(input) || /[\\\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(input)) return null
  try {
    const url = new URL(input)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.hostname.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname) ||
      /(?:^|\.)(?:localhost|local|internal|invalid|lan|home|test|onion|arpa)$/i.test(url.hostname)) return null
    if (/(?:login|redirect|oauth|callback|authorize|\/auth)(?:\/|\.|$)/i.test(decodeURIComponent(url.pathname))) return null
    for (const [key, value] of url.searchParams) {
      if (!/^(?:id|vid|cid|ep|p|page|aid|chapter|chapterid|bookid|comicid|season|t|v)$/i.test(key) || !/^[\w.-]{1,64}$/.test(value)) return null
    }
    return url
  } catch { return null }
}

// 站点身份与具体页面形状都必须相符。类型、正片和分集关系还须由调用方确认。
export function officialUrl(item) {
  if (item.level === 'work' && typeof item.url === 'string' && /^https:\/\/weread\.qq\.com\/book-detail\?type=1&v=[a-z0-9]{20,40}$/.test(item.url)) return item.url
  const url = bookmarkUrl(item.url)
  if (!url || url.search || url.href !== item.url) return null
  const patterns = {
    'www.bilibili.com': { episode: /^\/bangumi\/play\/ep[1-9]\d*\/?$/, work: /^\/bangumi\/play\/ss[1-9]\d*\/?$/, info: /^\/bangumi\/media\/md[1-9]\d*\/?$/ },
    'www.wikidata.org': { info: /^\/wiki\/Q[1-9]\d{0,18}$/ },
    'www.tvmaze.com': { info: /^\/shows\/[1-9]\d{0,8}\/[a-z0-9-]+$/ },
    'openlibrary.org': { info: /^\/works\/OL[1-9]\d{0,14}W$/ },
    'bgm.tv': { info: /^\/subject\/[1-9]\d*$/ },
    'www.iqiyi.com': { work: /^\/a_[a-z0-9]+\.html$/i },
    'v.qq.com': { work: /^\/x\/cover\/[a-z0-9]+\.html$/ },
    'www.mgtv.com': { work: /^\/h\/[1-9]\d*\.html$/ },
    'weread.qq.com': { work: /^\/web\/(?:bookDetail|reader)\/[a-z0-9]{20,40}$/ },
    'm.jjwxc.net': { work: /^\/book2\/[1-9]\d{0,14}$/ },
    'www.qidian.com': { work: /^\/book\/[1-9]\d*\/?$/ },
    'manga.bilibili.com': { work: /^\/detail\/mc[1-9]\d*\/?$/ },
    'ac.qq.com': { work: /^\/Comic\/comicInfo\/id\/[1-9]\d*\/?$/ },
  }
  return patterns[url.hostname]?.[item.level]?.test(url.pathname) ? url.href : null
}

// 手动关联的作品页与搜索推荐分开。只在用户确认后保存规范地址，不取网页内容。
const videoSites = { 'www.bilibili.com': '哔哩哔哩', 'v.qq.com': '腾讯视频', 'www.iqiyi.com': '爱奇艺', 'www.mgtv.com': '芒果TV' }
const novelSites = { 'www.qidian.com': '起点中文网', 'm.jjwxc.net': '晋江文学城' }
const comicSites = { 'manga.bilibili.com': '哔哩哔哩漫画', 'ac.qq.com': '腾讯动漫' }
export function workSites(kind) {
  return kind === 'manga' ? comicSites : kind === 'novel' ? novelSites : videoSites
}
export function userWorkLink(kind, input) {
  if (!mediaKinds.includes(kind) || typeof input !== 'string') return null
  const value = input.trim()
  const desktop = /^https:\/\/www\.jjwxc\.net\/onebook\.php\?novelid=([1-9]\d{0,14})$/.exec(value)
  let url = desktop ? 'https://m.jjwxc.net/book2/' + desktop[1] : value
  if (!officialUrl({ level: 'work', url })) return null
  const host = new URL(url).hostname
  const site = workSites(kind)[host]
  if (!site || (host === 'v.qq.com' && !/\/[a-z0-9]{15}\.html$/.test(url)) || /\d{16,}\/?$/.test(url)) return null
  url = url.replace(/\/$/, '') + (host === 'www.qidian.com' ? '/' : '')
  return { level: 'work', url, label: site + ' · 自填作品页', origin: 'user' }
}

export function blankPosition(kind) {
  const base = { number: 0, part: '', done: false }
  if (kind === 'novel' || kind === 'manga') return { ...base, unit: kind === 'novel' ? '章' : '话', volume: '', chapter: '', page: 0 }
  return { ...base, unit: kind === 'variety' ? '期' : kind === 'movie' ? '部' : '集', seconds: 0, date: '' }
}
function text(value, limit = 180) {
  if (typeof value !== 'string' || value.length > limit || /[\x00-\x1f\x7f]|:\/\//.test(value)) throw new Error('作品信息无效，请勿填写网址')
  return value.trim()
}
function integer(value, limit = 9999999) {
  if (!Number.isSafeInteger(value) || value < 0 || value > limit) throw new Error('进度或时间无效')
  return value
}
const stamp = (value) => integer(value, 8640000000000000)
export function checkedPosition(kind, p) {
  if (p?.unit !== blankPosition(kind).unit || typeof p.done !== 'boolean') throw new Error('进度与分类不符')
  const base = { number: integer(p.number, kind === 'movie' ? 1 : 9999999), part: text(p.part, 32), done: p.done }
  if ('volume' in p && (p.unit === '话' || p.unit === '章')) return { ...base, unit: p.unit, volume: text(p.volume, 50), chapter: text(p.chapter), page: integer(p.page) }
  if (!('seconds' in p) || (p.unit !== '部' && p.unit !== '集' && p.unit !== '期')) throw new Error('进度格式错误')
  const date = text(p.date, 10)
  if (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) throw new Error('期数日期无效')
  return { ...base, unit: p.unit, seconds: integer(p.seconds), date }
}
export function checkedRecord(row) {
  if (!row || !mediaKinds.includes(row.kind) || typeof row.id !== 'string' || !/^media_[a-zA-Z0-9_-]{6,100}$/.test(row.id) || !text(row.title)) throw new Error('影视书架记录无效')
  const sourceRef = text(row.sourceRef, 80)
  if (sourceRef && !/^(?:(?:bgm:subject|iqiyi:card):[1-9]\d{0,25}|tvmaze:show:[1-9]\d{0,8}|openlibrary:work:OL[1-9]\d{0,14}W|jjwxc:book:[1-9]\d{0,14}|weread:book:[1-9]\d{0,25}|wikidata:item:Q[1-9]\d{0,18})$/.test(sourceRef)) throw new Error('未知资料来源')
  if (sourceRef.startsWith('tvmaze:') && !['series','variety','documentary'].includes(row.kind)) throw new Error('TVmaze仅适用于电视剧、纪录片与综艺')
  if (sourceRef.startsWith('jjwxc:') && row.kind !== 'novel') throw new Error('晋江书号仅用于小说')
  if ((sourceRef.startsWith('openlibrary:') || sourceRef.startsWith('weread:')) && !['novel','manga'].includes(row.kind)) throw new Error('书目分类不符')
  if (!Array.isArray(row.links) || row.links.length > 12) throw new Error('平台记录无效')
  const primary = row.links.filter(l => l?.origin !== 'user')
  const workHosts = new Set()
  const links = row.links.map(link => {
    if (!link || !['info', 'work'].includes(link.level) || !officialUrl(link)) throw new Error('不能导入未经核实的入口')
    if (link.level === 'work') {
      const host = new URL(link.url).hostname
      if (!workSites(row.kind)[host] && host !== 'weread.qq.com') throw new Error('作品页与分类不符')
      if (workHosts.has(host)) throw new Error('该平台已有关联，请先解除原作品页')
      workHosts.add(host)
    }
    if (link.origin === 'user') {
      const page = userWorkLink(row.kind, link.url)
      if (!page || page.url !== link.url || link.level !== 'work') throw new Error('无效的自填作品页')
      if (sourceRef.startsWith('jjwxc:') && page.url.startsWith('https://m.jjwxc.net/') &&
          page.url !== 'https://m.jjwxc.net/book2/' + sourceRef.split(':')[2]) throw new Error('晋江书号与作品页不一致')
      return page
    }
    if (link.origin !== undefined) throw new Error('未知入口类型')
    if (sourceRef.startsWith('tvmaze:') || link.url.startsWith('https://www.tvmaze.com/')) {
      if (!sourceRef.startsWith('tvmaze:show:') || primary.length !== 1 || !link.url.startsWith('https://www.tvmaze.com/shows/' + sourceRef.split(':')[2] + '/')) throw new Error('TVmaze作品与编号不一致')
      return { level:'info',url:link.url,label:'TVmaze · 作品资料' }
    }
    if (sourceRef.startsWith('openlibrary:') || link.url.startsWith('https://openlibrary.org/')) {
      if (!sourceRef.startsWith('openlibrary:work:') || primary.length !== 1 || link.url !== 'https://openlibrary.org/works/' + sourceRef.split(':')[2]) throw new Error('书目与作品编号不一致')
      return { level: 'info', url: link.url, label: 'Open Library · 作品资料' }
    }
    if (sourceRef.startsWith('jjwxc:') || link.url.startsWith('https://m.jjwxc.net/')) {
      if (!sourceRef.startsWith('jjwxc:book:') || primary.length !== 1 || link.url !== 'https://m.jjwxc.net/book2/' + sourceRef.split(':')[2]) throw new Error('晋江书号与作品页不一致')
      return { level: 'work', url: link.url, label: '晋江文学城 · 自填作品页' }
    }
    if (link.url.startsWith('https://weread.qq.com/') && (!sourceRef.startsWith('weread:book:') || !['novel','manga'].includes(row.kind))) throw new Error('书目与链接不一致')
    if (link.url.startsWith('https://www.wikidata.org/') && sourceRef !== 'wikidata:item:' + link.url.split('/').at(-1)) throw new Error('资料与条目不一致')
    if (link.url.startsWith('https://bgm.tv/') && sourceRef && sourceRef !== 'bgm:subject:' + link.url.split('/').at(-1)) throw new Error('资料与条目不一致')
    return { level: link.level, url: link.url, label: text(link.label, 80) }
  })
  return { id: row.id, kind: row.kind, title: text(row.title), year: text(row.year, 12), author: text(row.author), edition: text(row.edition), region: text(row.region),
    sourceRef, position: checkedPosition(row.kind, row.position), progressAt: stamp(row.progressAt), updatedAt: stamp(row.updatedAt),
    deletedAt: stamp(row.deletedAt), restoredAt: stamp(row.restoredAt), links, linksAt: stamp(row.linksAt) }
}
export function checkedShelf(value) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('影视书架不是有效列表')
  const items = value.map(checkedRecord)
  if (new Set(items.map(r => r.id)).size !== items.length) throw new Error('影视书架编号重复')
  return items
}

// 相同毫秒也要两端收敛；解绑与删除优先，旧进度不能让记录还魂。
export function mergeShelfRecord(local, incoming) {
  const a = checkedRecord(local), b = checkedRecord(incoming)
  if (a.id !== b.id || a.kind !== b.kind || a.sourceRef !== b.sourceRef) throw new Error('作品身份冲突，无法自动合并')
  const newer = (x, y, tx, ty) => tx === ty ? (JSON.stringify(x) >= JSON.stringify(y) ? x : y) : tx > ty ? x : y
  const metadata = (r) => ({ title: r.title, year: r.year, author: r.author, edition: r.edition, region: r.region })
  const links = a.linksAt === b.linksAt && (!a.links.length || !b.links.length) ? [] : newer(a.links, b.links, a.linksAt, b.linksAt)
  return { ...a, ...newer(metadata(a), metadata(b), a.updatedAt, b.updatedAt), updatedAt: Math.max(a.updatedAt, b.updatedAt),
    position: newer(a.position, b.position, a.progressAt, b.progressAt), progressAt: Math.max(a.progressAt, b.progressAt),
    links, linksAt: Math.max(a.linksAt, b.linksAt), deletedAt: Math.max(a.deletedAt, b.deletedAt), restoredAt: Math.max(a.restoredAt, b.restoredAt) }
}
export function projectShelf(current, incoming) {
  const merged = new Map(current.map(row => [row.id, row]))
  for (const row of incoming) {
    const old = merged.get(row.id)
    merged.set(row.id, old ? mergeShelfRecord(old, row) : checkedRecord(row))
  }
  return [...merged.values()]
}
