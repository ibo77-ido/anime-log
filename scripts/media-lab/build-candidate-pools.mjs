// 获取公共条目的结构化证据，仅供标注参考，不调用产品检索。一次仅一类，串行、限时、遇限流即停。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { toSimplified } from '../../server/search-script.mjs'
import { validateSet, isDevelopmentExample } from './blind.mjs'
import { auditRow } from './audit-candidate-identities.mjs'

// 采集与离线回放共用同一组类型；不能靠描述给缺失或错类的绑定补证据。
const bindingTypes = {
  variety: ['Q336181', 'Q3421644', 'Q182415', 'Q846662', 'Q622812'],
  documentary: ['Q11424', 'Q24862', 'Q5398426', 'Q506240'],
  novel: ['Q1667921', 'Q104213567', 'Q8261'],
  comic: ['Q21198342', 'Q137637896', 'Q213369', 'Q725377'],
}
const values = name => bindingTypes[name].map(qid => 'wd:' + qid).join(' ')
const configs = {
  series: ['电视剧', 'ser', '?item wdt:P31 wd:Q5398426 .', 'P580'],
  variety: ['综艺', 'var', `VALUES ?genre { ${values('variety')} } ?item wdt:P31|wdt:P136 ?genre .`, 'P580'],
  documentary: ['纪录片', 'doc', `VALUES ?form { ${values('documentary')} } ?item wdt:P31 ?form; wdt:P136 wd:Q93204 .`, 'P577'],
  novel: ['小说', 'nov', `VALUES ?form { ${values('novel')} } ?item wdt:P31 ?form .`, 'P577'],
  comic: ['漫画', 'comic', `VALUES ?form { ${values('comic')} } ?item wdt:P31 ?form .`, 'P580'],
}
const root = new URL('../../', import.meta.url)
const file = name => new URL('logs/media-lab/' + name, root)
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const headers = { 'User-Agent': 'ibo77-ido/anime-log/0.4.0-rc.2 (https://github.com/ibo77-ido/anime-log)', Accept:'application/sparql-results+json' }
export async function collect(name) {
  const [, , clause, date] = configs[name]
  await mkdir(file(''),{recursive:true})
  const rows = []
  for (const recent of [true,false]) {
    // 小说原版常只有外文条目，不能把旧作的新译本日期拿来填近期。
    const extra = name === 'novel' && recent
    const articleLang = extra ? 'en' : 'zh'
    const query = `SELECT DISTINCT ?item ?label ?article ?date ?description ?genre ?form ?count WHERE {
      ${extra ? '?item wdt:P7937 wd:Q8261 . BIND(wd:Q8261 AS ?form)' : clause}
      ?item wdt:${date} ?date; wikibase:sitelinks ?count .
      FILTER (?date ${recent ? '>=' : '<'} "2024-01-01T00:00:00Z"^^xsd:dateTime)
      ?article schema:about ?item; schema:isPartOf <https://${articleLang}.wikipedia.org/>; schema:name ?label .
      OPTIONAL { ?item schema:description ?description. FILTER (LANG(?description)="en") }
      FILTER NOT EXISTS { VALUES ?notWork { wd:Q5 wd:Q4167410 wd:Q21191270 wd:Q3464665 wd:Q63952888 } ?item wdt:P31 ?notWork }
    } LIMIT ${recent ? 300 : 1000}`
    const url = 'https://query.wikidata.org/sparql?' + new URLSearchParams({ query, format:'json' })
    const response = await fetch(url, { headers, signal:AbortSignal.timeout(65000), redirect:'error', credentials:'omit' })
    if (!response.ok) throw Error(`查询失败 ${response.status}，停止采集：${name}`)
    const bindings = (await response.json())?.results?.bindings
    if (!Array.isArray(bindings)) throw Error('结构异常，停止采集')
    console.log(name, recent ? '2024+' : '早期', bindings.length)
    rows.push(...bindings)
    await wait(1800)
  }
  const path = file(`${name}-bindings-${Date.now()}.json`)
  await writeFile(path, JSON.stringify(rows), {flag:'wx'})
  console.log(path.pathname)
  return rows
}

const key = s => toSimplified(s).normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu,'')
const id = field => field?.value?.match(/^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,18})$/)?.[1]
const groups = { 热门:25, 近期:20, 长尾:25, 别名:15, 版本:15 }
const dateLimit = '2026-12-25'
const byCount = (a,b) => b.count - a.count || a.qid.localeCompare(b.qid, 'en')

