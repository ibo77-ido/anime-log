import { validDate } from './assistantBriefingEvents'
import { mediaLabels } from './mediaShelf'
import { edgeLabel, findPaths } from './network'
import { beijingDate, shiftDate, weekdayOf } from './updateCalendar'
import type { AssistantFacts, RecordFact } from './recordAssistant'
import type { Edge, NodeKey } from './r7'

export interface RecordAnswer {
  summary: string
  items: RecordFact[]
  lines?: string[]
  planDay?: string
}
const decline = (summary: string): RecordAnswer => ({ summary, items: [] })
const norm = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

function relations({ network }: AssistantFacts, items: RecordFact[]): RecordAnswer {
  const names = new Map<NodeKey, string>(network.nodes.map(n => [n.id, n.title]))
  const keys = new Set<NodeKey>(items.map(item => item.key))
  const explain = (edge: Edge) => `《${names.get(edge.from)}》 ${edge.kind === 'personal' ? '↔' : '→'} ${edgeLabel(edge.kind)} · 《${names.get(edge.to)}》`
  const lines = items.length === 2
    ? findPaths(network, items[0].key, items[1].key).map(path => path.map(explain).join('；'))
    : network.edges.filter(e => keys.has(e.from) || keys.has(e.to)).map(explain)
  if (!lines.length) return decline('已选范围内暂无本人确认的关系路径。不能据此断定无关。')
  return { summary: '依据：已选版本之间的个人关联。箭头保留原方向，共用原作不等于互相改编。', lines, items: [] }
}

const dateCue = /周[一二三四五六日天末]|[上下本](?:周|星期)|星期|昨天|昨晚|今晚|明晚|\d+[年月日号天/-]/
function readDay(text: string, today: string) {
  const matches = text.match(/今天|今日|明天|明日|后天|\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?|[本下]?(?:周|星期)[一二三四五六日天]/g) ?? []
  if (!matches.length) return dateCue.test(text) ? null : ''
  if (matches.length !== 1 || dateCue.test(text.replace(matches[0], '')) || /上(?:周|星期)/.test(text)) return null
  const word = matches[0]
  if (/^[今明后]/.test(word)) return shiftDate(today, '今明后'.indexOf(word[0]))
  if (/周|星期/.test(word)) {
    const delta = ('一二三四五六日'.indexOf(word.at(-1)!.replace('天', '日')) + 1) - weekdayOf(today)
    if (word.startsWith('本') && delta < 0) return null
    return shiftDate(today, delta + (word.startsWith('下') || delta < 0 ? 7 : 0))
  }
  const date = word.match(/\d+/g)!.map(n => n.padStart(2, '0')).join('-')
  return validDate(date) ? date : null
}

