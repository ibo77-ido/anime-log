import type { Season, Work } from '@/types'
import { STATUS_LABEL, TYPE_LABEL } from '@/types'

/**
 * 导出 CSV。给「拿 Excel 看一眼」用的，不是给程序读的：
 * 表头中文、状态用中文、日期只到天。
 */

const HEADER = [
  '作品',
  '季',
  '状态',
  '已看',
  '总集数',
  '类型',
  '季度',
  '开始看',
  '看完',
]

/** 逗号、引号、换行都得包起来，引号要翻倍——Excel 的规矩 */
function cell(v: string | number | null | undefined): string {
  let s = v == null ? '' : String(v)
  // 外部标题和季名只作为文本，不让表格软件当作公式。
  if (typeof v === 'string' && /^[\s\uFEFF]*[=+@-]/.test(s)) s = "'" + s
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function day(ts: number | null | undefined): string {
  if (!ts) return ''
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function buildCsv(works: Work[], seasons: Season[]): string {
  const byId = new Map(works.map((w) => [w.id, w]))

  const lines = seasons
    .filter((s) => byId.has(s.workId))
    .map((s) => ({ s, w: byId.get(s.workId)! }))
    .sort((a, b) => {
      const t = a.w.title.localeCompare(b.w.title, 'zh-CN')
      return t !== 0 ? t : a.s.order - b.s.order
    })
    .map(({ s, w }) =>
      [
        w.title,
        s.label,
        STATUS_LABEL[s.status],
        s.watchedEps,
        s.totalEps ?? '',
        TYPE_LABEL[w.type],
        w.yearSeason ?? '',
        day(s.startedAt),
        day(s.finishedAt),
      ]
        .map(cell)
        .join(',')
    )

  // BOM 是给 Excel 用的：没有它中文会变乱码
  return '\ufeff' + [HEADER.join(','), ...lines].join('\r\n') + '\r\n'
}
