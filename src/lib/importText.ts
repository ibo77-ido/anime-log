import { literalTitle, searchTitleKey as norm } from '../../shared/search-title.mjs'
import { parseSearchEdition } from '@/lib/searchScope'
import { toHalfWidth } from '@/lib/text'

/** 从上传文件里解析出的一行 */
export interface ParsedRow {
  raw: string
  title: string
  watchedEps: number | null
}

/**
 * 解析上传文本：列表按行读取，CSV 取第一列标题和第二列进度；
 * 未指定格式时，逗号、分号、顿号、竖线、tab 是明确分隔符，空格列表沿用旧规则。
 */
export function parseImportText(text: string, format?: 'list' | 'csv'): ParsedRow[] {
  const out: ParsedRow[] = []
  const seen = new Map<string, ParsedRow>()

  const HEADER_WORDS =
    /^(番名|名称|标题|动漫|动画|动漫名|动画名|已看|已看集数|集数|进度|备注|日期|状态|title|name|anime|eps|episode|progress|note|date|status)$/i
  const lines = text.split(/\r?\n/)
  const mode = format ?? (lines.some((line) => /^(?:番名|名称|标题|title|name|anime)\s*[,，]/i.test(line.trim()) || /,\s*\d{1,4}\s*$/.test(line))
    && text.trim().includes('\n') ? 'csv' : text.trim().includes('\n') ? 'list' : 'separated')

  const push = (title: string, watchedEps: number | null, raw: string): boolean => {
    const t = title.trim()
    const key = literalTitle(t)
    if (!norm(t) || HEADER_WORDS.test(t)) return false
    const previous = seen.get(key)
    if (previous) {
      if (watchedEps !== null) previous.watchedEps = watchedEps
      return true
    }
    const row = { raw, title: t, watchedEps }
    seen.set(key, row)
    out.push(row)
    return true
  }

  for (const line of lines) {
    const raw0 = toHalfWidth(line).trim()
    if (!raw0 || raw0.startsWith('#')) continue

    // 先剥整行序号，再按分隔符切分，避免「1、」被当成标题。
    const raw = raw0.replace(/^(?:[-*+]\s+|\d+\s*[.、)]\s*)/, '')

    if (mode === 'list') {
      const title = line.trim().replace(/^(?:[-*+]\s+|\d+\s*[.、)]\s*)/, '')
      const tail = title.match(/^(.+?)\s+已看\s*(\d{1,4})\s*[集话話]$/)
      push(tail?.[1] ?? title, tail ? Number(tail[2]) : null, raw)
      continue
    }
    if (mode === 'csv') {
      const cells = line.trim().match(/^("(?:[^"]|"")*"|[^,，]*)(?:[,，]\s*("(?:[^"]|"")*"|[^,，]*))?/)
      const unquote = (s: string) => s.trim().replace(/^"|"$/g, '').replace(/""/g, '"')
      const eps = unquote(cells?.[2] ?? '')
      push(unquote(cells?.[1] ?? ''), /^\d{1,4}$/.test(eps) ? Number(eps) : null, raw)
      continue
    }

    const segments = raw.split(/[,;；、|｜\t]+/).map((s) => s.trim()).filter(Boolean)
    let lastTitle: string | null = null
    let sawNumber = false

    for (const seg of segments) {
      if (/^\d{1,4}$/.test(seg)) {
        if (sawNumber) continue
        sawNumber = true
        const rec = lastTitle ? seen.get(literalTitle(lastTitle)) : null
        if (rec && rec.watchedEps == null) {
          rec.watchedEps = Number(seg)
        } else {
          push(seg, null, raw)
        }
        lastTitle = null
        continue
      }

      let body = seg
      let eps: number | null = null
      const explicit = seg.match(/^(.+?)\s+已看\s*(\d{1,4})\s*[集话話]$/)
      const legacy = seg.match(/^(.+?)\s+(\d{1,4})$/)
      const legacyNames = legacy ? splitSpaceNames(legacy[1], true) : []
      const tail = explicit ?? (legacy && legacyNames.length > 1 ? legacy : null)
      if (tail) {
        body = tail[1].trim()
        eps = Number(tail[2])
      }

      const names = splitSpaceNames(body, (!!tail && !explicit) || line.includes('　'))
      for (let j = 0; j < names.length; j += 1) {
        if (push(names[j], j === names.length - 1 ? eps : null, raw)) lastTitle = names[j].trim()
      }
    }
  }

  return out
}

/**
 * 拆分明确呈现为空格列表的中文标题。
 * 两段中文单行本身有歧义，默认保留为一个标题；全角空格或末尾列表进度表示明确拆分意图。
 */
export function splitSpaceNames(segment: string, allowTwo = false): string[] {
  const parts = segment.split(/\s+/).filter(Boolean)
  if (parts.length < (allowTwo ? 2 : 3)) return [segment]
  const plain = (s: string) => !/[A-Za-z]/.test(s) && /^\p{L}+$/u.test(s)
  return parts.every((p) => p.length >= 2 && plain(p)) && !parseSearchEdition(segment) ? parts : [segment]
}
