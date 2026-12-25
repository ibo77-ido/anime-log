import { actionDefinition, parseActionArgs } from './assistant-catalog.mjs'
import { schedule } from './assistant-contracts.mjs'

const str = (maxLength, description) => ({ type: 'string', maxLength, description })
const optional = (maxLength, description) => ({ ...str(maxLength, description), type: ['string', 'null'] })
const int = (minimum, maximum, description) => ({ type: 'integer', minimum, maximum, description })
const read = (id, description, fields, validate) => actionDefinition({ id, effect: 'read', description, fields, validate, examples: [] })
// Free-text external searches are excluded once a private library result has entered the model context.
const publicTerms = value => !value || !/https?:\/\/|[@\\\r\n]|[\u0000-\u001f]/i.test(value)
export const catalogTool = read('catalog', '查 Bangumi 作品标题和别名。用实际片名；线索不等于标题，可以把记得的可能片名作为候选去查', {
  keyword: str(85, '作品标题或别名；例如 葬送的芙莉莲'),
}, a => publicTerms(a.keyword))
export const browseTool = read('browse', '按作品标签探索 Bangumi 目录，适合找符合想看气质或题材的作品', {
  tags: str(42, '1–2 个正向标签，用逗号分隔；优先单标签，例如 日常、治愈、喜剧、科幻；不要把不要看的类型作为标签'),
}, a => a.tags.split(/[,，]/).filter(t => t.trim()).length >= 1 && a.tags.split(/[,，]/).length <= 2 && publicTerms(a.tags))
export const episodesTool = read('episodes', '读取已找到的具体 Bangumi 条目的正片分集标题与简介。不同季度分开核对', {
  subject: int(1, 999999999, '本轮目录已返回的 Bangumi 条目 ID'), offset: int(0, 9900, '分页偏移，从 0 开始，每页最多 100 集'),
  clues: optional(120, '逗号分隔的短剧情词，用于本地匹配；可试中文、日文原名或英文'),
}, a => a.offset % 100 === 0)
export const webTool = read('web', '检索公开网页的标题和摘要；适合线索找片或补充资料。不是网页全文，不能替代核对原始分集资料', {
  query: str(130, '仅必要的公开关键词，不带个人信息或番库情况'),
}, a => publicTerms(a.query))

export const libraryTool = read('library', '读取番库内有限的作品候选。不做修改；只有用户问观看进度时才请求 progress 视图', {
  title: optional(105, '用片名过滤；无填 null'), status: { enum: ['wish', 'watching', 'done', 'dropped', null], description: '想看、在追、已看完、弃番；没有筛选填 null' },
  view: { enum: ['titles', 'progress'], description: '普通筛选和推荐用 titles；明确需要当前进度时用 progress' },
})
export const directoryRefs = input => [...new Set(input.split(',').map(ref => ref.trim()))]
export const compareLibraryTool = read('compare_library', '把本轮公开目录中的候选与本机番库指定状态核对。用于按题材从想看或在追中挑作品；只读取这些公开候选的匹配情况，不导出其他番库信息', {
  sources: str(45, '1–8 个本轮 catalog/browse 的来源 ID，用英文逗号分隔，例如 S2,S4'),
  status: { enum: ['wish', 'watching', 'done', 'dropped', null], description: '核对的状态；不限状态填 null' },
}, args => {
  const refs = directoryRefs(args.sources)
  return refs.length <= 8 && refs.every(ref => /^S[1-9]\d{0,2}$/.test(ref))
})
export const monthTool = read('month_plan', '读取本月补番计划的有限候选，不做修改', {})
export const airingTool = read('airing', '仅查询首播/更新日期、星期几、几点播或哪些作品更新；它不能回答剧情发生在哪一集。相对日期按北京时间计算', schedule.fields, schedule.validate)
export const episodeMatchTool = actionDefinition({ id: 'episode_match', effect: 'none', description: '以一条本轮分集剧情记录回答「这段情节在哪集」。不要自己写作品名、季号或集号', examples: [], fields: {
  source: str(5, '分集剧情证据 ID，如 S12。网页摘要、作品目录或没有剧情简介的记录不能用'),
  excerpt: str(150, '从该分集的 plot 字段逐字摘取支持此情节的片段（至少 6 字），不是翻译或转述'),
} })
export const answerTool = actionDefinition({ id: 'answer', effect: 'none', description: '给最终答复、明确的不确定结论，或追问一个关键问题', examples: [], fields: {
  message: str(1600, '简短回答。若引用证据，行文用 [S1] 等标记；仅用可核对证据表达确定的事实，不能声称已写入'),
  sources: optional(140, '用到的本轮证据 ID，英文逗号分隔；无则填 null'),
} })
export const researchTools = [catalogTool, browseTool, episodesTool, webTool]
export const directoryIds = new Set([catalogTool.id, browseTool.id])
export const localTools = [libraryTool, compareLibraryTool, monthTool, airingTool]
export const isPrivateObservation = observation => observation.tool === airingTool.id ? observation.scope !== 'public' : localTools.some(t => t.id === observation.tool)
export const maxDialogueTools = 5

export function parseResearchCall(input, webEnabled) {
  const tool = researchTools.find(tool => tool.id === input?.kind && (tool !== webTool || webEnabled))
  const args = tool && parseActionArgs(tool, input.args)
  return args ? { kind: tool.id, args } : null
}
