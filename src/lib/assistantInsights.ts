import type { SeasonRow } from '@/types'
import { activeRows, fingerprint, hasReference, hasResultPosition, insightTitle, pageFor, pageRange, referenceSelection, scopeStamp, validList,
  INSIGHT_PAGE_SIZE, type ResultRef } from '@/lib/assistantReferences'
import { adviceMode, excludedByFeedback, explain, namedRows, nextSeason, rankSuggestions, recapText, requestedCount,
  type AdviceMode, type Explanation } from '@/lib/assistantInsightsAdvice'
import { aggregate, collectFacts, compareFacts, matchesFacts, type Facts } from '@/lib/assistantInsightsFacts'
import { describeRule, dimensions, normalized, parseInsightQuery, type InsightQuery } from '@/lib/assistantInsightsFilters'

export interface InsightResult {
  message: string
  ids: string[]
  selectedIds: string[]
  intent?: 'month' | 'open' | 'wish'
  mode: 'list' | 'clarify' | AdviceMode
  ref: ResultRef
  page: number
  checked: number
  matched: number
  unknown: number
  workCount: number
  query: InsightQuery
  stats: ReturnType<typeof aggregate>
  sortReason: string
  notes: string[]
  explanations?: Explanation[]
  /** 限定范围内重新抽取使用原候选 ID，不从历史文本重建，也不保存偏好。 */
  poolIds?: string[]
  served?: string[]
  exportPreview?: boolean
}

const scopeName = '本地番库'
const missing = '没有可核对的结果编号，请先查询或重新选择季度。'
export const expiredInsight = '范围、资料或进度已变化，原编号已失效。请重新查询并选择，不会套用当前列表顺序。'
const listing = /全库|整个番库|我的番库|库里|库中|番库有|本地库|我有多少|已收录|查找|找出|找一下|筛选?|列出|列一下|列个|有哪些|哪几|哪些|多少|清单|列表|合计|总共|统计|汇总|概况|分组|占比|分布|排序|按.+排|排行|前\d+名|进度如何|月计划里|只保留|仅保留|只看|只要|再按|改按|排除|按刚才条件|按上次条件/
const continuation = /只(?:保留|要|看|从|留|选)|再(?:按|筛|从|选|排)|改按|换成按|其中|上次|刚才|结果|这些|那些|已选|按.+(?:排序|排|分|到)|^(?:按|排除|去掉|除了|限制|保留|筛出|缩小|仅|换|不要这)|以内|以下|以上|也要|再加个条件/
const writeOrOther = /记住|偏好设置|删除|撤[销回]|清空(?:记录|番库|历史)|取消订阅|提醒|订阅|计划安排|排期|重排|重置|备份|同步|恢复|导入|补记|打卡|记(?:一下|到|为|上|录到)|改成(?:在追|看完|弃番|想看)|标(?:为|成|记)|设为|加一集|看了.+集(?!.*(?:多少|哪些))|进度改|打开(?:设置|周历|抽卡|月计划)|任务|查重复|重复项|新消息|帮我安排|周计划|排个|排一|联网|网上|全网|新闻|公告|查资料|找资源|搬家|体检|剧情搜索|推荐反馈/

function clarify(message: string, previous?: InsightResult): InsightResult {
  if (previous) return { ...previous, message, intent: undefined, exportPreview: false }
  return { message, ids: [], selectedIds: [], mode: 'clarify', page: 0, checked: 0, matched: 0, unknown: 0, workCount: 0,
    query: { rules: [] }, stats: aggregate([]), sortReason: '', notes: [],
    ref: { version: 1, at: Date.now(), scope: '', order: '', evidence: '', from: scopeName } }
}

export function changeInsightPage(result: InsightResult, page: number): InsightResult {
  if (page < 0 || page >= Math.ceil(result.ids.length / INSIGHT_PAGE_SIZE)) return clarify('没有这一页，编号和已选项保持不变。', result)
  const { start, end } = pageRange({ ...result, page })
  return { ...result, page, message: `共 ${result.ids.length} 季，当前 ${start + 1}–${end}。`, intent: undefined, exportPreview: false }
}

