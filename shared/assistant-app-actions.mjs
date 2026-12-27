import { actionDefinition, parseActionArgs } from './assistant-catalog.mjs'
import { addMonthPlan, progress, search, setSchedule, watchArrangement } from './assistant-contracts.mjs'

const title = { type: 'string', maxLength: 105, description: '保留用户给出的片名、年份、季度和版本，不补写猜测的季度' }
const works = (properties, description) => ({
  type: 'array', minItems: 1, maxItems: 12, description,
  items: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
})

export const findWorks = actionDefinition({ id: 'find_works', effect: 'read', examples: [],
  description: '用番账原有的多来源检索按已知片名找一部或多部作品。可显示已在库条目和可选版本',
  fields: { works: works({ title }, '1–12 部作品') },
})

export const collectWorks = actionDefinition({ id: 'collect_works', effect: 'write', examples: [],
  description: '准备批量收录用户确实想加入番库的作品。番账负责检索、匹配、去重和显示待确认版本',
  fields: { works: works({ title,
    status: { enum: ['wish', 'watching', 'done', 'dropped', null], description: '想看、在追、已看完、弃番；未说明填 null' },
    watched: { type: ['integer', 'null'], minimum: 0, maximum: 9999, description: '明确已看几集；未说明填 null。写着正在看第几集也不猜已看集数' },
  }, '1–12 部作品。只列入用户选中的作品，保留原有季度、版本和中文或外文片名') },
})

