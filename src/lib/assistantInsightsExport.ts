import { activeRows, validList } from '@/lib/assistantReferences'
import type { InsightResult } from '@/lib/assistantInsights'
import { mediaOf, progressOf, sourcesOf } from '@/lib/assistantInsightsFacts'
import { sourceLabels, yearOf } from '@/lib/assistantInsightsFilters'
import { displayLabel } from '@/lib/series'
import { REGION_LABEL, STATUS_LABEL, TYPE_LABEL, type SeasonRow } from '@/types'

// 与整库 CSV 不同，保留原结果的顺序和编号，不包含观看日期、内部 ID、偏好或分集内容。
export function insightColumns(result: InsightResult) {
  return ['编号', '作品', '季度', '状态', '产地', '类型', '年份', '来源', '已看', '已播', '总集数', ...(result.query.pending ? ['已播未看'] : [])]
}

function cell(value: string | number | null) {
  let text = String(value ?? '未知')
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+@-]/.test(value)) text = "'" + text
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function insightCsv(result: InsightResult, rows: SeasonRow[], selectedOnly: boolean) {
  const index = activeRows(rows)
  if (!validList(result, index) || result.mode === 'recap') return null
  const selected = new Set(result.selectedIds)
  const lines = [insightColumns(result).join(',')]
  result.ids.forEach((id, i) => {
    if (selectedOnly && !selected.has(id)) return
    const row = index.get(id)!, { season, work } = row
    const { watched, aired, total, pending } = progressOf(row)
    const source = sourcesOf(row).map(key => sourceLabels[key]).join(' / ')
    lines.push([i + 1, work.title, displayLabel(season), STATUS_LABEL[season.status], work.origin ? REGION_LABEL[work.origin] : null,
      TYPE_LABEL[mediaOf(row)], yearOf(row), source || null, watched, aired, total, ...(result.query.pending ? [pending] : [])].map(cell).join(','))
  })
  return lines.length === 1 ? null : '\ufeff' + lines.join('\r\n') + '\r\n'
}
