import type { Runtime } from '../config'
import type { ContextFacts } from './actor-confirmation'
import {
  type Actor,
  type ContextualProjection,
  contextFacts,
  isContextual,
  isDelegated,
} from './actor-projection'
import { activeInternalSql, ownsSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import type { ContextualOperation } from './operation'

// Which context a write concerns (docs/proposals/contextual-authority-v2 §6.1): the one a new document
// is created in, or the one a document already has.

const refusals = {
  context_required: ['invalid_input', 'Choose the context of the new document'],
  context_not_single: ['invalid_input', 'A document has exactly one context'],
  context_change_refused: ['invalid_input', 'The context of a document never changes'],
  // Contract version 3 only: collective access is each person's current rank in the context.
  inherited_access_fixed: ['invalid_input', 'Internal access follows each person’s rank in the context'],
  // Does not say whether the reference is unknown, foreign, detached or without the power to create.
  context_not_allowed: ['forbidden', 'This context cannot be used to create a document'],
  no_creation_context: ['forbidden', 'No context allows this identity to create a document'],
  power_missing: ['forbidden', 'This context does not allow the requested access'],
  ceiling_route: ['forbidden', 'A service never opens new access'],
  unbound_context: ['forbidden', 'A document without a context takes no new access'],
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

function creationOptions({ delegated }: ContextualProjection): CreationOption[] {
  return delegated.contexts.filter(({ create }) => create).map(({ ref, kind }) => ({ ref, kind }))
}

// Whether the actor can create a document at all: an internal actor, and under a contextual version one
// with a context to create in. The publication itself decides again.
export function canPublish(actor: Actor): boolean {
  const { affiliation } = isDelegated(actor) ? actor.delegated : actor
  return affiliation === 'internal' && (!isContextual(actor) || creationOptions(actor).length > 0)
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

const ownedContextSql = 'SELECT a.context_ref AS ref FROM artefacts a WHERE a.id = ?1 AND '.concat(
  'a.deleted_at IS NULL AND ',
  activeInternalSql('?2', '?3'),
  ' AND ',
  ownsSql('a', '?2', '?3'),
)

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
    .prepare(ownedContextSql)
    .bind(id, actor.id, actor.delegated.facts)
    .first<string>('ref')
  if (stored === null) return false
  bindContext(stored)
  if (named !== undefined && single(named) !== stored) throw new ContextRefusal('context_change_refused')
  return true
}

// The context of the existing document `id` that the operation writes to, or `null` without one in this
// instance. Naming another is refused. The caller has already checked that the actor may edit it.
export async function checkStoredContext(
  db: D1Database,
  { actor, bindContext }: ContextBinding,
  id: string,
  named: ContextChoice | undefined,
): Promise<string | null> {
  const stored = await db
    .prepare('SELECT context_ref AS ref FROM artefacts WHERE id = ?1 AND context_instance = ?2')
    .bind(id, actor.delegated.instance)
    .first<string>('ref')
  if (stored !== null) bindContext(stored)
  if (named !== undefined && single(named) !== stored) throw new ContextRefusal('context_change_refused')
  return stored
}

export type DocumentName =
  { id: string } | { slug: string } | { shareLink: string } | { shareKeyHash: string }

// The stored context of the document an operation names, or `null` without one in this instance. Read
// before the lookup and for the audit entry only: it says nothing to the caller.
export async function documentContext({ config, env }: Runtime, name: DocumentName): Promise<string | null> {
  if (config.authority.mode !== 'delegated') return null
  const [named, value] =
    'id' in name
      ? ['id = ?1', name.id]
      : 'slug' in name
        ? ['slug = ?1', name.slug]
        : 'shareLink' in name
          ? ['id = (SELECT artefact_id FROM share_links WHERE id = ?1)', name.shareLink]
          : ['id = (SELECT artefact_id FROM share_links WHERE key_hash = ?1)', name.shareKeyHash]
  return env.DB.prepare(`SELECT context_ref AS ref FROM artefacts WHERE ${named} AND context_instance = ?2`)
    .bind(value, config.authority.instance)
    .first<string>('ref')
}
