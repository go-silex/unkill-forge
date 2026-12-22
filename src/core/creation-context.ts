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

// The context stored with a document, or `null` when it has none in this instance: an earlier document,
// or one of another instance. Only the operation's own rules by context may show it.
export async function storedContext(db: D1Database, instance: string, id: string): Promise<string | null> {
  return db
    .prepare('SELECT context_ref AS ref FROM artefacts WHERE id = ? AND context_instance = ?')
    .bind(id, instance)
    .first<string>('ref')
}

// A write to an existing document may repeat its context, never name another. Check after the actor's
// access to the document: the answer reveals its context.
export function requireStoredContext(stored: string | null, named: ContextChoice | undefined) {
  if (named !== undefined && single(named) !== stored) throw new ContextRefusal('context_change_refused')
}
