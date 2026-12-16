export type ActionField = {
  description?: string
} & (
  | { enum: readonly (string | number | null)[] }
  | { type: 'array'; minItems: number; maxItems: number; items: { anyOf: readonly object[] } }
  | { type: 'array'; minItems: number; maxItems: number; items: { type: 'object'; properties: Record<string, ActionField>; required: string[]; additionalProperties: false } }
  | { type: 'integer' | readonly ['integer', 'null']; minimum: number; maximum: number }
  | { type: 'string' | readonly ['string', 'null']; maxLength: number }
)
export interface ActionDefinition<Args extends object = Record<string, unknown>, Id extends string = string> {
  id: Id
  effect: 'read' | 'write' | 'none'
  description: string
  fields: { [K in keyof Args]-?: ActionField }
  examples: readonly (readonly [string, Args])[]
  validate?: (args: Args) => boolean
}
export function actionDefinition<Args extends object, Id extends string>(definition: ActionDefinition<Args, Id>): ActionDefinition<Args, Id>
export function parseActionArgs<Args extends object>(definition: ActionDefinition<Args>, input: unknown): Args | null
export type ActionCandidate = { kind: string; args: Record<string, unknown> }
export function createActionCatalog(definitions: readonly Pick<ActionDefinition, 'id' | 'effect' | 'description' | 'examples'>[]): {
  schema: object
  instruction: string
  parse(input: unknown): ActionCandidate | null
}
