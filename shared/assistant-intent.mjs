// 动作目录由番账持有。模型适配器可读取目录，并且没有动作执行句柄。
export const assistantActions = Object.freeze({
  search: { description: '查找作品', effect: 'read' },
  progress: { description: '明确加减观看进度', effect: 'write' },
  schedule: { description: '查询放送排期', effect: 'read' },
  setSchedule: { description: '设置个人每周更新日', effect: 'write' },
  recommend: { description: '推荐要看的番', effect: 'read' },
  unknown: { description: '其他或不确定', effect: 'none' },
})

const nullable = (type, options = {}) => ({ type: [type, 'null'], ...options })
const intentFields = {
  kind: { enum: Object.keys(assistantActions) },
  title: nullable('string', { maxLength: 120 }),
  season: nullable('integer', { minimum: 1, maximum: 99 }),
  value: nullable('integer', { minimum: -99, maximum: 99 }),
  when: { enum: ['today', 'tomorrow', 'week', null] },
  scope: { enum: ['mine', 'platform', null] },
}

export const intentSchema = {
  type: 'object', properties: intentFields, required: Object.keys(intentFields), additionalProperties: false,
}

export function parseAssistantIntent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== Object.keys(intentFields).length) return null
  const { kind, title, season, value, when, scope } = raw
  if (!intentFields.kind.enum.includes(kind) || !intentFields.when.enum.includes(when) || !intentFields.scope.enum.includes(scope)) return null
  if (title !== null && (typeof title !== 'string' || !title.trim() || title.length > 120)) return null
  if (season !== null && (!Number.isInteger(season) || season < 1 || season > 99)) return null
  if (value !== null && (!Number.isInteger(value) || Math.abs(value) > 99)) return null
  if (kind === 'search' && !title) return null
  if (kind === 'progress' && (!title || !value || when !== null || scope !== null)) return null
  if (kind === 'setSchedule' && (!title || value === null || value < 0 || value > 7 || when !== null || scope !== null)) return null
  if (kind === 'schedule' && value !== null && (value < 1 || value > 7 || when !== null)) return null
  if (kind === 'recommend' && (title !== null || season !== null || value !== null || when !== null || scope !== null)) return null
  if ((kind === 'search' || kind === 'unknown') && (value !== null || when !== null || scope !== null)) return null
  return { kind, title: title?.trim() ?? null, season, value, when, scope }
}