// 问句只生成可核对的回答或日期建议；这里没有写入、远端模型或动态执行入口。
export function answerRecords(facts: AssistantFacts, question: string, today = beijingDate(Date.now())): RecordAnswer {
  if (!facts.items.length) return decline('当前选择为空，未扩大查询范围。')
  const text = norm(question)
  if (!text) return { summary: '当前版本 · 位置、意愿与计划分开记录', items: facts.items }
  const quoted = [...text.matchAll(/《([^《》]+)》/g)].map(m => m[1])
  if (quoted.some(name => !facts.items.some(r => norm(r.title) === name)) || /[《》]/.test(text.replace(/《[^《》]+》/g, ''))) {
    return decline('未找到指定的已选版本。请核对书名号中的标题和勾选范围。')
  }
  const mentioned = facts.items.filter(r => quoted.length ? quoted.includes(norm(r.title)) : norm(r.title).length > 1 && text.includes(norm(r.title)))
  const query = mentioned.reduce((rest, r) => rest.replace(norm(r.title), ''), text.replace(/《[^《》]+》/g, ''))
  let items = mentioned.length ? mentioned : facts.items
  if (/联网|上网|搜索|私链|网址|链接|上传|整库|全库|推荐新|剧透|剧情|删除|取消|撤销|改成|标记|修改|不要|别给|不加入|不加计划/.test(query)) {
    return decline('我只解释当前勾选的本机记录。不会联网、调取私链或按指令更改记录。')
  }
  if (/换算|对应.*[集话章页]|从哪一?[话章页]/.test(query)) return decline('没有经过核对的章集映射，不能跨版本推算位置。')
  if (/关系|关联|改编|原著|原作|番外|续作|前作|前传|重制|总集|路径/.test(query)) return relations(facts, items)
  const kinds = Object.entries(mediaLabels).filter(([, name]) => query.includes(name)).map(([kind]) => kind)
  if (kinds.length) items = items.filter(r => kinds.includes(r.kind))
  else if (/影视/.test(query)) items = items.filter(r => !r.reading)
  else if (/接着读|继续读|先读|读到哪/.test(query)) items = items.filter(r => r.reading)
  if (!items.length) return decline('勾选范围内没有符合这一媒介的版本。')
  const intent = /搁置|暂停/.test(query) ? 'hold' : /放弃|弃了/.test(query) ? 'drop' : /进行中|在看|在读/.test(query) ? 'doing'
    : /想看|想读/.test(query) ? 'wish' : /未分类/.test(query) ? 'none' : undefined
  if (intent) {
    items = items.filter(r => r.intent === intent)
    if (intent === 'wish' && !/想看.*想读|想读.*想看/.test(query)) items = items.filter(r => r.reading === query.includes('想读'))
  }
  if (/计划|日程|安排|哪天|加入|添加|排到/.test(query)) {
    const day = readDay(query, today)
    if (day === null) return decline('请指定一天，例如周六、明天或 YYYY-MM-DD（北京时间）。')
    if (/加入|添加|加到|加个|加计划|帮我安排|排到|安排到|安排在|制定|安排(?:今天|明天|后天|[本下]?(?:周|星期)|\d{4})/.test(query)) {
      if (!items.length) return decline('没有符合条件的版本，未生成计划。')
      if (!day) return decline('请在下方选择具体日期，再预览计划。')
      if ((mentioned.length && new Set(items.map(r => r.title)).size < items.length) || (!mentioned.length && items.length > 1 && !/已选|选择|全部|都|这些|所有/.test(query))) {
        return decline('有多个可能的版本，请先勾选明确的目标，或说“把已选加入明天的计划”。')
      }
      return { summary: `建议日期：${day}（北京时间），共 ${items.length} 个版本。尚未写入。`, items, planDay: day }
    }
    items = items.filter(r => day ? r.days.includes(day) : r.days.length > 0)
    return { summary: `${day || '已有计划'} · ${items.length} 个版本。只表示安排，不代表已完成。`, items }
  }
  if (/继续|接着|接下来|接上|最近|上次|先看|先读|推荐/.test(query)) {
    const pending = items.filter(r => r.started && !['hold', 'drop', 'done'].includes(r.intent))
    const recent = pending.filter(r => r.progressAt > 0 && r.progressAt <= Date.now()).sort((a, b) => b.progressAt - a.progressAt)
    if (!pending.length) return decline('没有适合接续的已记位置。已完成、搁置或放弃的版本不自动推荐。')
    return recent.length ? { summary: `按未完成版本的实际进度时间，最近记录于 ${beijingDate(recent[0].progressAt)}。`, items: recent.filter(r => r.progressAt === recent[0].progressAt) }
      : { summary: '存在未完成的位置，但缺少有效记录时间，不能判断先后。', items: pending }
  }
  if (intent) return { summary: `符合意愿的版本有 ${items.length} 个。依据：手动标注，不从进度推断。`, items }
  if (/还没开始|未开始|没看过|没读过/.test(query)) items = items.filter(r => !r.done && !r.started)
  else if (/未完成|没看完|没读完|没完成/.test(query)) items = items.filter(r => !r.done)
  else if (/完成|看完|读完/.test(query)) items = items.filter(r => r.done)
  else if (!/进度|位置|到哪|到第|第几|多少页|多少章|意愿|状态|概览|有哪些|几部|几本|多少个|书架/.test(query)) {
    return decline('我能查已选版本的位置、意愿、计划与个人关系。试试“《书名》读到哪了？”或“明天有什么计划？”')
  }
  return { summary: `本机记录 · ${items.length} 个版本。按原单位展示，不跨版本换算。`, items }
}
