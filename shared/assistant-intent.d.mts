export type AssistantIntent = {
  kind: 'search' | 'progress' | 'schedule' | 'setSchedule' | 'recommend' | 'unknown'
  title: string | null
  season: number | null
  value: number | null
  when: 'today' | 'tomorrow' | 'week' | null
  scope: 'mine' | 'platform' | null
}
export const assistantActions: Readonly<Record<AssistantIntent['kind'], { description: string; effect: 'read' | 'write' | 'none' }>>
export const intentSchema: object
export function parseAssistantIntent(raw: unknown): AssistantIntent | null
