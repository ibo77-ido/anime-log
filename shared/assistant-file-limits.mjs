// Text-only documents are parsed locally in the browser, then bounded before a model request.
export const assistantDocumentExtensions = ['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log', '.xml', '.html', '.htm', '.yaml', '.yml', '.toml', '.ini']
export const assistantDocumentMaxCount = 4
export const assistantDocumentMaxFileBytes = 16_000
export const assistantDocumentMaxBytes = 40_000
// Leave room below the server's 64 KiB request ceiling for parsing and route metadata.
export const assistantDialogueTextMaxBytes = 60 * 1024
export const assistantDocumentAccept = [
  'text/*', 'application/json', 'application/xml', 'application/yaml', 'application/x-yaml',
  ...assistantDocumentExtensions,
].join(',')

export function isAssistantDocument(name, mime = '') {
  const extension = assistantDocumentExtensions.find(value => name.toLowerCase().endsWith(value))
  return !!extension || mime.startsWith('text/') || ['application/json', 'application/xml', 'application/yaml', 'application/x-yaml'].includes(mime)
}