export function chooseInsights(result: InsightResult, selected: string[], index: ReadonlyMap<string, SeasonRow>, intent?: InsightResult['intent']): InsightResult {
  const set = new Set(selected)
  const selectedIds = result.ids.filter(id => set.has(id))
  if (intent && !selectedIds.length) return clarify('当前没有已选项，请先选择季度。', result)
  if (intent === 'open' && selectedIds.length !== 1) return clarify('一次只能打开一季，请指定一个编号。', result)
  if (selectedIds.length !== set.size || selectedIds.some(id => !index.has(id))) return clarify(expiredInsight)
  const names = selectedIds.slice(0, 5).map(id => `第 ${result.ids.indexOf(id) + 1} 项 ${insightTitle(index.get(id)!)}`).join('、')
  const action = intent === 'month' ? '，待预览加入本月计划' : intent === 'wish' ? '，待预览加入想看' : ''
  const message = selectedIds.length ? `已选 ${selectedIds.length} 季${action}：${names}${selectedIds.length > 5 ? '等' : ''}。` : '当前未选择季度。'
  return { ...result, selectedIds, message, intent, exportPreview: false }
}

function requestedAction(q: string): InsightResult['intent'] {
  if (/(?:加入?|放入?|放到|移入|存入|列入|排入|放进|加进|加到)(?:本|这个|当)?月计划|月计划.*(?:加入|放入)/.test(q)) return 'month'
  if (/(?:加入?|放入|放进|加到|加进|移入|设为)想看/.test(q)) return 'wish'
  if (/打开|查看详情|看一下详情|进去看看/.test(q)) return 'open'
}

function summary(result: InsightResult, q: string) {
  const { checked, matched, unknown, stats, query, ids, mode, workCount } = result
  const parts: string[] = []
  if (mode === 'recommend' || mode === 'draw') {
    parts.push(ids.length ? `${mode === 'draw' ? '抽到' : '推荐'} ${ids.length} 季，${matched} 季符合条件` : '本轮没有符合条件的候选，可以换个范围或放宽条件')
  } else if (mode === 'compare') parts.push('按本地证据对比，也可以都不选')
  else {
    if (result.ref.from === scopeName) parts.push(`番库共 ${workCount} 部作品（含无季度作品）`)
    parts.push(`检查 ${checked} 季，命中 ${matched} 季（${stats.works} 部作品）`)
    if (matched > ids.length) parts.push(`展示前 ${ids.length} 季`)
  }
  if (unknown) parts.push(`另有 ${unknown} 季条件未知`)
  if (mode === 'list' && matched) {
    if (query.period && !query.period.negative) parts.push(stats.netUnknown === matched ? '净推进集数未知' :
      `净推进 ${stats.net} 集${stats.netUnknown ? `，${stats.netUnknown} 季缺少日志` : ''}`)
    else if (/已看|看过|看了|看完|进度|汇总|统计|概况|总共/.test(q)) parts.push(`已看进度合计 ${stats.watched} 集，标记看完 ${stats.done} 季`)
    if (/总集数|一共多少集|共几集|合计多少集/.test(q)) parts.push(stats.totalUnknown === matched ? '总集数未知' :
      `合计 ${stats.total} 集${stats.totalUnknown ? `，${stats.totalUnknown} 季总集数未知` : ''}`)
    if (query.pending) parts.push(stats.pendingUnknown === matched ? '已播未看集数未知' :
      `已播未看合计 ${stats.pending} 集${stats.pendingUnknown ? `，${stats.pendingUnknown} 季已播未知` : ''}`)
  }
  if (!checked) parts.push('当前范围为空，没有改用其他范围')
  return parts.join('；') + '。'
}