// These actions yield a local UI result. Write actions must produce a user-confirmable result.
const choice = (values, description) => ({ enum: values, description })
const nullableText = (maxLength, description) => ({ type: ['string', 'null'], maxLength, description })
const number = (maximum, description) => ({ type: ['integer', 'null'], minimum: 0, maximum, description })
const target = { title, season: { type: ['integer', 'null'], minimum: 1, maximum: 99, description: '仅在用户指定第几季时填写' } }
const action = (id, effect, description, fields, validate) => actionDefinition({ id, effect, description, fields, validate, examples: [] })
// 客户端和服务端在请求/响应外层交换 watchDateContract；不把能力交给模型填写。
export const WATCH_DATE_CONTRACT = 'local-watch-v1'
const watchDateText = '观看记录 · 设备本地日期，YYYY-MM-DD、YYYY-MM 或 YYYY，保留精度；今天/昨天/前天/本月/上月/今年/去年照抄，禁止按周历或服务器日期推算'
const watchDateToken = value => /^(?:今天|昨天|前天|本月|上月|今年|去年|(?:19\d{2}|20\d{2}|21\d{2}|2200)(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?)$/.test(value) &&
  (value.length !== 10 || new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value)

/** 在动作目录校验后、执行前调用。旧端即使理解动作名也不能假定理解日历。 */
export function negotiateWatchDateAction(call, peerContract) {
  if (peerContract === WATCH_DATE_CONTRACT) return call
  const { kind, args } = call
  if (kind === 'app_sequence') return { kind, args: { steps: args.steps.map(step => negotiateWatchDateAction(step, peerContract)) } }
  if (kind === 'edit_watch_date' || (kind === 'edit_work' && args.date != null)) {
    return { kind: 'open_work_editor', args: { title: args.title, season: args.season, editor: 'history_date' } }
  }
  return call
}

const workReadOps = ['detail', 'history', 'related']
const writeOps = ['absolute_progress', 'status', 'resume', 'total', 'pin', 'rename_season', 'season_position', 'remove_month_plan']
export const inspectWork = action('inspect_work', 'read', '查看单个季度和作品的详情、观看记录或已入库的同作品关联季度和来源', { ...target, operation: choice(workReadOps) })
export const editWork = action('edit_work', 'write', '明确要求才预览：设置绝对进度/按日期补记、状态、续看位置、总集数、置顶、季度名、季度排序或移出本月计划。未提供及不适用的参数填 null。更正已有记录用 edit_watch_date；时区有歧义走原生观看记录入口', {
  ...target, operation: choice(writeOps), value: number(9999, '绝对已看集数、总集数、季度排序目标位次（从 1 起）或续看集数。清除续看/总集数用 null'),
  status: choice(['watching', 'wish', 'done', 'dropped', null]), text: nullableText(80, '季度新名称'),
  date: nullableText(10, '补记：' + watchDateText), seconds: number(86400, '续看已播放到第几秒'),
  pin: choice(['on', 'off', null]),
}, a => {
  const fields = { absolute_progress: ['value', 'date'], status: ['status'], resume: ['value', 'seconds'], total: ['value'], pin: ['pin'], rename_season: ['text'], season_position: ['value'], remove_month_plan: [] }[a.operation]
  return ['value', 'status', 'text', 'date', 'seconds', 'pin'].every(key => fields.includes(key) || a[key] === null) &&
    (a.date === null || watchDateToken(a.date)) && (a.operation !== 'absolute_progress' || a.value !== null) && (a.operation !== 'status' || a.status !== null) &&
    (a.operation !== 'pin' || a.pin !== null) && (a.operation !== 'rename_season' || a.text !== null) &&
    (a.operation !== 'season_position' || a.value > 0) && (a.operation !== 'total' || a.value !== 0) && (a.operation !== 'resume' || (a.value === null ? a.seconds === null : a.value > 0 && a.seconds !== null))
})
export const openFeature = action('open_feature', 'read', '进入番账正式界面完成操作，尤其是涉及文件、凭证、精确季度/来源选择及不可逆操作时。绝不索取口令或文件正文', {
  feature: choice(['import', 'manual_create', 'library', 'history', 'stats', 'doctor', 'trash', 'move_send', 'move_receive',
    'backup', 'export', 'pair', 'sync', 'refresh', 'settings', 'shortcuts', 'theme', 'import_settings', 'assistant_settings',
    'calendar', 'month_plan', 'draw', 'draw_one', 'popular', 'discovery'], '导入/草稿、手动建档、番库、观看历史、统计、体检、回收站、迁出、迁入、备份预检、导出、配对、同步、刷新、设置、快捷键、主题、导入优先级、模型、周历、补番、管理抽卡池、实际抽一张、热门和发现'),
  date: nullableText(10, '周历指定日期 YYYY-MM-DD（北京时间），其他入口填 null'),
}, a => a.date === null || a.feature === 'calendar')
export const openWorkEditor = action('open_work_editor', 'read', '定位指定作品/季度，继续编辑资料、更改历史日期、调整季度顺序、拆分、比较/切换/关联/解除来源、刷新、移除或查看关联作品及追更', {
  ...target, editor: choice(['metadata', 'history_date', 'season_order', 'split', 'source', 'refresh', 'delete', 'related', 'calendar_follow']),
})
export const selectLibraryBatch = action('select_library_batch', 'read', '按明确条件预选番库中的季度，打开正式批量操作：修改状态、进度、总集数、类型、产地、合并作品或移除。不是立即写入。合并必须指定至少两个作品', {
  operation: choice(['status', 'progress', 'total', 'type', 'region', 'merge', 'delete']),
  works: { ...works(target, '明确指定的作品/季度。只给筛选条件时填空数组'), minItems: 0 },
  status: choice(['wish', 'watching', 'dropped', 'done', null], '筛选已有状态'),
  type: choice(['tv', 'movie', 'ova', 'short', 'comic', 'other', null], '筛选已有类型'), region: choice(['cn', 'jp', 'other', null], '已有产地：中国、日本或其他'),
}, a => a.operation === 'merge' ? a.works.length >= 2 && !a.status && !a.type && !a.region : !!(a.works.length || a.status || a.type || a.region))
export const appSummary = action('app_summary', 'read', '在本机查看指定月份的观看统计、当前番库的数据量或本地同步状态。不读取同步口令', {
  section: choice(['viewing', 'library', 'sync']), month: nullableText(7, '个人观看统计的本地月份 YYYY-MM；本月或其他版块用 null，不按放送日历推算'),
}, a => a.section === 'viewing' || a.month === null)
export const manualEntry = action('manual_entry', 'read', '用户要求手动新建作品时，带番名打开番账的检索与手动添加流程，保护现有的同名核对', { title })
const sources = ['bili', 'bgm', 'iqiyi', 'tencent', 'youku']
const dataFlows = ['export_json', 'export_csv', 'sync_now', 'sync_setup', 'pair_create', 'pair_join', 'bili_login', 'refresh_all', 'region_fill', 'region_review']
const doctorFlows = ['fix_all', 'merge', 'dupSeason', 'twins', 'dupes', 'extras', 'cross', 'relink', 'over', 'doneShort', 'seasonOrder', 'badEpNo', 'rescue']
export const dataWorkflow = action('data_workflow', 'read', '定位准确的原生控制：分别导出 JSON/CSV、打开口令快照配置或手动同步按钮、发起/加入配对、B站扫码登录、刷新全库或补全/复核产地。文件、下载、登录和网络写入由用户在原页面发起', {
  operation: choice(dataFlows),
})
export const auditWorkflow = action('audit_workflow', 'read', '打开指定体检问题的逐条修复预览，不自动改动。普通体检或只看风险用 open_feature doctor', { issue: choice(doctorFlows) })
export const trashWorkflow = action('trash_workflow', 'read', '已经删除的作品或季度按名称定位到回收站原来的恢复按钮或彻底删除确认；彻底删除要求用户在回收站确认', {
  ...target, operation: choice(['restore', 'purge']), scope: choice(['work', 'season', null], '整部作品或单季；可以未知'),
}, a => a.scope !== 'work' || a.season === null)
export const sourceWorkflow = action('source_workflow', 'read', '针对番库选定季度比较公开来源、关联其他来源或切换主来源。应用展示真实候选并要求确认，不能把分篇直接换成整季。解除关联改用 unlink_source，刷新原来源用 open_work_editor refresh', {
  ...target, operation: choice(['compare', 'link', 'switch']), source: choice([...sources, null], '用户明确指定的平台；未指定用 null'), keyword: nullableText(105, '仅用户明确提供的公开候选名称或别名，未提供用 null，不编造'),
})
export const unlinkSource = action('unlink_source', 'write', '解除番库某个季度已确认的备用来源或分篇关联，不改变主来源和观看记录。找不到准确关联时列出可选项', {
  ...target, source: choice([...sources, null]), linkTitle: nullableText(105, '已关联条目的明确标题，未指定填 null'),
})
export const editWatchDate = action('edit_watch_date', 'write', '改已经存在的一条观看记录的日期，而不是补记新进度。用日期和已看集数定位，程序对多个候选会要求用户选择', {
  ...target, previous: nullableText(10, '原记录或 null：' + watchDateText), episode: number(9999, '该记录记到第几集，未指定填 null'), next: { type: 'string', maxLength: 10, description: '更正后：' + watchDateText },
}, a => (a.previous === null || watchDateToken(a.previous)) && watchDateToken(a.next))
export const setPreference = action('set_preference', 'write', '明确请求才设置指定主题，或把指定导入数据源调到首位/指定位置、恢复默认来源顺序。只改变当前浏览器偏好', {
  operation: choice(['theme', 'source_order', 'reset_source_order']), mode: choice(['light', 'dark', 'auto', null]), source: choice([...sources, null]), rank: { type: ['integer', 'null'], minimum: 1, maximum: 5, description: '来源新位次，从 1 起；只说优先时用 1。其他动作填 null' },
}, a => a.operation === 'theme' ? !!a.mode && a.source === null && a.rank === null : a.mode === null && (a.operation === 'source_order' ? !!a.source && a.rank !== null : a.source === null && a.rank === null))
export const manageQueue = action('manage_queue', 'write', '为指定季度增减周历的手动追更或抽卡池；实际抽卡、重洗则不填季度。打开对应流程核对，不改番库进度', {
  operation: choice(['calendar_add', 'calendar_remove', 'draw_add', 'draw_remove', 'draw_one', 'draw_reset']),
  title: nullableText(105, title.description), season: target.season,
}, a => ['draw_one', 'draw_reset'].includes(a.operation) ? a.title === null && a.season === null : a.title !== null)
export const shortcutWorkflow = action('shortcut_workflow', 'read', '定位一个现有快捷键的录键框，或定位恢复快捷键默认值的按钮。让用户自己按键；现有冲突检查仍然生效', {
  control: choice(['watching', 'wish', 'library', 'done', 'dropped', 'help', 'search', 'previous', 'next', 'open', 'increment', 'decrement', 'pick', 'selectAll', 'reset']),
})
export const editMetadata = action('edit_metadata', 'write', '修改整部作品的名称、原名、别名、类型或产地。仅给用户明确要求的一个值。清空原名/别名/产地用 null；多个别名用逗号分隔；类型或产地使用对应枚举', {
  ...target, field: choice(['title', 'original', 'aliases', 'type', 'origin']), value: nullableText(200, '名称/别名文本，媒体类型 tv/movie/ova/short/comic/other，产地 cn/jp/other'),
}, a => a.field === 'title' ? !!a.value : a.field === 'type' ? ['tv', 'movie', 'ova', 'short', 'comic', 'other'].includes(a.value) : a.field !== 'origin' || [null, 'cn', 'jp', 'other'].includes(a.value))
export const applyLibraryBatch = action('apply_library_batch', 'write', '已给出批量修改值时使用。沿用 select_library_batch 的筛选，按季修改状态/集数，按作品修改类型/产地。应用带着名单和修改值让用户确认。', {
  ...selectLibraryBatch.fields,
  operation: choice(['status', 'progress', 'total', 'type', 'region']),
  change: choice(['wish', 'watching', 'done', 'dropped', 'tv', 'movie', 'ova', 'short', 'comic', 'other', 'cn', 'jp', 'none', null], '明确指定的目标状态、类型或产地；未标注用 none。修改数字时用 null'),
  count: number(9999, '修改后的已看集数或总集数'),
}, a => !!(a.works.length || a.status || a.type || a.region) && (a.operation === 'progress' || a.operation === 'total' ? a.change === null && a.count > 0 :
  a.count === null && ({ status: ['wish', 'watching', 'done', 'dropped'], type: ['tv', 'movie', 'ova', 'short', 'comic', 'other'], region: ['cn', 'jp', 'other', 'none'] }[a.operation]).includes(a.change)))
export const filterLibrary = action('filter_library', 'read', '按片名或别名、作品季度、首播年份、主来源或已核实关联来源、状态筛选本机番库。未指定的条件填 null。条件同时生效，不用公开网络。', {
  title: nullableText(105, title.description), season: target.season, year: { type: ['integer', 'null'], minimum: 1900, maximum: 2200 },
  source: choice([...sources, null]), status: choice(['wish', 'watching', 'done', 'dropped', null]),
}, a => !!(a.title || a.season || a.year || a.source || a.status))
const singleActions = [filterLibrary, applyLibraryBatch, editMetadata, shortcutWorkflow, dataWorkflow, auditWorkflow, trashWorkflow, sourceWorkflow, unlinkSource, editWatchDate, setPreference, manageQueue, appSummary, manualEntry, findWorks, collectWorks, search, progress, setSchedule, addMonthPlan, watchArrangement, inspectWork, editWork, openFeature, openWorkEditor, selectLibraryBatch]
export const appSequence = action('app_sequence', 'write', '同一请求要求 2–4 个应用动作时，按执行顺序列全；依赖前一步写入的动作放在后面。每步由用户确认后逐个运行。只有一个动作时直接调用该动作', {
  steps: { type: 'array', minItems: 2, maxItems: 4, items: { anyOf: singleActions.map(def => ({ type: 'object', additionalProperties: false,
    required: ['kind', 'args'], properties: { kind: { const: def.id }, args: { type: 'object', properties: def.fields, required: Object.keys(def.fields), additionalProperties: false } } })) } },
}, args => args.steps.every(step => parseActionArgs(singleActions.find(def => def.id === step.kind), step.args)))
export const appActions = [...singleActions, appSequence]
export const externalAppActions = new Set([findWorks.id, collectWorks.id, sourceWorkflow.id])
export const localAppSequence = { ...appSequence, fields: { steps: { ...appSequence.fields.steps, items: {
  anyOf: appSequence.fields.steps.items.anyOf.filter(branch => !externalAppActions.has(branch.properties.kind.const)),
} } } }
export function isExternalAppCall(call) {
  return externalAppActions.has(call.kind) || call.kind === appSequence.id && Array.isArray(call.args.steps) &&
    call.args.steps.some(step => externalAppActions.has(step?.kind))
}
