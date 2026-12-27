import { REGION_LABEL, STATUS_LABEL, TYPE_LABEL, type SeasonRow } from '@/types'
import { countOf, numeral } from '@/lib/assistantReferences'
import { currentPlanMonth } from '@/lib/monthPlan'
import { parseWatchDate } from '@/lib/watchdate'

export const dimensions = { status: '观看状态', type: '类型', origin: '产地', source: '来源', run: '播出状态',
  kind: '季别', year: '年份', tags: '题材', series: '系列', plan: '月计划', pool: '卡池', before: '前置季度',
  total: '总集数', watched: '已看', aired: '已播', pending: '已播未看', percent: '进度', last: '上次观看',
  created: '收录时间', title: '片名', minutes: '时长', order: '原顺序' }
export type Dimension = keyof typeof dimensions
export type Sort = { by: Dimension; desc: boolean }
export type Rule = { by: Dimension; not?: boolean; values?: string[]; min?: number; max?: number; unknown?: boolean }
export interface Period { start: number; end: number; label: string; negative: boolean }
export interface InsightQuery {
  rules: Rule[]
  sort?: Sort
  group?: Dimension
  period?: Period
  month?: string
  limit?: number
  pending?: boolean
  distinct?: boolean
  finish?: boolean
  estimate?: number
  unavailable?: string
}

export const sourceLabels: Record<string, string> = { bili: 'B站', bgm: 'Bangumi', iqiyi: '爱奇艺', tencent: '腾讯', youku: '优酷' }
export const genres = '奇幻 科幻 恋爱 日常 悬疑 推理 机战 治愈 热血 搞笑 校园 战斗 冒险 后宫 百合 音乐 运动 美食 历史 武侠 仙侠 玄幻 原创 漫画改 游戏改 轻小说改 喜剧 动作 恐怖 轻松 下饭'.split(' ')
export const recognizedTags = (text: string) => genres.filter(tag => text.includes(tag))
export const normalized = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

const terms: Partial<Record<Dimension, Record<string, RegExp>>> = {
  origin: { cn: /国漫|国产|中国(?:大陆)?(?:动画)?|大陆动画|中国大陆/, jp: /日漫|日本|日番|日系/, other: /其他产地|其他地区/ },
  type: { movie: /电影|剧场版|movie/, tv: /tv|电视动画|电视番/, short: /泡面番?|短篇|短番/, ova: /ova|oad/, comic: /漫剧|动态漫(?:画)?/ },
  status: { watching: /在追|在看|追番中|追看中|观看中/, wish: /想看|待看清单/, done: /(?<!没|未|能|不|没能|可以|要|想|够|以)看完(?!它|这|一|整)|已完成/, dropped: /弃番|已弃|弃掉|弃了/ },
  kind: { main: /正片|正传/, extra: /番外|特别篇/ },
  run: { finished: /(?<!没|未|没[有])完结|播[放出]?完(?:了|毕)?/, airing: /在播|连载|更新中|还在更|未完结|没完结/, upcoming: /未开播|尚未播|还没播/, caught: /追平|跟上更新/ },
  source: { bili: /b站|哔哩哔哩|bili(?:bili)?/, bgm: /bangumi|bgm/, iqiyi: /爱奇艺|iqiyi/, tencent: /腾讯/, youku: /优酷/ },
}
const fields: [Dimension, RegExp][] = [
  ['pending', /已播(?:出)?(?:但|还)?(?:未看|没看)|可看集数|未看集数|待看集数|还(?:有|剩).*没看/], ['last', /上次观看|最近(?:观看|看过|看|记录)|最后(?:观看|看过|看)|观看日期|观看时间/],
  ['created', /收录(?:时间|日期)|添加(?:时间|日期)|入库|最近收录/], ['year', /年份|年代|开播年/], ['title', /名称|名字|片名|标题|番名/],
  ['run', /播出状态|放送状态|完结情况/], ['status', /状态|看完情况/], ['type', /类型|类别|形式/], ['origin', /产地|地区|国家|国别/],
  ['source', /来源|平台|数据源/], ['series', /系列|作品/], ['tags', /标签|题材/], ['percent', /百分比|进度/], ['minutes', /时长/],
  ['watched', /已看|看过|观看集数/], ['aired', /已播|已更新|播出集数/], ['total', /集数|总集|长度/], ['plan', /月计划/],
]
function field(text: string) { return fields.find(([, re]) => re.test(text))?.[0] }

