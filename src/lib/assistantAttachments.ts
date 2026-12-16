import { assistantDocumentMaxBytes, assistantDocumentMaxFileBytes, isAssistantDocument } from '../../shared/assistant-file-limits.mjs'

export type AssistantDocument = { name: string; mime: string; text: string }

export async function readAssistantDocuments(files: File[]): Promise<AssistantDocument[]> {
  const documents = await Promise.all(files.map(async file => {
    if (!file.size) throw new Error(`「${file.name}」是空文件。`)
    if (file.name.length > 160) throw new Error(`「${file.name}」文件名过长，请缩短文件名后再添加。`)
    if (!isAssistantDocument(file.name, file.type)) throw new Error(`「${file.name}」不支持的文本文件。`)
    const bytes = await file.arrayBuffer()
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      try { text = new TextDecoder('gbk', { fatal: true }).decode(bytes) }
      catch { throw new Error(`「${file.name}」编码无法识别，请另存为 UTF-8 或 GBK 文本。`) }
    }
    text = text.replace(/^\uFEFF/, '')
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) throw new Error(`「${file.name}」包含二进制内容，无法按文本解析。`)
    if (!text.trim()) throw new Error(`「${file.name}」没有可解析的文本内容。`)
    if (new TextEncoder().encode(text).byteLength > assistantDocumentMaxFileBytes) throw new Error(`「${file.name}」解码后超过 ${assistantDocumentMaxFileBytes / 1000} KB，请精简内容。`)
    return { name: file.name, mime: file.type || 'text/plain', text }
  }))
  if (documents.reduce((sum, document) => sum + new TextEncoder().encode(document.text).byteLength, 0) > assistantDocumentMaxBytes) {
    throw new Error(`文本文件解码后合计超过 ${assistantDocumentMaxBytes / 1000} KB，请减少文件或精简内容。`)
  }
  return documents
}

function normalizeWithMap(value: string) {
  const original = [...value]
  const text: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  for (let i = 0; i < original.length; i++) {
    if (/\s/u.test(original[i])) {
      if (text.at(-1) === ' ') ends[ends.length - 1] = i + 1
      else { text.push(' '); starts.push(i); ends.push(i + 1) }
    } else { text.push(original[i]); starts.push(i); ends.push(i + 1) }
  }
  return { original, text, starts, ends }
}

/** Match whole short documents and longer verbatim excerpts after normalizing whitespace. */
export function createAttachmentRedactor(documents: readonly AssistantDocument[]) {
  const width = 24
  const sourceWindows = new Set<string>()
  const shortDocuments = new Set<string>()
  for (const document of documents) {
    const source = normalizeWithMap(document.text.trim()).text
    if (source.length > 0 && source.length < width) shortDocuments.add(source.join(''))
    for (let i = 0; i + width <= source.length; i++) sourceWindows.add(source.slice(i, i + width).join(''))
  }
  const shortSources = [...shortDocuments].map(source => [...source])

  function text(value: string) {
    if (!sourceWindows.size && !shortSources.length) return value
    const target = normalizeWithMap(value)
    const matched = new Uint8Array(target.text.length)
    for (const source of shortSources) {
      const asciiWord = /^[A-Za-z0-9_]+$/.test(source.join(''))
      for (let i = 0; i + source.length <= target.text.length; i++) {
        if (!source.every((char, index) => char === target.text[i + index])) continue
        const left = target.text[i - 1]
        const right = target.text[i + source.length]
        if (asciiWord && (left && /[A-Za-z0-9_]/.test(left) || right && /[A-Za-z0-9_]/.test(right))) continue
        matched.fill(1, i, i + source.length)
      }
    }
    for (let i = 0; i + width <= target.text.length; i++) {
      if (sourceWindows.has(target.text.slice(i, i + width).join(''))) matched.fill(1, i, i + width)
    }
    const parts: string[] = []
    let position = 0
    for (let i = 0; i < matched.length;) {
      if (!matched[i]) { i++; continue }
      const start = target.starts[i]
      while (matched[i]) i++
      parts.push(target.original.slice(position, start).join(''), '[附件原文已省略]')
      position = target.ends[i - 1]
    }
    return parts.length ? parts.join('') + target.original.slice(position).join('') : value
  }

  // History data is plain objects and arrays. Keep protocol fields intact; redact only free text.
  const protocolFields = new Set(['kind', 'tool', 'status', 'scope', 'id', 'type', 'mime', 'engine', 'mode', 'profile', 'effect', 'private',
    'hadImage', 'imageCount', 'documentCount', 'attachmentContinuationUnavailable', 'receipt', 'turnId', 'final', 'sourceType', 'sourceId', 'workId', 'seasonId', 'subject', 'episode', 'index', 'order'])
  function data<T>(value: T, field?: string): T {
    if (typeof value === 'string') return (field && protocolFields.has(field) ? value : text(value)) as T
    if (Array.isArray(value)) {
      const next = value.map(item => data(item))
      return next.some((item, i) => item !== value[i]) ? next as T : value
    }
    if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      let changed = false
      const entries = Object.entries(value).map(([key, item]) => {
        const next = data(item, key)
        changed ||= next !== item
        return [key, next] as const
      })
      if (changed) return Object.fromEntries(entries) as T
    }
    return value
  }
  return {
    text,
    data,
    continuation<T>(value: T) {
      return data(value) === value ? { value, removed: false } : { value: undefined, removed: true }
    },
  }
}
