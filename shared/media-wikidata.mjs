import { withWikiYear } from './media-wiki-year.mjs'

// Wikidata 只作可选的身份线索：不索取用户账号，不把条目地址算作播放或阅读入口。
// 查询只取一页摘要；不能仅凭同名、一个年份或“电视节目”推定媒介。
// 两个资料入口使用同一套定义。先识别具体媒介，再考虑 film / series / novel 等通用词尾。
const documentary = /(?:纪录片|纪录电影|纪录影集|纪实系列片)(?:系列|剧集)?$|\b(?:documentary(?: (?:tv|television))?(?: film| series| miniseries)?|docuseries)$/i
const movie = /电影(?:作品)?$|\b(?:film|movie)$/i
const variety = /(?:综艺秀?|实境秀|真人秀|脱口秀|选秀)(?:类|电视)?(?:节目|系列|剧集)?$|(?:实境|谈话|游戏)类?节目$|\b(?:variety|reality|talent|game|talk)(?: competition)?(?: television| tv)? (?:show|series|program(?:me)?)$/i
const series = /(?:电视剧|网剧|网络剧|连续剧|电视影集|剧集|情境喜剧|情景喜剧|处境剧|肥皂剧)(?:作品)?$|\b(?:(?:television|tv|web) (?:drama|series|miniseries)|sitcom|soap opera)$/i
const manga = /(?:漫画|图像小说|图画小说)(?:作品|系列)?(?:,\s*\d{4}年(?:首次|开始)?连载)?$|\b(?:manga|manhua|webcomic|webtoon|comic book(?: novel)?|comics|graphic[ -]novel)(?: series)?$/i
const novel = /小说(?:作品|系列)?$|\bnovel(?: series)?$/i

function definitionKind(value) {
  // 从语法上截断改编、题材或作者说明，不按整段里出现过的所有媒介推断。
  const head = value.normalize('NFKC').replace(/\s+/g, ' ').trim()
    .split(/\s+(?:based (?:on|upon)|adapted (?:from|into|for)|(?:directed |written )?by|about|with)\s+/i, 1)[0]
    .replace(/\s*\((?:18|19|20)\d{2}(?:\s*[-–—]\s*\d{0,4})?\)$/, '').trim()
  if (/消歧义|色情|成人影片|成人漫画|虚构人物|虚构角色|系列电影|电影系列|\b(?:pornographic|disambiguation|film (?:series|serial)|franchise|visual[ -]novel|video game|radio|podcast)\b/i.test(head)) return 'other'
  if (/\b(?:actor|actress|artist|host|personality|journalist|character|episode|season|presenter|director|producer)$/i.test(head)) return 'other'
  // 改编来源本身可以是动画；“动画改编的真人电视剧”仍按真人剧归类。
  const text = head.replace(/^.*(?:改编|衍生|翻拍|取材)[^的,]*的/, '')
  if (/\b(?:character|person|actor|actress|presenter|host|director|writer|producer|episode|season|song)\b.*\b(?:in|of|from|for|on)\b|(?:角色|主持人|演员|人物)(?:出自|来自|参演|出演|主持)/i.test(text)) return 'other'
  // “改编自同名小说”不是对本条目的定义；“改编自同名小说的电影”才是。
  if (/(?:改编|衍生|翻拍|取材|原作|原著|续集|前作|同名)[^的]*$/.test(text)) return 'other'
  if (documentary.test(text)) return 'documentary'
  if (/纪录片|纪录电影|\bdocumentary\b/i.test(text)) return 'other'
  if (movie.test(text)) return 'movie' // 动画长片仍属电影，不等同于动画剧集。
  if (/动画|动漫|卡通|新闻|时事|摔角|摔跤|科教|\b(?:anime|animation|animated|cartoon|news|newsmagazine|current affairs|wrestling|educational)\b/i.test(text)) return 'other'
  if (manga.test(text)) return 'manga'
  if (/视觉小说|\bgraphic novels?\b/i.test(text)) return 'other'
  if (novel.test(text)) return 'novel'
  if (variety.test(text)) return 'variety'
  if (/综艺|实境秀|真人秀|脱口秀|选秀|\b(?:reality|variety|talk show|game show|talent show|sketch comedy)\b/i.test(text)) return 'other'
  if (series.test(text)) return 'series'
}
const clean = s => typeof s === 'string' && !/[\x00-\x1f]|:\/\//.test(s) ? s.trim().slice(0,180) : ''
let converter
export async function wikidataItems(json, kind, query) {
  if (json?.success !== 1 || json.error || !Array.isArray(json.search) || json.searchinfo?.search !== query) throw Error('无效维基数据响应')
  if (!json.search.length) return []
  const { Converter } = await import('opencc-js/t2cn')
  converter ??= Converter({ from: 'tw', to: 'cn' })
  const items = []
  for (const row of json.search) {
    if (!/^Q[1-9]\d{0,18}$/.test(row?.id) || typeof row.id !== 'string') throw Error('条目标识异常')
    const originalTitle = clean(row.label), description = converter(clean(row.description))
    if (!originalTitle || !description || definitionKind(description) !== kind) continue
    const title = converter(originalTitle)
    const names = [...(Array.isArray(row.aliases) ? row.aliases : []), row.match?.text].map(clean).filter(Boolean)
    const aliases = [...new Set(names.flatMap(n => [n, converter(n)]))].filter(n => n !== title).slice(0,16)
    items.push({ kind, source: 'wikidata', sourceType: 'item', sourceId: row.id, title, originalTitle, aliases,
      year: /^(?:18|19|20)\d{2}(?=年|\s)/.exec(description)?.[0] ?? '', platform: description,
      pageUrl: `https://www.wikidata.org/wiki/${row.id}`, level: 'info' })
  }
  return items
}

