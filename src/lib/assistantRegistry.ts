import { parseActionArgs, type ActionCandidate, type ActionDefinition } from '../../shared/assistant-catalog.mjs'
import type { AuditFlow, BatchOperation, BatchValue, DataFlow, Editor, Feature, PreferenceEdit, QueueOp, ShortcutControl, WorkflowSource } from '../../shared/assistant-app-actions.mjs'
import type { AssistantReceipt } from '@/lib/assistantReceipt'
import type { WatchArrangementArgs } from '../../shared/assistant-contracts.mjs'
import type { ScheduleResult, ViewingCandidate } from '@/lib/watchArrangement'
import type { BiliItem, SeasonRow } from '@/types'
import type { ImportRow } from '@/lib/importer'

export type ActionContext = {
  scoped?: boolean
  workCount?: number
  rows: SeasonRow[]
  text: string
  origin: 'rule' | 'model' | 'dialogue'
  sequenceStep?: boolean
  signal: AbortSignal
  openWork: (row: SeasonRow) => void
  searchWork: (title: string) => void
  openDestination?: (destination: AssistantDestination) => void
}

export type AssistantDestination = { kind: 'feature'; feature: Feature; date?: string; title?: string }
  | { kind: 'editor'; editor: Editor; row: SeasonRow }
  | { kind: 'batch'; operation: BatchOperation; rows: SeasonRow[]; change?: BatchValue }
  | { kind: 'shortcut'; control: ShortcutControl }
  | { kind: 'data'; operation: DataFlow }
  | { kind: 'audit'; issue: AuditFlow }
  | { kind: 'trash'; operation: 'restore' | 'purge'; target: { id: string; scope: 'work' | 'season'; title: string; deletedAt: number } }
  | { kind: 'source'; operation: 'compare' | 'link' | 'switch'; source: WorkflowSource | null; items: BiliItem[]; row: SeasonRow }
  | { kind: 'preference'; args: PreferenceEdit; before?: string[] }
  | { kind: 'queue'; operation: QueueOp; seasonId?: string }

type Tile = { key: string; title: string; detail?: string; select?: () => ActionReply | void }
export type Confirmation = { details: string[]; back?: () => ActionReply; commit: () => Promise<AssistantReceipt> }
export type ActionReply = { message: string } & (
  | { kind: 'text' }
  | { kind: 'list'; items: Tile[]; requiresSelection?: boolean; empty?: string; link?: { label: string; open: () => void } }
  | { kind: 'confirm'; confirmation: Confirmation }
  | { kind: 'collection'; rows: ImportRow[]; collect: boolean; selection?: string[] }
  | { kind: 'sequence'; steps: ActionCandidate[] }
  | { kind: 'handoff'; label: string; open: () => void }
  | { kind: 'arrangement'; date: string; args: WatchArrangementArgs; schedule: ScheduleResult; candidates: ViewingCandidate[] }
  | { kind: 'schedule'; result: Awaited<ReturnType<typeof import('@/lib/assistantSchedule').queryAssistantSchedule>> }
)

type BoundAction = {
  id: string
  run: (input: unknown, context: ActionContext) => ActionReply | Promise<ActionReply> | null
}

export function bindAction<Args extends object>(definition: ActionDefinition<Args>, prepare: (args: Args, context: ActionContext) => ActionReply | Promise<ActionReply>) {
  return {
    id: definition.id,
    run(input: unknown, context: ActionContext) {
      const args = parseActionArgs(definition, input)
      return args ? prepare(args, context) : null
    },
  }
}

export function createAssistantRegistry(actions: readonly BoundAction[]) {
  const byId = new Map(actions.map(action => [action.id, action]))
  const fallback = byId.get('unknown')
  if (!fallback || byId.size !== actions.length) throw new Error('助手需要唯一的动作 ID 和 unknown 动作')
  return {
    ids: [...byId.keys()],
    async dispatch(raw: unknown, context: ActionContext): Promise<ActionReply> {
      context.signal.throwIfAborted()
      if (raw && typeof raw === 'object' && Object.keys(raw).length === 2 && 'kind' in raw && 'args' in raw && typeof raw.kind === 'string') {
        const reply = await byId.get(raw.kind)?.run(raw.args, context)
        context.signal.throwIfAborted()
        if (reply) return reply
      }
      return (await fallback.run({}, context))!
    },
  }
}