export function valueLabel(by: Dimension, value: string) {
  const maps: Partial<Record<Dimension, Record<string, string>>> = { status: STATUS_LABEL, type: TYPE_LABEL, origin: REGION_LABEL,
    source: sourceLabels, run: { finished: '已完结', airing: '连载中', upcoming: '未开播', caught: '已追平' },
    kind: { main: '正片', extra: '番外' }, plan: { yes: '在计划内', no: '不在计划内' },
    before: { yes: '已满足', no: '未满足' }, pool: { yes: '在卡池中' } }
  return maps[by]?.[value] ?? value
}

export function describeRule(rule: Rule) {
  const { by, values, min, max, unknown, not } = rule
  const value = unknown ? '未知' : values ? values.map(v => valueLabel(by, v)).join(' / ')
    : min === max ? `=${min}` : [min != null && `≥${min}`, max != null && `≤${max}`].filter(Boolean).join(' 且 ')
  return `${not ? '排除' : ''}${dimensions[by]}：${value}`
}

function watchPeriod(q: string, now: Date): Period | undefined {
  const ago = q.match(new RegExp(`(?:近|过去|最近)?(${numeral})天(?:以?内|都|没有|没|未|来|看|观看|有记录|前)`))
  const marker = q.match(/今天|昨天|前天|本周|这周|上周|本月(?!计划)|这个月(?!计划)|上个月(?!计划)|上月(?!计划)|今年|去年|(?:19|20|21)\d{2}(?:年\d{1,2}月(?:\d{1,2}日?)?|[-/]\d{1,2}(?:[-/]\d{1,2})?|年)|\d{1,2}月(?:\d{1,2}日?|份)?(?!计划)/)?.[0]
  if (!/看(?:过|了|的|完|没|多少|番|哪|几)|观看|推进|记录|没看|未看|回顾/.test(q) || (!marker && !ago)) return
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate()
  const range = (start: Date, end: Date, label: string) => ({ start: +start, end: +end, label,
    negative: /(?:没(?:有)?|未)(?:看|观看|记录)|没再看/.test(q) && !/没看完/.test(q) })
  if (ago) {
    const n = countOf(ago[1])
    if (n && n < 100000) return range(new Date(y, m, d + 1 - n), new Date(y, m, d + 1), `近 ${n} 天`)
  }
  if (!marker || (/(?:开播|播出|上映|出品|出品于)/.test(q) && !/观看日期/.test(q))) return
  if (/今天|昨天|前天/.test(marker)) {
    const day = d - ['今天', '昨天', '前天'].indexOf(marker)
    return range(new Date(y, m, day), new Date(y, m, day + 1), marker)
  }
  if (marker.includes('周')) {
    const day = d - (now.getDay() + 6) % 7 - (marker === '上周' ? 7 : 0)
    return range(new Date(y, m, day), new Date(y, m, day + 7), marker)
  }
  if (/^(本|这|上)/.test(marker)) {
    const month = m - Number(marker.startsWith('上'))
    return range(new Date(y, month), new Date(y, month + 1), marker)
  }
  const absolute = marker === '今年' ? `${y}` : marker === '去年' ? `${y - 1}` : /^\d{1,2}月/.test(marker) ? `${y}年${marker}` : marker
  const date = parseWatchDate(absolute)
  if (!date) return
  const dt = new Date(date.ts), yr = dt.getFullYear(), mo = dt.getMonth(), day = dt.getDate()
  return range(new Date(yr, mo, day), date.precision === 'year' ? new Date(yr + 1, 0) :
    date.precision === 'month' ? new Date(yr, mo + 1) : new Date(yr, mo, day + 1), marker)
}

const excluded = /(?:排除|除去|除了?|去掉|不要|不是|不含|不想看|不看|不选|不推|不包括|不算|不在|别推|别选|剔除|过滤掉|非)(?:所有|已经|已|的|那些|掉|在)?$/
function categoryRules(q: string, rules: Rule[]) {
  for (const [name, patterns] of Object.entries(terms)) {
    const by = name as Dimension
    const matches = Object.entries(patterns).map(([key, re]) => ({ key, match: re.exec(q) }))
      .filter(item => item.match).sort((a, b) => a.match!.index - b.match!.index)
    let last = 0, not = false
    for (const { key, match } of matches) {
      const prefix = q.slice(last, match!.index)
      not = excluded.test(prefix) || (not && /^(?:、|和|或|及|,|还有)$/.test(prefix))
      last = match!.index + match![0].length
      const same = rules.find(r => r.by === by && !!r.not === not && r.values)
      if (same) same.values!.push(key)
      else rules.push({ by, values: [key], not })
    }
  }
  for (const match of q.matchAll(new RegExp(`(?:${genres.join('|')})`, 'g'))) {
    const start = q.slice(0, match.index)
    if (/观看$|查看$/.test(start) && match[0] === '历史') continue
    const not = excluded.test(start)
    const same = rules.find(r => r.by === 'tags' && !!r.not === not && r.values)
    if (same && /(?:或|或者|、)$/.test(start)) same.values!.push(match[0])
    else rules.push({ by: 'tags', values: [match[0]], not })
  }
}

