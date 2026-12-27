import * as fs from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const files = {
  电影: 'film.draft.json', 电视剧: 'series.candidate.json', 综艺: 'variety.candidate.json',
  纪录片: 'documentary.candidate.json', 小说: 'novel.candidate.json', 漫画: 'comic.candidate.json',
}
const root = new URL('../../', import.meta.url)
const isQid = value => typeof value === 'string' && /^Q[1-9]\d{0,18}$/.test(value)
const uniqueIds = values => [...new Set(values.filter(isQid))]
const idsFrom = row => Array.isArray(row.expected)
  ? uniqueIds(row.expected.map(value => typeof value === 'string' && value.match(/^wikidata:item:(Q\d+)$/)?.[1]))
  : uniqueIds([row.qid])

function claimIds(claims, property) {
  const statements = claims?.[property]
  if (!Array.isArray(statements)) return []
  const ids = []
  for (const claim of statements) {
    const snak = claim?.mainsnak
    if (!['preferred', 'normal'].includes(claim?.rank) || snak?.property !== property || snak.snaktype !== 'value') continue
    // 有终止限定、只对部分或某一序号成立的声明，不用来证明整部作品的身份。
    if (claim.qualifiers?.P582 || claim.qualifiers?.P518 || claim.qualifiers?.P1545) continue
    const data = snak.datavalue
    if (snak.datatype && snak.datatype !== 'wikibase-item') continue
    if (data?.type && data.type !== 'wikibase-entityid') continue
    if (data?.value?.['entity-type'] && data.value['entity-type'] !== 'item') continue
    ids.push(data?.value?.id)
  }
  return uniqueIds(ids)
}

const missingSite = '缺中文维基百科站点链接'
const missingItem = '条目未返回'
const isLogRow = value => !value?.claims && Array.isArray(value?.p31) && Array.isArray(value?.p136)

function facts(entity) {
  if (isLogRow(entity)) {
    // 旧快照没有声明等级和限定符，只能重判保存下来的 ID；绝不沿用以前的 pass。
    const notes = [...(entity.reasons ?? []), ...(entity.warnings ?? [])]
    return {
      id: entity.qid, missing: notes.includes(missingItem), hasZhwiki: entity.hasZhwiki ?? !notes.includes(missingSite),
      description: entity.description ?? '', p31: uniqueIds(entity.p31), p136: uniqueIds(entity.p136),
    }
  }
  const descriptions = [entity?.descriptions?.zh?.value, entity?.descriptions?.en?.value]
  return {
    id: entity?.id, missing: !entity || entity.missing != null || entity.invalid != null,
    hasZhwiki: Boolean(entity?.sitelinks?.zhwiki),
    description: descriptions.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim()).join(' / '),
    p31: claimIds(entity?.claims, 'P31'), p136: claimIds(entity?.claims, 'P136'),
  }
}

// 人物、消歧义/列表、机构、电视台、刊物、活动和奖项。体裁不能把它们变成作品。
const nonWorks = new Set([
  'Q5', 'Q4167410', 'Q4167836', 'Q13406463', 'Q11266439', 'Q95074', 'Q43229', 'Q4830453', 'Q783794',
  'Q1616075', 'Q2324556', 'Q41298', 'Q1002697', 'Q11032', 'Q1656682', 'Q618779', 'Q107655869', 'Q1364556',
])
const nonWorkText = /消歧[义義]|维基媒体列表|維基媒體列表|(?:电视台|電視臺|電視台)$|杂志|雜誌|募款活动|募款活動|[电電]影[导導]演|\b(?:disambiguation|list of|broadcaster|television station|tv channel|magazine|film director|filmmaker|manga artist|novelist|awards? ceremony)\b/i
const notSingleWork = /跨媒[介体體]|(?:电影|電影)系列|系列(?:电影|電影)|(?:影视|影視)系列|\b(?:franchise|film serial|(?:film|movie) series|series of films|(?:show|television|tv) format|cross[- ]media|transmedia)\b/i

