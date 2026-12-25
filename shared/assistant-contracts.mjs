import { actionDefinition } from './assistant-catalog.mjs'

const target = {
  title: { type: 'string', maxLength: 120, description: '原文番名，不补全' },
  season: { type: ['integer', 'null'], minimum: 1, maximum: 99, description: '明确说了第几季才填写数字' },
}
const nullable = field => ({ ...field, type: [field.type, 'null'] })
const weekday = { type: 'integer', minimum: 1, maximum: 7, description: '周一为 1，周日为 7' }

export const search = actionDefinition({ id: 'search', effect: 'read', description: '查找作品', fields: target,
  examples: [['帮我看看有没葬送的芙莉莲', { title: '葬送的芙莉莲', season: null }]] })
export const progress = actionDefinition({ id: 'progress', effect: 'write', description: '明确加减观看集数',
  fields: { ...target, delta: { type: 'integer', minimum: -99, maximum: 99, description: '加集填正数，减集填负数' } },
  validate: args => args.delta !== 0,
  examples: [['进击的巨人第二季，记多看了两集', { title: '进击的巨人', season: 2, delta: 2 }]] })
export const schedule = actionDefinition({ id: 'schedule', effect: 'read', description: '查询放送排期',
  fields: { ...target, title: nullable(target.title), weekday: nullable(weekday), when: { enum: ['today', 'tomorrow', 'week', null] },
    scope: { enum: ['mine', 'platform'], description: '个人排期用 mine，明确问平台用 platform' } },
  validate: args => (args.weekday === null || args.when === null) && (args.title !== null || args.season === null),
  examples: [['星期五我追的哪几部番放送', { title: null, season: null, weekday: 5, when: null, scope: 'mine' }],
    ['明天平台排期', { title: null, season: null, weekday: null, when: 'tomorrow', scope: 'platform' }]] })
export const setSchedule = actionDefinition({ id: 'setSchedule', effect: 'write', description: '设置个人每周更新日',
  fields: { ...target, weekday: nullable({ ...weekday, description: '周一为 1，周日为 7，恢复自动用 null' }) },
  examples: [['把间谍过家家的每周更新改成星期二', { title: '间谍过家家', season: null, weekday: 2 }]] })
export const recommend = actionDefinition({ id: 'recommend', effect: 'read', description: '推荐要看的番', fields: {},
  examples: [['今天有点空闲，给个观看建议', {}]] })
export const unknown = actionDefinition({ id: 'unknown', effect: 'none', description: '待澄清或超出已启用的能力', fields: {},
  examples: [['我以前看到魔卡少女樱第八集', {}]] })

export const watchArrangement = actionDefinition({ id: 'watchArrangement', effect: 'read', description: '查询追更并安排某一天看什么；只生成建议',
  fields: { weekday: nullable(weekday), when: { enum: ['today', 'tomorrow', null] },
    minutes: { type: ['integer', 'null'], minimum: 1, maximum: 720, description: '从原文提取明确的时间预算，没说就填 null' },
    priority: { enum: ['monthPlan', 'updates'] } },
  validate: args => args.weekday === null || args.when === null,
  examples: [['周五只有40分钟，看看我追的番有哪些更新，优先补月计划，帮我安排',
    { weekday: 5, when: null, minutes: 40, priority: 'monthPlan' }]] })

export const readMonthPlan = actionDefinition({ id: 'readMonthPlan', effect: 'read', description: '列出本月补番计划里的季度',
  fields: {}, examples: [['看看我的本月计划', {}]] })
export const addMonthPlan = actionDefinition({ id: 'addMonthPlan', effect: 'write', description: '请求将明确的一季加入本月补番计划',
  fields: target, examples: [['把灵笼第二季加入本月计划', { title: '灵笼', season: 2 }]] })

export const definitions = [search, progress, schedule, setSchedule, recommend, watchArrangement, readMonthPlan, addMonthPlan, unknown]
