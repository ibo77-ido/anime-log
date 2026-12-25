export interface ModelConnection {
  base: string
  model: string
  profile: 'standard' | 'qwen'
  streaming: boolean
}
export function parseAssistantConnection(value: unknown, options?: { trusted?: boolean; requireModel?: boolean }): ModelConnection | null