function checkMedium(kind, { description, p31, p136 }, reasons) {
  const nonWork = p31.find(id => nonWorks.has(id))
  // “film by Taiwanese filmmaker ...” 中 by 后是创作者，不是本条目的身份。
  const definitions = description.split(' / ').map(part => part.split(/\s+by\s+/i, 1)[0])
  if (nonWork || definitions.some(part => nonWorkText.test(part))) {
    reasons.push(nonWork ? `非作品实体（P31=${nonWork}）` : '描述指向非作品实体')
    return
  }
  const type = (...ids) => ids.some(id => p31.includes(id))
  const tagged = (...ids) => type(...ids) || ids.some(id => p136.includes(id))
  if (type('Q24856', 'Q1047113', 'Q100707163', 'Q196600', 'Q21191270', 'Q3464665') || notSingleWork.test(description)) {
    reasons.push('系列总称、跨媒介、节目模式或分季分集，非独立目标作品')
    return
  }

  const text = description.normalize('NFKC')
  const graphic = /\bgraphic[ -]+(?:novels?|memoirs?)\b|(?:图像|圖像|图画|圖畫|漫画|漫畫)小[说說]/gi
  // 只移除完整的 graphic novel 短语，仍要识别同一描述中另一个独立的 novel。
  const prose = text.replace(graphic, '')
  const comic = prose !== text || tagged('Q725377', 'Q8274', 'Q1004', 'Q21198342', 'Q137637896', 'Q213369') ||
    /漫画|漫畫|\b(?:manga|manhua|manhwa|webtoons?|webcomics?|comic books?|comics|comic series)\b/i.test(text)
  const novel = tagged('Q8261', 'Q1667921', 'Q104213567') || /小[说說]|\b(?:novels?|novellas?)\b/i.test(prose)
  const game = type('Q7889') || /视觉小说|視覺小說|电子游戏|電子遊戲|\b(?:video games?|visual novels?)\b/i.test(text)
  const animation = type('Q63952888', 'Q202866', 'Q220898') || /动画|動畫|动漫|動漫|\b(?:anime|animated|animation)\b/i.test(text)
  const film = type('Q11424', 'Q20650540', 'Q24862', 'Q506240', 'Q202866') || /电影|電影|\b(?:film|movie)\b/i.test(text)
  const news = tagged('Q1358344', 'Q1962634', 'Q1684600', 'Q38926') || /新闻|新聞|\b(?:news|newsmagazine|newscast)\b/i.test(text)
  const documentaryText = /[纪紀][录錄](?:片|电影|電影|影集)|\b(?:documentary|docu-?series)\b/i.test(text)
  const documentary = tagged('Q93204', 'Q7603925') || documentaryText
  const variety = tagged('Q336181', 'Q182415', 'Q3421644', 'Q846662', 'Q622812', 'Q5227671') ||
    /综艺|綜藝|真人秀|[实實]境(?:秀|[节節]目|真人秀)|[脱脫]口秀|[选選]秀|\b(?:reality|(?:variety|talent|talk|game|dating|quiz|competition)(?: television| tv)? show)\b/i.test(text)
  const drama = /电视剧|電視劇|[连連][续續][剧劇]|电视影集|電視影集|网[络]?剧|網[絡]?劇|情[景境]喜[剧劇]|\b(?:(?:television|tv|web) drama|drama series|sitcom|soap opera)\b/i.test(text) ||
    (type('Q5398426') && (tagged('Q1366112', 'Q170238', 'Q17113138', 'Q23739') || /\b(?:drama|dramedy)\b/i.test(text)))
  const series = drama || /\b(?:(?:television|tv|web) series|mini-?series)\b/i.test(text)
  const television = series || type('Q15416', 'Q5398426') || /[电電][视視][节節]目|\b(?:tv|television)\b/i.test(text)

  // 电视系列可以是纪录片或真人秀；普通电影也可有纪录体裁。冲突优先于正向证据。
  const screen = film || television || animation || variety || documentary || news
  const other = comic || novel || game || news
  const rules = {
    电影: [film, other || variety || documentary || series],
    电视剧: [series, other || film || animation || variety || documentary],
    综艺: [variety, other || film || animation || drama || documentary],
    纪录片: [documentary && (film || television || type('Q93204', 'Q7603925') || documentaryText),
      other || animation || variety || drama],
    小说: [novel, comic || game || screen],
    漫画: [comic, novel || game || screen],
  }
  const [match, conflict] = rules[kind]
  if (conflict) reasons.push(`存在与${kind}冲突的媒介或体裁`)
  else if (!match) reasons.push(`缺少${kind}作品身份证据`)
}