export function insightConditions(query: InsightQuery) {
  const labels = query.rules.map(describeRule)
  if (query.period) labels.push(`${query.period.label}${query.period.negative ? '无净推进' : '有观看记录'} · 本地日期`)
  if (query.month) labels.push(`${query.month} 月计划 · 北京时间`)
  if (query.distinct) labels.push('每部作品仅留排序第一季')
  if (query.limit != null) labels.push(`前 ${query.limit} 项`)
  return labels
}

// 月计划、日志、标签不是 SeasonRow 字段，历史卡与文字追问必须使用同一套校验。
export function needsInsightEvidence(result: InsightResult) {
  const { query, mode } = result
  return !!(query.period || query.month || query.group === 'tags' || query.sort?.by === 'tags' ||
    query.rules.some(r => r.by === 'pool' || r.by === 'tags') || mode === 'compare' || mode === 'recommend' || mode === 'draw')
}

export async function currentInsightEvidence(result: InsightResult, index: Map<string, SeasonRow>) {
  if (!needsInsightEvidence(result)) return true
  const current = await collectFacts(index, result.query, result.mode !== 'list')
  return current.evidence === result.ref.evidence
}

/** 调用方传入完整的当前只读范围。这里只返回移交意图，绝不写入或自行提交。 */
export async function queryInsights(input: string, rows: SeasonRow[], previous: InsightResult | undefined,
  preferences: string[], workCount: number, scopeLabel = scopeName): Promise<InsightResult | null> {
  const q = normalized(input).replace(/[。!？?]+$/, '')
  const localSearch = /(?:全库|本地|番库|库里|库中)(?:里|中)?(?:搜(?:索|一下)?|找(?:出|一下)?|查(?:找|询)?)/.test(q)
  if (!q || /搜索|搜一下/.test(q) && !localSearch || writeOrOther.test(q.replace(/看了(?:多少|几)集/g, ''))) return null
  const action = requestedAction(q)
  const explicit = /全库|整个番库|全部番库|重新查|重新筛/.test(q)
  const referenceText = q.replace(/《[^》]+》|「[^」]+」|“[^”]+”/g, '')
  const reference = hasReference(referenceText)
  const exportList = /导出/.test(q) && !/备份|日志|历史|报告|数据库|文件夹/.test(q)
  const page = pageFor(referenceText, previous?.page ?? 0, previous?.ids?.length ?? 0)
  const rejectCurrent = referenceText.includes('不要这部')
  const again = rejectCurrent || /再抽|再来一[个部张组批]|换[一个]?[个部组批张]|别重复|重新推荐/.test(q)
  const neighbor = /上一季|下一季|续作/.test(q)
  const oldAdvice = previous?.mode === 'draw' || previous?.mode === 'recommend'
  let advice = adviceMode(q)
  if (oldAdvice && !explicit && (again || /只从.+挑/.test(q)) && previous) advice = previous.mode === 'draw' ? 'draw' : 'recommend'
  if (action && /先别|不(?:用|要|想)?(?:加|放|打开)|别(?:加|放|打开)|取消|不要|能否|能不能|是否|可以.*吗|说[过的]?[:“]|如果|假如|朋友|他说|她说/.test(q)) return null
  if (action && !reference && !neighbor && !(previous && /^(?:加|放|打开|把已选)/.test(q))) return null
  const fresh = parseInsightQuery(q)
  const hasFilters = !!(fresh.rules.length || fresh.group || fresh.period || fresh.sort || fresh.pending || fresh.limit != null)
  const namedQuery = /《|「|“|标题包含|名字包含|名叫/.test(q)
  const queryWords = localSearch || listing.test(q) || /(?:按|筛|进度|总集数|未看|已播|看了多少|看了几集|有几部|有几季|几集没看|完结的|在追的|想看的|没看过|本月计划$)/.test(q)
  const shortFollow = /^(?:还有呢|更多|为什么|换一批|换一组|再来一个|上一个|下一个|全选|取消全选|清空选择|剩下的?|其余的?)$/.test(q)
  const relative = !explicit && (reference || page != null || shortFollow || action || neighbor && !/《/.test(q) || previous &&
    (continuation.test(q) || again || exportList || advice === 'recap' && !/《/.test(q)))
  if (!advice && !action && !queryWords && !exportList && !relative && !(/^(?:国漫|国产|日漫|日本|在追|已完结|看完|想看|弃番|电影|番外|未看完|连载中)$/.test(q))) return null
  if (!relative && !advice && !action && !exportList && !hasFilters && !namedQuery && !localSearch && !/全库|番库|库里|库中|已收录|统计|汇总|有多少部|多少季|多少集|多少作品/.test(q)) return null
  if (!previous && !explicit && (page != null || shortFollow || action || hasResultPosition(referenceText) ||
    reference && !queryWords && !advice || /已选|剩下|其余|^(?:第|前.+[个部项]|这些|它|这部)/.test(referenceText))) return clarify(missing)
  const index = activeRows(rows)
  const all = [...index.values()]
  const prior = relative ? previous : undefined
  if (prior) {
    if (prior.mode === 'clarify' || !validList(prior, index)) return clarify(expiredInsight)
    if (!await currentInsightEvidence(prior, index)) return clarify(expiredInsight)
    if (page != null) return changeInsightPage(prior, page)
    if (q === '为什么') return { ...prior, intent: undefined, message: prior.explanations?.map(e => `${e.reason}${e.limit}。`).join(' ') || prior.sortReason }
  }
  // 排名时“前 N”是排序后的截取数量，仍需先解析“已选”等范围。
  const ranking = fresh.limit != null && !!fresh.sort && !action
  const selection = prior ? referenceSelection(referenceText, prior, ranking) : undefined
  if (selection?.error) return clarify(selection.error, prior)
  if (prior && !ranking && !advice && !neighbor && !exportList && (selection || action) &&
    (action || !/筛|排序|只保留|再按|分组|统计|汇总|按.+排|以内|以下|以上|其中|只看/.test(q))) {
    const targets = selection?.ids ?? (prior.selectedIds.length ? prior.selectedIds : prior.ids.length === 1 ? prior.ids : [])
    const intent = action ?? (/换成|换为|换第|改成第/.test(q) && prior.intent !== 'open' ? prior.intent : undefined)
    return chooseInsights(prior, targets, index, intent)
  }
  if (prior && exportList && !hasFilters) {
    if (selection?.ids && !selection.ids.length) return clarify('当前选择为空，未生成导出预览。', prior)
    if (prior.mode === 'recap') return clarify('回顾不导出分集内容，请先选择普通季度列表。', prior)
    const next = selection?.ids ? chooseInsights(prior, selection.ids, index) : prior
    return { ...next, intent: undefined, exportPreview: true, message: '请核对导出范围与字段，确认后才会下载。' }
  }
  if (prior && !advice && !neighbor && !hasFilters && /按(?:上次|刚才)条件/.test(q)) return { ...prior, intent: undefined, selectedIds: [], page: 0, message: `沿用刚才的条件，共 ${prior.ids.length} 季。` }
  if (prior && !advice && !neighbor && !selection && !hasFilters && !queryWords) return null
  if (fresh.unavailable) return clarify(fresh.unavailable)
  if (fresh.limit != null && fresh.limit < 1) return clarify('请指定大于零的数量。', prior)
  const mode = advice ?? 'list'
  const choosing = mode === 'recommend' || mode === 'draw'
  const retry = choosing && oldAdvice && prior && (again || /只从.+挑/.test(q))
  const query: InsightQuery = retry ? { ...prior.query, ...fresh,
    rules: [...prior.query.rules.filter(r => !fresh.rules.some(next => r.by === next.by)), ...fresh.rules],
    period: fresh.period ?? prior.query.period } : fresh
  const notes: string[] = []
  let base = prior ? selection?.ids ?? prior.ids : [...index.keys()]
  let from = prior ? (selection ? '上次选择' : '上次结果') : scopeLabel
  const needNames = namedQuery || localSearch || mode === 'recap' || mode === 'compare' || neighbor || /类似|相似|系列/.test(q)
  const named = needNames ? namedRows(q, all) : []
  // 明确选区（包括空集）优先；“不要这部”指的是要排除的对象，不是新候选池。
  if (retry && (!selection || rejectCurrent && !referenceText.includes('只从'))) {
    base = prior.poolIds ?? [...index.keys()]
    from = prior.ref.from
  }
  if (mode === 'recap' || mode === 'compare' || neighbor) {
    const candidates = selection?.ids ?? (named.length ? named.map(r => r.season.id) : prior ?
      prior.selectedIds.length ? prior.selectedIds : prior.ids : /《/.test(q) ? [] : [...index.keys()])
    const required = mode === 'compare' ? 2 : 1
    if (candidates.length !== required || !prior && !named.length && (mode === 'compare' || all.length !== 1)) {
      return clarify(mode === 'compare' ? '请指定两个不同的季度或两个结果编号；同名多季需要明确季别。' : '请明确作品和季度或指定一个编号，不能用其他季的进度代替。', prior)
    }
    base = candidates
    from = '指定季度'
    if (neighbor) {
      const target = nextSeason(index.get(base[0])!, all, q.includes('上一季') ? -1 : 1)
      if (target.length !== 1) return clarify('本地没有唯一可核对的相邻正传季，续作暂未确认。番外和相似片名不作替代。')
      base = [target[0].season.id]
      notes.push('只按同一作品的正传季号核对，未查询外部公告。')
    }
    query.rules = []
    query.period = undefined
    query.finish = false
    query.limit = undefined
  } else if (/类似|相似/.test(q)) {
    const seed = named.length ? named.map(r => r.season.id) : selection?.ids ?? prior?.selectedIds
    if (seed?.length !== 1) return clarify('请指定一季作为相似作品的比较依据。', prior)
    const { facts } = await collectFacts(index, query, true)
    const tags = facts.get(seed[0])?.tags
    if (!tags?.length) return clarify('缺少可核实的题材标签，不能仅凭片名判断相似度。', prior)
    query.rules.push({ by: 'tags', values: tags })
    base = [...index.keys()].filter(id => id !== seed[0])
    from = '本地同题材'
  } else if (!retry && (namedQuery || /系列/.test(q) && !query.distinct && query.group !== 'series' ||
    localSearch && (named.length || !hasFilters && !/全部|所有|已收录|番库|统计|概况/.test(q.replace(/^番库/, ''))))) {
    const keyword = q.match(/(?:包含|名叫|标题为|名字是)《?([^》,]+)》?/)?.[1]
    const works = new Set(named.map(r => r.work.id))
    const specific = new Set(named.map(r => r.season.id))
    base = base.filter(id => keyword ? normalized(index.get(id)!.work.title).includes(keyword) : q.includes('系列') ? works.has(index.get(id)!.work.id) : specific.has(id))
    from = '指定作品'
  }
  const prefs = /不用偏好|别用偏好|不参考偏好|不按偏好|忽略偏好/.test(q) ? [] : preferences
  const served = new Set(retry && again ? prior.served ?? prior.ids : [])
  if (retry && /换个类型/.test(q)) {
    const types = new Set(prior.ids.map(id => index.get(id)!.season.mediaType ?? index.get(id)!.work.type))
    query.rules = query.rules.filter(rule => rule.by !== 'type')
    query.rules.push({ by: 'type', values: [...types], not: true })
  }
  if (choosing) {
    query.limit = requestedCount(q, mode, query.limit)
    if (!query.limit) return clarify('请选择至少一季。', prior)
    if (mode === 'draw' && !query.rules.some(rule => rule.by === 'pool') && /抽卡池|从池/.test(q)) query.rules.push({ by: 'pool', values: ['yes'] })
  }
  const { facts, evidence, missingLogs, missingPlan } = await collectFacts(index, query, mode !== 'list')
  if (missingPlan) notes.push('未能读取月计划；没有把读取失败当作空计划。')
  if (missingLogs) notes.push('观看日志不可用，只有可核实的最近观看时间，不推算净推进。')
  if (query.period) notes.push('仅统计当前范围内的有效季度。按观看日期计算净推进，旧日志回退操作时间；精度不足单列未知。')
  if (query.rules.some(rule => rule.by === 'tags')) notes.push('标签只取已核对整季的本地 Bangumi 缓存，不从片名推断。')
  if (query.rules.some(rule => rule.by === 'pool')) notes.push('只读取卡池中可核对的本地季度，排除本轮已抽；未改动原生卡池。')
  if (query.finish && !query.rules.some(rule => rule.by === 'minutes')) notes.push('请先说明可用分钟数，不能从“今晚”推断预算。')
  if (query.rules.some(rule => rule.by === 'minutes')) notes.push(query.estimate ? `按本轮提供的每集 ${query.estimate} 分钟估算，非实际片长。` : '本地没有已核实的片长，时长未知不计入符合预算的候选。')
  if (mode === 'compare') notes.push('只比较有依据的属性，不根据片名猜情绪或承诺看完时间。')
  let unknown = 0, hits: Facts[] = []
  for (const id of base) {
    const fact = facts.get(id)
    if (!fact) return clarify(expiredInsight)
    if (choosing && (fact.status === 'done' || fact.status === 'dropped' || fact.drawn || served.has(id) ||
      excludedByFeedback(fact, preferences) || fact.total != null && fact.watched >= fact.total || fact.run === 'upcoming')) continue
    const matches = matchesFacts(fact, query)
    if (matches === null) unknown++
    else if (matches) hits.push(fact)
  }
  let sortReason = '沿用范围内原顺序，同值保留原编号顺序'
  if (mode === 'draw') {
    for (let i = hits.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[hits[i], hits[j]] = [hits[j], hits[i]]
    }
    sortReason = '符合条件的候选等概率随机抽取，本轮不重复'
  } else if (query.sort && query.sort.by !== 'order') {
    const { by, desc } = query.sort
    hits.sort((a, b) => compareFacts(a, b, by, desc))
    sortReason = `按${dimensions[by]}${desc ? '降序' : '升序'}，未知置后，同值保留原顺序`
  } else if (mode === 'recommend') {
    hits = rankSuggestions(hits, prefs, query)
    sortReason = `${prefs.length ? '参考当前有效偏好、' : '按'}前置季度和播出状态排序，同一作品优先展示一季`
  }
  if (query.distinct) {
    const distinct = new Set<string>()
    hits = hits.filter(f => !distinct.has(f.series) && distinct.add(f.series))
  }
  const stats = aggregate(hits, query.group)
  const shown = hits.slice(0, query.limit)
  const ids = shown.map(f => f.id)
  const result: InsightResult = { message: '', ids, selectedIds: [], page: 0, mode, checked: base.length, matched: hits.length,
    unknown, stats, query, workCount, notes, sortReason, exportPreview: exportList,
    ref: { version: 1, at: Date.now(), scope: scopeStamp(index), order: fingerprint(ids), evidence, from } }
  if (choosing) {
    if (base.length !== index.size || from !== scopeName) result.poolIds = base
    result.served = [...served, ...ids]
  }
  if (choosing || mode === 'compare') result.explanations = shown.map(f => explain(f, prefs, query, mode))
  result.message = mode === 'recap' ? recapText(shown[0].row) : summary(result, q)
  if (neighbor && action && ids.length === 1) return chooseInsights(result, ids, index, action)
  return result
}