function numericRules(text: string, rules: Rule[]) {
  const pattern = new RegExp(`(已播未看|已播没看|未看|没看|待看|已看|看了|看到|已播|已更新|总集数?|进度|集数|年份)?(?:在|为|第|是|有|了|到|还剩)?(不超过|不高于|至多|最多|不少于|至少|不低于|超过|多于|大于|高于|少于|低于|小于|不到|等于|只有|>=|<=|>|<|=)?(${numeral})(?:[集年%]?(?:到|至|~|—|-|～)(${numeral}))?(集|话|%|年)(以内|以下|以上|之内|内|起|之前|之后|前|后)?`, 'g')
  for (const m of text.matchAll(pattern)) {
    const [, label = '', op, a, b, unit, suffix] = m
    const prefix = text.slice(0, m.index)
    if (/(?:第|前|观看日期)$/.test(prefix) && !label) continue
    const by = unit === '%' ? 'percent' : unit === '年' ? 'year' : /未看|没看|待看/.test(label) ? 'pending' :
      /已看|看了|看到|进度/.test(label) ? 'watched' : /已播|已更新/.test(label) ? 'aired' : 'total'
    const low = countOf(a), high = b ? countOf(b) : undefined
    if (by === 'year' && low < 1000) continue
    const rule: Rule = { by, not: excluded.test(prefix) }
    if (high != null) { rule.min = low; rule.max = high }
    else if (/^(?:不超过|不高于|至多|最多|<=)$/.test(op) || /以下|内/.test(suffix)) rule.max = low
    else if (/^(?:不少于|至少|不低于|>=)$/.test(op) || /以上|起/.test(suffix)) rule.min = low
    else if (/^(?:超过|多于|大于|高于|>)$/.test(op) || /后/.test(suffix)) rule.min = low + 1
    else if (/^(?:少于|低于|小于|不到|<)$/.test(op) || /前/.test(suffix)) rule.max = low - 1
    else { rule.min = low; rule.max = low }
    rules.push(rule)
  }
}

