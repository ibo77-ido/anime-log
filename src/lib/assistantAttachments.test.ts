import { describe, expect, it } from 'vitest'
import { createAttachmentRedactor, readAssistantDocuments } from '@/lib/assistantAttachments'

function file(name: string, bytes: Uint8Array, type = 'text/plain') {
  const backing = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(backing).set(bytes)
  return Object.assign(new Blob([backing], { type }), { name }) as File
}

describe('AI 助手文本附件', () => {
  it('读取 UTF-8 文本并保留原始文件名', async () => {
    const data = new TextEncoder().encode('\uFEFF清单\n迷宫饭')
    await expect(readAssistantDocuments([file('list.md', data, 'text/markdown')])).resolves.toEqual([
      { name: 'list.md', mime: 'text/markdown', text: '清单\n迷宫饭' },
    ])
  })

  it('识别 GBK 文本并拒绝空白、二进制和不支持的文件', async () => {
    await expect(readAssistantDocuments([file('清单.txt', Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]))])).resolves.toMatchObject([{ text: '中文' }])
    await expect(readAssistantDocuments([file('empty.txt', new Uint8Array())])).rejects.toThrow(/空文件/)
    await expect(readAssistantDocuments([file('blank.txt', new TextEncoder().encode(' \r\n'))])).rejects.toThrow(/没有可解析/)
    await expect(readAssistantDocuments([file('binary.txt', Uint8Array.from([0, 1, 2]))])).rejects.toThrow(/二进制/)
    await expect(readAssistantDocuments([file('scan.pdf', new TextEncoder().encode('text'), 'application/pdf')])).rejects.toThrow(/不支持/)
  })

  it('拒绝超长文件名和超出解码后字节预算的文件', async () => {
    await expect(readAssistantDocuments([file(`${'a'.repeat(161)}.txt`, new TextEncoder().encode('正文'))])).rejects.toThrow(/文件名过长/)
    await expect(readAssistantDocuments([file('large.txt', new TextEncoder().encode('中'.repeat(6_000)))] )).rejects.toThrow(/解码后超过/)
  })

  it('历史正文中的长段附件原文会被省略，短标题仍可保留', () => {
    const documents = [{ name: 'notes.txt', mime: 'text/plain', text: '这是需要从持久化历史记录里移除的敏感附件原文段落。' }]
    const stored = createAttachmentRedactor(documents).text(`摘要：${documents[0].text}；标题：迷宫饭`)
    expect(stored).not.toContain(documents[0].text)
    expect(stored).toContain('[附件原文已省略]')
    expect(stored).toContain('迷宫饭')
  })
})


it('脱敏长段中间摘录、规范换行后的多行回显，并检测嵌套操作字段', () => {
  const body = '这是一个很长且具有唯一性的附件正文片段，用于验证模型只摘录中间内容时也能从历史记录中移除。'
  const excerpt = body.slice(10, 55)
  const documents = [{ name: 'long.txt', mime: 'text/plain', text: body }]
  const redactor = createAttachmentRedactor(documents)
  expect(redactor.text(`模型摘录：${excerpt}`)).not.toContain(excerpt)

  const windowsText = '第一段包含足够长的敏感记录内容\r\n第二段继续包含需要隐藏的详细正文。'
  const wrappedDocs = [{ name: 'windows.txt', mime: 'text/plain', text: windowsText }]
  const normalizedEcho = windowsText.replace(/\r\n/g, '\n')
  expect(createAttachmentRedactor(wrappedDocs).text(`引用：${normalizedEcho}`)).not.toContain('第一段包含足够长的敏感记录内容')

  const pending = { kind: 'collect_works', args: { works: [{ title: excerpt }] } }
  expect(redactor.continuation({ pending })).toEqual({ value: undefined, removed: true })
  const safe = { pending: { kind: 'collect_works', args: { works: [{ title: '迷宫饭' }] } } }
  expect(redactor.continuation(safe).value).toBe(safe)
  const shortRedactor = createAttachmentRedactor([{ name: 'title.txt', mime: 'text/plain', text: '迷宫饭\r\n' }])
  expect(shortRedactor.text('文件中写的是迷宫饭')).not.toContain('迷宫饭')
  expect(createAttachmentRedactor([{ name: 'spaces.txt', mime: 'text/plain', text: '  Secret123  ' }]).text('Secret123')).toContain('[附件原文已省略]')
  const shortLine = '12345678901234567890123'
  expect(createAttachmentRedactor([{ name: 'line.txt', mime: 'text/plain', text: `${shortLine}\r\n` }]).text(shortLine)).toContain('[附件原文已省略]')
  const oneChar = createAttachmentRedactor([{ name: 'one.txt', mime: 'text/plain', text: 'a' }])
  expect(oneChar.continuation({ kind: 'addMonthPlan', args: { title: 'XYZ' } })).toMatchObject({ removed: false })
  expect(oneChar.text('The answer is valid.')).toBe('The answer is valid.')
  expect(oneChar.text('The attachment says a.')).toContain('[附件原文已省略]')
})
