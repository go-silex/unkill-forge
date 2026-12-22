import type { ContextFacts } from './actor-confirmation'
import { type ContextualProjection, contextFacts } from './actor-projection'
import { ArtefactError } from './artefact-error'
import type { ContextualOperation } from './operation'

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

// What a person choosing a context is shown. The reference is opaque: it is an identifier, not a name.
export type CreationOption = Pick<ContextFacts, 'ref' | 'kind'>
// `contexts`: the only choices the actor has, for a refusal that another choice may answer. `preparedContext`:
// the choice the uploads were prepared in, when it is the one that can no longer be used.
type Remedy = { contexts?: CreationOption[]; preparedContext?: string }

export class ContextRefusal extends ArtefactError {
  constructor(
    readonly reason: keyof typeof refusals,
    readonly remedy: Remedy = {},
  ) {
    const [code, message] = refusals[reason]
    super(code, message, { reason, ...remedy })
  }
}

// One reference, or the list a caller may wrongly send: refused whatever it holds (§6.2).
export type ContextChoice = string | readonly string[]

function single(named: ContextChoice): string {
  if (typeof named === 'string') return named
  throw new ContextRefusal('context_not_single')
}

function creationOptions({ contexts }: ContextualProjection): CreationOption[] {
  return contexts.filter(({ create }) => create).map(({ ref, kind }) => ({ ref, kind }))
}

// Every context the actor may create in, and the one chosen without an explicit choice: only a sole
// creatable unit; an aggregate never is, even alone.
export function creationChoice(actor: ContextualProjection) {
  const contexts = creationOptions(actor)
  if (contexts.length === 0) throw new ContextRefusal('no_creation_context')
  const units = contexts.filter(({ kind }) => kind === 'unit')
  return { contexts, automatic: units.length === 1 ? units[0].ref : undefined }
}

// `named` is the caller's explicit choice; `prepared` is what the preparation settled, which wins and is
// never replaced. A refusal carries the choices that remain, and chooses none of them.
export function creationContext(
  actor: ContextualProjection,
  named?: ContextChoice,
  prepared?: string,
): ContextFacts {
  let ref = prepared ?? (named === undefined ? undefined : single(named))
  if (ref === undefined) {
    const { contexts, automatic } = creationChoice(actor)
    if (automatic === undefined) throw new ContextRefusal('context_required', { contexts })
    ref = automatic
  }
  const facts = contextFacts(actor, ref)
  if (facts?.create) return facts
  throw new ContextRefusal('context_not_allowed', {
    contexts: creationOptions(actor),
    ...(prepared !== undefined && { preparedContext: prepared }),
  })
}

export type ContextBinding = Pick<ContextualOperation, 'actor' | 'bindContext'>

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
