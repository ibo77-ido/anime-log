import { db } from '@/db'
import type { ActionCandidate } from '../../shared/assistant-catalog.mjs'
import type { DialogueReply, LookupActivity } from '@/lib/assistantDialogue'
import type { ActionReply } from '@/lib/assistantRegistry'
import type { TurnUsage } from '@/lib/assistantModels'

export type AssistantTurnDetails = {
  activity: LookupActivity[]
  usage: TurnUsage
  reportUsage: boolean
  usageSupported: boolean | null
}

export type AssistantTurn = {
  id: string
  scope?: import('./assistantContext').ScopeSnapshot
  insight?: import('./assistantInsights').InsightResult
  linkedIds?: string[]
  question: string
  hadImage?: boolean
  imageCount?: number
  documentCount?: number
  attachmentContinuationUnavailable?: boolean
  pending?: ActionCandidate
  handedOff?: boolean
  userTitles?: string[]
  sequence?: { steps: ActionCandidate[]; index: number }
  collection?: Extract<ActionReply, { kind: 'collection' }>
  reply: DialogueReply
  private: boolean
  details: AssistantTurnDetails
}

export type AssistantConversation = { id: string; updatedAt: number; turns: AssistantTurn[] }
export type AssistantConversationSummary = { id: string; updatedAt: number; title: string; count: number }

/** 最近活动时间必须严格往前：同一毫秒写入、系统时间回拨，后发生的活动也要排到最前。 */
async function nextUpdatedAt(previous = 0) {
  const newest = await db.assistantConversations.orderBy('updatedAt').reverse().first()
  return Math.max(Date.now(), previous + 1, (newest?.updatedAt ?? 0) + 1)
}

/** 「最近」规则：最近有活动（新消息或修改）的对话在前；同一时间按 id 倒序，结果稳定。 */
export function sortAssistantConversations(summaries: AssistantConversationSummary[]) {
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

export async function listAssistantConversations() {
  const rows = await db.assistantConversations.toArray()
  const summaries: AssistantConversationSummary[] = []
  for (const { id, updatedAt, turns } of rows) {
    if (turns.length) summaries.push({ id, updatedAt, title: turns[0].question, count: turns.length })
  }
  return sortAssistantConversations(summaries)
}

export function loadAssistantConversation(id: string) {
  return db.assistantConversations.get(id)
}

export function saveAssistantTurn(id: string, turn: AssistantTurn, replaces?: string) {
  return db.transaction('rw', db.assistantConversations, async () => {
    const current = await db.assistantConversations.get(id)
    const turns = current?.turns ?? []
    const prefix = replaces && turns.at(-1)?.id === replaces ? turns.slice(0, -1) : turns
    const next = [...prefix, turn]
    await db.assistantConversations.put({ id, updatedAt: await nextUpdatedAt(current?.updatedAt), turns: next })
    return next
  })
}

/** Update a selected historical turn in place; activity moves its conversation up under 「最近」. */
export function updateAssistantTurn(id: string, turnId: string, patch: Partial<AssistantTurn>) {
  return db.transaction('rw', db.assistantConversations, async () => {
    const conversation = await db.assistantConversations.get(id)
    if (!conversation) return undefined
    const turns = conversation.turns.map(turn => turn.id === turnId ? { ...turn, ...patch, id: turnId } : turn)
    await db.assistantConversations.put({ ...conversation, updatedAt: await nextUpdatedAt(conversation.updatedAt), turns })
    return turns
  })
}

/** 永久删除一条历史对话；不动番库、回执和其他对话。 */
export async function deleteAssistantConversation(id: string) {
  await db.assistantConversations.delete(id)
}