// 线上传入 Wikidata 实体；离线可传 auditRow(旧日志行, kind)，或用旧日志行作第三参核对原候选。
export function auditRow(row, kind, entity) {
  const info = facts(arguments.length === 2 && isLogRow(row) ? row : entity)
  const { description, p31, p136, hasZhwiki } = info
  const qid = idsFrom(row)[0] ?? (isQid(info.id) ? info.id : null)
  const reasons = [], warnings = []
  if (!Object.hasOwn(files, kind)) reasons.push('未知媒介类别')
  else if (info.missing) reasons.push(missingItem)
  else if (info.id != null && info.id !== qid) reasons.push('条目标识与候选不符')
  else {
    if (!hasZhwiki) warnings.push(missingSite)
    if (!description) warnings.push('缺中英文描述')
    checkMedium(kind, info, reasons)
  }
  return { id: row.id, query: row.query, target: row.target, qid, description, p31, p136, hasZhwiki,
    pass: reasons.length === 0, reasons, warnings }
}

async function fetchBatch(ids, request) {
  const url = 'https://www.wikidata.org/w/api.php?' + new URLSearchParams({
    action: 'wbgetentities', ids: ids.join('|'), props: 'labels|descriptions|claims|sitelinks', languages: 'zh|en', format: 'json', origin: '*',
  })
  const signal = AbortSignal.timeout(15000)
  try {
    const response = await request(url, { signal, headers: { Accept: 'application/json', 'User-Agent': 'anime-log-media-lab/1.0 candidate-identity-audit' } })
    if (!response.ok) {
      const limited = response.status === 429 || response.headers?.has('retry-after')
      throw new Error(`Wikidata HTTP ${response.status}${limited ? ' 限流' : ''}，停止审计`)
    }
    const json = await response.json()
    const error = json?.error ?? json?.errors?.[0]
    if (error) throw new Error(`Wikidata ${error.code || 'API 错误'}，停止审计`)
    if (json?.success !== 1 || !json.entities || ids.some(id => !Object.hasOwn(json.entities, id))) {
      throw new Error('Wikidata 返回不完整，停止审计')
    }
    return json.entities
  } catch (error) {
    if (signal.aborted || error.name === 'TimeoutError') throw new Error('Wikidata 请求超时，停止审计', { cause: error })
    throw error
  }
}

// 依赖可替换为内存实现；导入本模块不读取候选、不请求站点、不写日志。
export async function runAudit(only, { request = fetch, io = fs, wait = sleep } = {}) {
  const dir = new URL('logs/media-lab/', root)
  let requested = false
  for (const [kind, file] of Object.entries(files)) {
    if (only && only !== kind && only !== file.split('.')[0]) continue
    const labels = JSON.parse(await io.readFile(new URL(`docs/media-evaluation/${file}`, root), 'utf8'))
    const ids = [...new Set(labels.flatMap(idsFrom))]
    const entities = {}
    for (let i = 0; i < ids.length; i += 50) {
      if (requested) await wait(2200)
      requested = true
      Object.assign(entities, await fetchBatch(ids.slice(i, i + 50), request))
    }
    const rows = labels.map(row => auditRow(row, kind, entities[idsFrom(row)[0]]))
    const pass = rows.filter(row => row.pass).length
    const result = { kind, file, checked: rows.length, pass, review: rows.length - pass, rows }
    await io.mkdir(dir, { recursive: true })
    await io.writeFile(new URL(file.replace('.json', '-identity-audit.json'), dir), JSON.stringify(result, null, 2) + '\n', 'utf8')
    console.log(kind, pass, '/', result.checked, '通过身份规则，待复核', result.review)
  }
}

if (import.meta.main) {
  try { await runAudit(process.argv[2]) } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
