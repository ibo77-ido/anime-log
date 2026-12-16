import { matchImportDraft } from '@/lib/importMatch'
import { isOwned, readLibrary } from '@/lib/libraryIdentity'
import { literalTitle } from '../../shared/search-title.mjs'
import type { CollectionEntry } from '../../shared/assistant-app-actions.mjs'
import { mergeImportField } from '@/lib/assistantImport'
import type { ActionReply } from '@/lib/assistantRegistry'

export async function prepareAssistantCollection(entries: (Pick<CollectionEntry, 'title'> & Partial<CollectionEntry>)[],
  collect: boolean, signal: AbortSignal): Promise<ActionReply> {
  const byTitle = new Map<string, Partial<CollectionEntry> & { title: string; conflict?: boolean }>()
  for (const entry of entries) {
    const key = literalTitle(entry.title) || entry.title
    const before = byTitle.get(key)
    const status = mergeImportField(before?.status, entry.status)
    const watched = mergeImportField(before?.watched, entry.watched)
    byTitle.set(key, { title: before?.title ?? entry.title, status: status.value, watched: watched.value,
      conflict: before?.conflict || status.conflict || watched.conflict })
  }
  const unique = [...byTitle.values()]
  const { index } = await readLibrary()
  const draft = { id: '', text: '', preferred: '', list: unique.map(({ title, watched }) => ({ raw: title, title, watchedEps: watched ?? null })) }
  const matched = await matchImportDraft({ draft, saved: [], signal, previewOnly: true,
    inLibrary: item => isOwned(index.match(item)) })
  signal.throwIfAborted()
  const rows = matched.map((row, i) => ({ ...row, watchStatus: unique[i].status ?? undefined,
    ...(unique[i].conflict && { picked: null, reason: '同一作品出现不同的状态或集数，请明确后再收录。' }) }))
  return { kind: 'collection', collect, rows, message: collect ? `待核对收录 · ${rows.length} 部` : `作品检索 · ${rows.length} 部` }
}