function bindingDate(value) {
  const date = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(value)?.[1]
  if (!date || date < '0001-01-01' || date > dateLimit || !Number.isFinite(Date.parse(value))) return
  // Date.parse 会把非闰年的 2 月 29 日等归到下月，须用原始日历日回查。
  if (new Date(date).toISOString().slice(0,10) === date) return date
}

export function candidates(name, bindings) {
  const [kind,,,prop] = configs[name]
  const seen = new Map()
  for (const b of bindings) {
    const qid = id(b.item), date = bindingDate(b.date?.value), label = b.label?.value?.trim()
    const article = b.article?.value
    if (!qid || !label || !/^https:\/\/(?:en|zh)\.wikipedia\.org\/wiki\/[^\s]+$/.test(article)) continue
    if (!date) continue
    const row = seen.get(qid) ?? { qid, label, article, date, count:Number(b.count?.value) || 0,
      description:b.description?.value || '', forms:new Set(), genres:new Set() }
    if (date < row.date) row.date = date
    if (id(b.form)) row.forms.add(id(b.form))
    if (id(b.genre)) row.genres.add(id(b.genre))
    seen.set(qid,row)
  }
  const pool = []
  for (const row of seen.values()) {
    const { qid, article, label, description, count } = row
    const original = label.replace(/\s+\([^()]+\)$/u,'').trim()
    const title = toSimplified(original), year = Number(row.date.slice(0,4))
    const expected = ['wikidata:item:' + qid]
    if (!key(title) || title.length > 80 || /[:：]\/\/|[\x00-\x1f]|列表|消歧义|成人漫画|色情|分集|锦标赛|运动会|颁奖典礼|第[一二三四五六七八九十\d]+季|^(?:目录|分类|模板|角色|人物|剧情|设定|年表)/u.test(title)) continue
    if (isDevelopmentExample(kind,title,expected) || isDevelopmentExample(kind,original,expected)) continue
    // 年份冲突不按较新的上映/译本年份自动分层。
    const descriptionYear = /\b((?:18|19|20)\d{2})\b/.exec(description)?.[1]
    const labelYear = /\(((?:18|19|20)\d{2})年/.exec(label)?.[1]
    if ([descriptionYear, labelYear].some(y => y && Number(y) !== year)) continue
    if (name === 'variety' && /current affairs|morning show|news|political|interview/i.test(description)) continue
    const p31 = [...row.forms], p136 = [...row.genres]
    if (name === 'series') p31.push('Q5398426')
    else {
      const ids = name === 'variety' ? p136 : p31
      if (!ids.length || !ids.every(qid => bindingTypes[name].includes(qid))) continue
    }
    if (name === 'documentary') p136.push('Q93204')
    // 查询只返回命中的类型片段，并非完整声明；最终仍需全量实体审计。
    if (!auditRow({ qid, description, p31, p136 },kind).pass) continue
    if (name === 'series' && !/drama|sitcom|soap opera|thriller|comedy|mystery/i.test(description)) continue
    if (name === 'documentary' && !/documentary/i.test(description)) continue
    if (name === 'novel' && !/\bnovel\b/i.test(description)) continue
    const proof = name === 'novel' && row.forms.has('Q8261') && article.startsWith('https://en.') ? 'P7937=Q8261' :
      name === 'variety' ? `P31 或 P136=${p136.join('/')}` : [p31.length && `P31=${p31.join('/')}`,p136.length && `P136=${p136.join('/')}`].filter(Boolean).join('，')
    const evidence = `${article} ; https://www.wikidata.org/wiki/${qid}（${proof}，${prop} 返回中最早年=${year}，站点链接数=${count}；待独立复核）`
    pool.push({qid, title, year, original, count, expected, evidence, target:`${title} · ${year} · ${kind} · ${label}`})
  }
  return pool.sort(byCount)
}

export function buildPool(name, draft, bindings, excluded = new Set()) {
  const [kind,prefix] = configs[name]
  const auto = candidates(name,bindings).filter(r => !excluded.has(r.qid))
  const drafts = draft.filter(d => d.kind === kind && !isDevelopmentExample(kind,d.query,d.expected)).map(d => ({
    ...d, title:d.query, qid:d.expected.find(ref => ref.startsWith('wikidata:item:'))?.split(':')[2],
    year:Number(/ · (?:[^·]+ · )?((?:18|19|20)\d\d)/u.exec(d.target)?.[1]),
  })).filter(d => d.qid && !excluded.has(d.qid))
  const used = new Set(), titles = new Set(), queries = new Set(), selected = []
  function take(group, rows, queryOf = row => row.title) {
    let needed = groups[group]
    for (const r of rows) {
      if (used.has(r.qid) || titles.has(key(r.title))) continue
      const query = queryOf(r)
      if (!query || !key(query) || queries.has(key(query)) || isDevelopmentExample(kind,query,r.expected)) continue
      used.add(r.qid); titles.add(key(r.title)); queries.add(key(query))
      selected.push({kind,group,query,target:r.target,evidence:r.evidence,expected:r.expected})
      if (--needed === 0) return
    }
    throw Error(`${kind}「${group}」仍缺 ${needed} 项，不用其他分层填充`)
  }
  take('近期', [...drafts, ...auto].filter(r=>r.year >= 2024 && r.year <= 2026).sort((a,b) => b.year-a.year))
  // 榜单、获奖或栏目档案只作待核的热门候选；站点链接量仅作长尾抽样代理，均非实际热度。
  take('热门', [...drafts, ...auto.filter(r => r.count >= 10)])
  take('别名',auto.filter(r=>r.original !== r.title), r=>r.original)
  take('版本',auto.filter(r => r.year >= 1800 && r.year < 2024).sort((a,b)=> Number(b.target.includes('('))-Number(a.target.includes('('))), r=>`${r.title} ${r.year}`)
  take('长尾',auto.filter(r => r.count > 0 && r.count <= 6 && r.year < 2024).sort((a,b) => a.count-b.count || b.year-a.year))
  const order = Object.keys(groups)
  const rows = selected.sort((a,b) => order.indexOf(a.group)-order.indexOf(b.group))
    .map((row,i)=>({id:prefix+String(i+1).padStart(3,'0'), ...row}))
  validateSet(rows)
  return rows
}

if (import.meta.main) {
  const {values:{kind:name,input,live,save,exclude}} = parseArgs({options:{kind:{type:'string'},input:{type:'string'},live:{type:'boolean'},save:{type:'boolean'},exclude:{type:'string'}}})
  if (!Object.hasOwn(configs,name) || Boolean(input) === Boolean(live)) throw Error('指定 --kind series|variety|documentary|novel|comic，选择 --live 或 --input 既有采集.json；--save 才更新未冻结的候选池')
  await mkdir(file(''),{recursive:true})
  const path = ext => new URL(`docs/media-evaluation/${name}.${ext}`,root)
  const data = input ? await read(input) : await collect(name)
  const hold = await read(new URL('docs/media-evaluation/identity-hold.json',root))
  const excluded = new Set([...Object.keys(hold[name] ?? {}), ...(exclude ? await read(exclude) : [])])
  const pool = buildPool(name,await read(path('draft.json')),data,excluded)
  const {kind,digest} = validateSet(pool)
  const source = createHash('sha256').update(JSON.stringify(data)).digest('hex')
  console.log(name, pool.length, digest, '来源指纹', source)
  if (save) {
    const md = `# ${kind}候选池（未冻结）\n\n基准日 ${dateLimit}，100 项。只用于标注复核，不能交给首查执行者、调参或计分。\n\n` +
      `热门 25：优先保留原草稿，缺项取站点链接较多的条目；近期 20：2024–2026 年的日期候选；长尾 25：早于 2024 年、1–6 个站点链接；别名 15：直接使用原条目中的繁体写法；版本 15：附真实日期字段中的年份。站点数、奖项与档案不代表实际热度。\n\n` +
      `公开条目仅作线索。须另核原版首发、题名、版本、作者、独立证据、分层代表性及可接受的多源标识。${name==='novel'?'近期使用英文原名和 P7937 小说形式，不代表中文网文覆盖。':''}\n\n` +
      `生成工具：[build-candidate-pools.mjs](../../scripts/media-lab/build-candidate-pools.mjs)。原始采集指纹：\`${source}\`。候选指纹：\`${digest}\`。\n`
    await writeFile(path('candidate.json'), JSON.stringify(pool,null,2)+'\n')
    await writeFile(path('candidate.md'), md)
  }
}
