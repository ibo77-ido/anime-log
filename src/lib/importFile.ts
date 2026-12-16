import { parseImportText, type ParsedRow } from '@/lib/importer'

/** 一次最多导入多少行，超出的直接截掉——再多就不是「一批」了，检索也撑不住 */
export const MAX_IMPORT_ROWS = 500

export function parseImportList(text: string, format?: 'list' | 'csv'): ParsedRow[] {
  return parseImportText(text, format).slice(0, MAX_IMPORT_ROWS)
}

/**
 * 读一份名单文件。
 *
 * 文件名的后缀决定按哪种格式解析：.csv 走逗号分列（第二列是进度），
 * .md 一律当列表，.txt 交给 parseImportText 自己判断。
 * 出错时抛出的 message 是**直接给用户看**的，不要包一层「操作失败」。
 */
export async function readImportFile(file: File): Promise<ParsedRow[]> {
  if (/\.json$/i.test(file.name)) throw new Error('番账 JSON 备份请从「设置 → 数据 → 备份与导出 → 恢复」打开')
  if (!/\.(txt|csv|md)$/i.test(file.name)) {
    throw new Error(`「${file.name}」打不开，只支持 .txt / .csv / .md。xlsx 请先另存为 csv。`)
  }
  let text = ''
  try {
    text = await file.text()
  } catch {
    throw new Error('读不了这个文件')
  }
  const format = /\.csv$/i.test(file.name) ? 'csv' : /\.md$/i.test(file.name) ? 'list' : undefined
  const list = parseImportList(text, format)
  if (!list.length) throw new Error('没解析出番名，检查一下分隔符（空格 / 逗号 / 分号 / 顿号 / 回车）')
  return list
}