// 单次匿名查标题与本类消歧页，不跨站抓外链。只保留作品身份，不展示或缓存导语。
const qualifiers = { movie:['电影'], series:['电视剧','网络剧'], documentary:['纪录片'], variety:['综艺节目','电视节目'], novel:['小说','网络小说'], manga:['漫画','日本漫画'] }
export function wikipediaUrl(kind, query) {
  if (/[|#\[\]{}<>]/u.test(query)) throw Error('不是单个条目标题')
  const titles = [query, ...qualifiers[kind].map(s => `${query} (${s})`)].join('|')
  return 'https://zh.wikipedia.org/w/api.php?' + new URLSearchParams({
    action:'query', format:'json', formatversion:'2', origin:'*', prop:'pageprops|extracts', ppprop:'wikibase_item|disambiguation',
    titles, converttitles:'1', redirects:'1', exintro:'1', explaintext:'1', exlimit:'5',
  })
}
// 只看首句的定义，而不是之后提到的改编、原作、续集。出口仍然是资料页。
function definedAs(intro, kind) {
  const lead = intro.slice(0,400).split(/[。！？\n]/u)[0].replace(/（[^（）]*）|\([^()]*\)/gu, '')
  if (!/^《[^》]+》/u.test(lead)) return false
  const body = lead.replace(/^《[^》]+》/u, '')
  let defining = false
  for (const clause of body.split(/[，,；;]/u).slice(0,3)) {
    defining ||= /是|为|由|一[部套本档]/u.test(clause)
    if (!defining) continue
    const category = definitionKind(clause)
    if (category) return category === kind
    // 未细分的栏目不能借“嘉宾/内容包括…”等后续分句转成作品。
    if (/节目|栏目|人物|角色|主持人|演员/u.test(clause)) return false
  }
  return false
}
export async function wikipediaItems(json, kind, query) {
  const data = json?.query
  if (json?.error || !Array.isArray(data?.pages) || !data.pages.length) throw Error('无效百科响应')
  const { Converter } = await import('opencc-js/t2cn')
  converter ??= Converter({ from: 'tw', to: 'cn' })
  const norm = s => converter(clean(s)).replaceAll('_',' ').normalize('NFKC').trim().toLowerCase()
  const requested = [query, ...qualifiers[kind].map(s => `${query} (${s})`)].map(norm)
  const allowed = new Set(requested)
  for (const key of ['normalized','converted','redirects']) for (const step of data[key] ?? []) {
    if (allowed.has(norm(step.from)) && !step.tofragment && !step.tointerwiki) allowed.add(norm(step.to))
  }
  const result = []
  for (const page of data.pages) {
    if (page?.invalid || !clean(page?.title)) throw Error('无效百科条目')
    if (page.missing || page.ns !== 0 || !allowed.has(norm(page.title)) || page.pageprops?.disambiguation !== undefined) continue
    const id = page.pageprops?.wikibase_item
    if (!id) continue
    if (typeof id !== 'string' || !/^Q[1-9]\d{0,18}$/.test(id) || typeof page.extract !== 'string') throw Error('百科资料不完整')
    if (!definedAs(converter(page.extract.slice(0,400)),kind)) continue
    const originalTitle = clean(page.title), title = converter(originalTitle).replace(/ \((电影|电视剧|网络剧|纪录片|综艺节目|电视节目|小说|网络小说|漫画|日本漫画)\)$/u, '')
    result.push({kind,source:'wikipedia',sourceType:'item',sourceId:id,title,originalTitle,aliases:[query],
      platform:'导语核对 · 维基数据条目',level:'info',pageUrl:`https://www.wikidata.org/wiki/${id}`})
  }
  return result
}

// 只提取作品编号，不打开、转发或保存来源提供的原始网址。腾讯动漫旧路径也使用同一作品编号。
function comicIds(claims) {
  const bili = new Set(), qq = new Set()
  for (const prop of ['P856','P953','P973']) for (const claim of claims[prop] ?? []) {
    const s = claim?.mainsnak
    if (!['preferred','normal'].includes(claim?.rank) || s?.property !== prop || s.snaktype !== 'value' || s.datatype !== 'url') continue
    if (claim.qualifiers?.P582 || claim.qualifiers?.P518 || claim.qualifiers?.P1545) continue
    const url = s.datavalue?.value
    if (typeof url !== 'string') continue
    const mc = /^https?:\/\/manga\.bilibili\.com\/detail\/mc([1-9]\d{0,14})\/?$/.exec(url)
    const id = /^https?:\/\/ac\.qq\.com\/(?:Comic\/comicInfo|comic\/index)\/id\/([1-9]\d{0,14})\/?$/.exec(url)
    if (mc) bili.add(mc[1])
    if (id) qq.add(id[1])
  }
  return { ...(bili.size === 1 ? { biliComicId: [...bili][0] } : {}), ...(qq.size === 1 ? { qqComicId: [...qq][0] } : {}) }
}

// 书与漫画单次按 QID 批取类型。冲突时以结构化身份为准，不把字幕、动画或单集混作漫画原作。
export function bookIdentityUrl(items) {
  return 'https://www.wikidata.org/w/api.php?' + new URLSearchParams({action:'wbgetentities',format:'json',origin:'*',
    ids:items.map(h=>h.sourceId).join('|'),props:'claims|descriptions',languages:'en'})
}

// 只用已有补查响应里的类别，不拿作品名或作品编号推断。实例与体裁分开：
// 纪录片可以同时是电影或剧集；真人秀可以是电视节目，但反过来不成立。
const filmTypes = ['Q11424', 'Q202866', 'Q20650540', 'Q506240']
const varietyTypes = ['Q336181', 'Q182415', 'Q3421644', 'Q846662', 'Q622812']
const comicTypes = ['Q8274', 'Q1004', 'Q21198342', 'Q137637896', 'Q213369', 'Q725377']
const novelTypes = ['Q8261', 'Q1667921']
// 人物、角色、消歧页、电影系列、单季、单集、跨媒介系列、游戏不是这里的整部作品。
const excludedTypes = ['Q5', 'Q95074', 'Q4167410', 'Q24856', 'Q3464665', 'Q21191270', 'Q196600', 'Q7889']
function activeValues(claims, prop) {
  return (claims[prop] ?? []).filter(c => ['normal','preferred'].includes(c?.rank) &&
    c.mainsnak?.snaktype === 'value' && c.mainsnak.property === prop &&
    !c.qualifiers?.P582 && !c.qualifiers?.P518 && !c.qualifiers?.P1545).map(c => c.mainsnak.datavalue?.value)
}

// 作者只取同一作品的结构化署名。简介里可能是译者、原作者或改编者，不能当署名。
function authorName(value) {
  if (typeof value !== 'string' || value.length > 80 || /[<>、;；\u007f\u202a-\u202e\u2066-\u2069]|^Q\d+$/.test(value.trim())) return ''
  const name = clean(value)
  return converter ? converter(name) : name
}
function withAuthors(item, names) {
  const values = new Set(item.author ? item.author.split('、') : [])
  for (const name of names) {
    if (!name || values.has(name)) continue
    if ([...values, name].join('、').length <= 180) values.add(name)
  }
  return values.size ? { ...item, author: [...values].join('、') } : item
}

// 只在用户指定作者时按已核准作品的 P50 编号批查一次。不向来源发送用户填写的姓名。
export async function bookAuthors(items, data, getJson) {
  const refs = items.map(item => {
    const entity = data.entities[item.sourceId]
    if (wikidataIdentity(item.kind, entity) !== 'confirmed') return []
    return activeValues(entity.claims, 'P50').flatMap(v => v?.['entity-type'] === 'item' &&
      typeof v.id === 'string' && /^Q[1-9]\d{0,18}$/.test(v.id) && v.id !== item.sourceId ? [v.id] : [])
  })
  const ids = [...new Set(refs.flat())]
  if (!ids.length) return items
  if (ids.length > 50) throw Error('作者数量超限')
  const languages = ['zh-hans', 'zh-cn', 'zh', 'zh-hant', 'zh-tw', 'ja', 'en']
  const response = await getJson('https://www.wikidata.org/w/api.php?' + new URLSearchParams({
    action:'wbgetentities', format:'json', origin:'*', ids:ids.join('|'), props:'labels', languages:languages.join('|'),
  }))
  if (response?.success !== 1 || response.error || !response.entities) throw Error('未能核对作者')
  const labels = new Map()
  for (const id of ids) {
    const entity = response.entities[id]
    if (entity?.id !== id || entity.missing != null || !entity.labels) throw Error('作者身份不符')
    for (const lang of languages) {
      const label = entity.labels[lang]
      const name = label?.language === lang && authorName(label.value)
      if (name) { labels.set(id, name); break }
    }
  }
  return items.map((item, i) => withAuthors(item, refs[i].map(id => labels.get(id))))
}

// conflict 剔除，unknown 仅保留初查资料，confirmed 才能提取对应平台编号。
export function wikidataIdentity(kind, entity) {
  const types = activeValues(entity.claims, 'P31').map(v => v?.id)
  const genres = activeValues(entity.claims, 'P136').map(v => v?.id)
  const has = ids => ids.some(id => types.includes(id) || genres.includes(id))
  // 新闻和动画剧集的分类也可能出现在体裁中。
  if (types.some(id => excludedTypes.includes(id)) || has(['Q1358344', 'Q63952888', 'Q581714'])) return 'conflict'
  const en = clean(entity.descriptions?.en?.value)
  const description = definitionKind(en)
  if (!description && ['manga','novel'].includes(kind) && /\b(?:television|tv|film|movie)\b/i.test(en)) return 'conflict'
  const broadFilm = kind === 'documentary' && description === 'movie'
  const broadSeries = ['documentary','variety'].includes(kind) && description === 'series' &&
    /\b(?:television|tv) series$/i.test(en) && !/\b(?:drama|comedy|thriller|fiction|fantasy|crime|scripted)\b/i.test(en)
  if (description && description !== kind && !broadFilm && !broadSeries) return 'conflict'

  const film = types.some(id => filmTypes.includes(id))
  const tvSeries = types.includes('Q5398426')
  const tv = tvSeries || types.includes('Q15416')
  const doc = has(['Q93204']), show = has(varietyTypes)
  const comic = has(comicTypes), book = has(novelTypes)
  if ((comic && kind !== 'manga') || (book && kind !== 'novel') ||
      (doc && kind !== 'documentary') || (show && kind !== 'variety') ||
      (film && !['movie','documentary'].includes(kind)) || (tv && !['series','variety','documentary'].includes(kind))) return 'conflict'

  const confirmed = {
    movie: film, series: tvSeries,
    documentary: doc && (film || tv || types.includes('Q93204')),
    variety: show && (tv || types.some(id => varietyTypes.includes(id))),
    novel: types.some(id => novelTypes.includes(id)), manga: types.some(id => comicTypes.includes(id)),
  }
  return confirmed[kind] ? 'confirmed' : 'unknown'
}

// 限定年份时只用同一个资料来源核对年份；不开启平台核对或提取平台编号。
export function verifyScreenYears(items, data) {
  return verifyEntities(items, data, false)
}
export function verifyBookIdentity(items, data) {
  return verifyEntities(items, data, true)
}
function verifyEntities(items, data, reading) {
  if (data?.success !== 1 || !data.entities || data.error) throw Error('无效资料核对')
  const result = []
  for (const item of items) {
    const entity = data.entities[item.sourceId]
    if (entity?.id !== item.sourceId || !entity.claims || entity.missing != null) throw Error('条目身份不符')
    const identity = wikidataIdentity(item.kind, entity)
    if (identity === 'conflict') continue
    const dated = withWikiYear(item, entity)
    const hit = reading && identity === 'confirmed'
      ? withAuthors(dated, activeValues(entity.claims, 'P2093').map(authorName)) : dated
    if (!reading) { result.push(hit); continue }
    if (hit.kind === 'manga' && identity === 'confirmed') {
      result.push({ ...hit, ...comicIds(entity.claims) })
      continue
    }
    // 起点作品 ID 与条目、媒介都明确才提供规范作品地址。多个相互冲突的 ID 不择一猜测。
    const ids = [...new Set(activeValues(entity.claims, 'P14786'))]
    if (hit.kind === 'novel' && identity === 'confirmed' && ids.length === 1 && typeof ids[0] === 'string' && /^[1-9]\d{0,14}$/.test(ids[0])) {
      result.push({ ...hit, qidianId:ids[0] })
    } else result.push(hit)
  }
  return result
}
