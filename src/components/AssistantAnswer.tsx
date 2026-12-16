import { Fragment } from 'react'

function inline(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>
    return part
  })
}

type Block = { kind: 'paragraph' | 'heading' | 'ul' | 'ol'; lines: string[]; start?: number }

function answerBlocks(message: string) {
  const blocks: Block[] = []
  let current: Block | undefined
  for (const original of message.replace(/[ \t]*\[S\d+\]/gi, '').split(/\r?\n/)) {
    const line = original.trim()
    if (!line) { current = undefined; continue }
    const heading = /^(?:#{1,6}\s+)(.+)$/.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', lines: [heading[1]] })
      current = undefined
      continue
    }
    const bullet = /^[-*+•]\s+(.+)$/.exec(line)
    const numbered = /^(\d{1,4})(?:[.)]\s+|、\s*)(.+)$/.exec(line)
    const kind = bullet ? 'ul' : numbered ? 'ol' : 'paragraph'
    if (current?.kind !== kind) {
      current = { kind, lines: [], start: numbered ? Number(numbered[1]) : undefined }
      blocks.push(current)
    }
    current.lines.push(bullet?.[1] ?? numbered?.[2] ?? line)
  }
  return blocks
}

export default function AssistantAnswer({ message }: { message: string }) {
  return <div className="assistant-answer-text">{answerBlocks(message).map(({ kind, lines, start }, index) => {
    if (kind === 'heading') return <h3 key={index}>{inline(lines[0])}</h3>
    if (kind === 'ul' || kind === 'ol') {
      const List = kind
      return <List key={index} start={start}>{lines.map((line, item) => <li key={item}>{inline(line)}</li>)}</List>
    }
    return <p key={index}>{lines.map((line, row) => <Fragment key={row}>{row > 0 && <br />}{inline(line)}</Fragment>)}</p>
  })}</div>
}