export function parseInsightQuery(text: string, now = new Date()): InsightQuery {
  const query: InsightQuery = { rules: [] }
  const { rules } = query
  let q = normalized(text).replace(/《[^》]+》|「[^」]+」|“[^”]+”/g, '')
    .replace(/已播(?:出)?(?:但)?(?:还)?(?:没看|未看)/g, '已播未看')
    .replace(/(已看|已播|已播未看)集数(?=在|为|是|不|超|至|最|大|小|\d)/g, '$1')
  query.period = watchPeriod(q, now)
  if (/观看日期|观看记录/.test(q) && /\d{4}[-年/]\d{1,2}/.test(q) && !query.period) query.unavailable = '请核对查询的观看日期。'
  if (query.period) q = q.replace(query.period.label, '').replace(/(?:观看|查看)历史/g, '')
  if (/按.+(?:分组|统计|归类|汇总|分布|占比)|分布|占比|各(?:个)?(?:类|地|年|平台|状态)|分组/.test(q)) {
    query.group = field(q.match(/(?:按|各个?|每个?|分)([^,，]{1,8}?)(?:分组|统计|归类|汇总|分布|占比)/)?.[1] ?? q) ?? 'status'
  }
  if (/排序|排名|排行|从(?:多|少|高|低|长|短|早|晚|新|旧|大|小)到|升序|降序|倒序|正序|最多|最少|最短|最长|按.+排|按(?:集数|进度|已看|最近看|片名|年份|总集|已播)|最近(?:看过|观看|收录)/.test(q)) {
    const by = field(q.split('按').at(-1) ?? q) ?? (/最多|最少|最短|最长/.test(q) ? 'total' : undefined)
    if (by) query.sort = { by, desc: /降序|倒序|从(?:多|高|长|晚|新|大)到|最多|最长/.test(q) ||
      (!/正序|升序|从(?:少|低|短|早|旧|小)到|最少|最短/.test(q) && by !== 'title') }
  }
  if (/原顺序/.test(q)) query.sort = { by: 'order', desc: false }
  const limit = q.match(new RegExp(`(?:前|top|最多列|只要前?)(${numeral})(?!${numeral}|[天集年月分周])(?:个|部|项|条|名|季)?`))
  if (limit) query.limit = countOf(limit[1])
  if (/按(?:作品|系列)去重|每(?:部|个系列)(?:作品)?只(?:留|取)一/.test(q)) query.distinct = true
  if (/已播未看|可看集数|未看集数|还(?:剩|有).*(?:没看|未看)|(?:多少|几)集(?:没看|未看)|(?:未看|没看)(?:了|有)?(?:多少|几)集|待看集数/.test(q)) query.pending = true
  if (/月计划/.test(q)) {
    const current = currentPlanMonth(+now)
    const m = q.match(/(?:(\d{4})年)?(\d{1,2})月计划/)
    const month = m ? `${m[1] ?? current.slice(0, 4)}-${m[2].padStart(2, '0')}` : current
    query.month = month
    if (!m && /[上下](?:个)?月计划/.test(q)) {
      query.month = new Date(Date.UTC(+current.slice(0, 4), +current.slice(5) - (/上(?:个)?月计划/.test(q) ? 2 : 0), 1)).toISOString().slice(0, 7)
    }
    if (query.group !== 'plan') rules.push({ by: 'plan', values: ['yes'], not: /(?:不在|排除|没在|未加入|非|不含)(?:本|这|当|上|下)?(?:个)?月计划/.test(q) })
    q = q.replace(/(?:\d{4}年)?\d{1,2}月计划/g, '')
  }
  if (/卡池/.test(q)) rules.push({ by: 'pool', values: ['yes'] })
  if (/不要.*前置|前置.*(?:看完|满足)|排除.*前置|不缺前置/.test(q)) {
    rules.push({ by: 'before', values: ['yes'] })
    q = q.replace(/前置(?:季度|季)?(?:已经|已|都)?看完/g, '')
  }
  if (/未收录|没(?:有)?收录|库外|排除(?:已)?收录|不在库/.test(q)) query.unavailable = '当前只核对本地已收录季度，无法据此列出库外候选。'
  if (/没(?:有)?看完|未看完|没追完|还在看/.test(q)) {
    // 未看完默认指仍在追或想看的条目。明确提到弃番时尊重其单独的筛选条件。
    const includeDropped = terms.status!.dropped.test(q)
    rules.push({ by: 'status', not: true, values: includeDropped ? ['done'] : ['done', 'dropped'] })
    q = q.replace(/没(?:有)?看完|未看完|没追完/g, '')
  }
  if (/(?:排除|去掉|不要|不推)(?:已经|已)看(?!完)/.test(q)) rules.push({ by: 'watched', max: 0 })
  else if (!query.period && !query.pending && /(?:从没看|没(?:有)?看过|未看过|未开始|没开始|还没看|没看$|(?<!已播)未看(?!集)|没动过)/.test(q)) rules.push({ by: 'watched', max: 0 })
  else if (!query.period && !/最近看过|最后看过/.test(q) && /看过|有进度|开始看/.test(q)) rules.push({ by: 'watched', min: 1, not: /排除.*看过|去掉看过|不要看过|不推看过/.test(q) })
  if (/能看完|可以看完|看得完|看完整|一口气看完/.test(q)) {
    query.finish = true
    q = q.replace(/能看完|可以看完|看得完|看完整|一口气看完/g, '')
  }
  const estimate = q.match(new RegExp(`(?:按|估算|假设)每集(?:约|算)?(${numeral})分钟`))
  if (estimate) { query.estimate = countOf(estimate[1]); q = q.replace(estimate[0], '') }
  const time = q.match(new RegExp(`(${numeral}|半)(?:个)?(小时|分钟)(半)?`))
  if (time) rules.push({ by: 'minutes', max: (time[1] === '半' ? .5 : countOf(time[1])) * (time[2] === '小时' ? 60 : 1) + (time[3] ? 30 : 0) })
  if (/无来源|没有来源|没来源|手动添加|无数据源/.test(q)) rules.push({ by: 'source', unknown: true, not: /排除|不要|去掉/.test(q) })
  if (/未标注|未知|不明|缺少|未核实|不详/.test(q)) {
    const dim = field(q.match(/(?:未知|不明|缺少|未核实|未标注|不详)(?:的)?(.{2,5})/)?.[1] ?? '') ?? field(q) ?? 'origin'
    rules.push({ by: dim, unknown: true, not: /排除|不要|去掉/.test(q) })
  }
  categoryRules(q.replace(/不想看/g, '不要'), rules)
  numericRules(q, rules)
  return query
}

export function yearOf({ work, season }: SeasonRow) {
  const year = (season.sourceYear || work.yearSeason)?.match(/(?:19|20|21)\d{2}/)
  return year ? Number(year[0]) : null
}
