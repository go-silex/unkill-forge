import type { ContextFacts } from './actor-confirmation'
import { type ContextualProjection, contextFacts } from './actor-projection'
import { ArtefactError } from './artefact-error'

// Which context a write concerns (docs/proposals/contextual-authority-v2 §6.1): the one a new document
// is created in, or the one a document already has.

const refusals = {
  context_required: ['invalid_input', 'Choose the context of the new document'],
  context_not_single: ['invalid_input', 'A document has exactly one context'],
  context_change_refused: ['invalid_input', 'The context of a document never changes'],
  // Does not say whether the reference is unknown, foreign, detached or without the power to create.
  context_not_allowed: ['forbidden', 'This context cannot be used to create a document'],
  no_creation_context: ['forbidden', 'No context allows this identity to create a document'],
  power_missing: ['forbidden', 'This context does not allow the requested access'],
} as const

export class ContextRefusal extends ArtefactError {
  constructor(readonly reason: keyof typeof refusals) {
    const [code, message] = refusals[reason]
    super(code, message)
  }
}

// One reference, or the list a caller may wrongly send.
export type ContextChoice = string | readonly string[]

function single(named: ContextChoice): string {
  if (typeof named === 'string') return named
  const [ref, ...others] = new Set(named)
  if (ref === undefined || others.length) throw new ContextRefusal('context_not_single')
  return ref
}

// `named` is the caller's explicit choice, or what the preparation settled. Without one, only a sole
// creatable unit is chosen; an aggregate never is, even alone.
export function creationContext(actor: ContextualProjection, named?: ContextChoice): ContextFacts {
  if (named !== undefined) {
    const facts = contextFacts(actor, single(named))
    if (!facts?.create) throw new ContextRefusal('context_not_allowed')
    return facts
  }
  const creatable = actor.contexts.filter(({ create }) => create)
  const units = creatable.filter(({ kind }) => kind === 'unit')
  if (units.length === 1) return units[0]
  throw new ContextRefusal(creatable.length ? 'context_required' : 'no_creation_context')
}

// What a contextual operation gives (`runContextualOperation`). `bindContext` names its one context for the
// audit; it checks no power.
export type ContextBinding = { actor: ContextualProjection; bindContext: (ref: string) => void }

// A write that names a context for the existing document `id`: refused unless it is the stored one. Returns
// whether the actor is the effective owner (§6.2: recorded owner, internal, attached to that context), the
// only person this answers; the power to create plays no part. It authorizes nothing: for anyone else, and
// for a document without a context in this instance, it says nothing and leaves the refusal to the caller.
export async function checkOwnedContext(
  db: D1Database,
  { actor, bindContext }: ContextBinding,
  id: string,
  named: ContextChoice | undefined,
): Promise<boolean> {
  const stored = await db
    .prepare(`SELECT context_ref AS ref FROM artefacts
      WHERE id = ? AND owner_id = ? AND context_instance = ? AND deleted_at IS NULL`)
    .bind(id, actor.id, actor.instance)
    .first<string>('ref')
  if (stored === null || actor.affiliation !== 'internal' || !contextFacts(actor, stored)) return false
  bindContext(stored)
  if (named !== undefined && single(named) !== stored) throw new ContextRefusal('context_change_refused')
  return true
}
