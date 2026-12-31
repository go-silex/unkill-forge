import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { BoundActor, DelegatedActor } from './delegated-identity'
import { randomSecret } from './index'

// What a provider answer means for one operation (ADR-0002 §2–§4). The provider client sends the
// queries; this module alone decides what an answer establishes.
// Forge speaks exactly one contract version (docs/authority-contract): the query names it, and an answer in
// any other version establishes nothing.
export const contractVersion = '3'
export type ActorQuery = {
  contract_version: typeof contractVersion
  instance: string
  operation_id: string
  actor: DelegatedActor
}
// A group query concerns exactly one context; an answer about any other establishes nothing.
export type DirectoryQuery = ActorQuery & { context: string }
// A timeout, transport or mutual-authentication failure, or an answer past the deadline, is `failure`.
export type ProviderAnswer = { status: number; body: unknown } | { failure: true }
export type Unavailable = { outcome: 'unavailable' }
export type Mismatch = { outcome: 'refused'; reason: 'identity_mismatch' }
export type Confirmation =
  | { outcome: 'confirmed'; facts: ActorFacts }
  | { outcome: 'refused'; reason: 'identity_mismatch' | 'inactive' | 'ceiling_violation' }
  | Unavailable

export const reference = z.string().min(1)
const human = z.strictObject({ kind: z.literal('human'), subject: reference })
const actor = z.discriminatedUnion('kind', [
  human,
  z.strictObject({ kind: z.literal('agent'), subject: reference, represents: human }),
  z.strictObject({ kind: z.literal('service'), subject: reference }),
])
const echo = z.looseObject({
  contract_version: z.string(),
  instance: z.string(),
  operation_id: z.string(),
  actor,
  error: z.object({ class: z.string() }).optional(),
})

// Each context the actor is attached to, with its own powers and the actor's own internal rank there. Being
// listed is the attachment, even with the rank `none`; no power implies another.
const maxContexts = 100
const context = z.strictObject({
  ref: z.string().regex(/^[\x21-\x7e]{1,128}$/),
  kind: z.enum(['unit', 'aggregate']),
  create: z.boolean(),
  target_internal: z.boolean(),
  open_identified: z.boolean(),
  open_anonymous: z.boolean(),
  inherited_rank: z.enum(['none', 'reader', 'editor', 'manager']),
})
export type ContextFacts = z.output<typeof context>
export type InheritedRank = ContextFacts['inherited_rank']
// One binary fact cannot stand for powers by context, so its presence invalidates the facts.
const factsSchema = z.object({
  status: z.enum(['active', 'inactive']),
  affiliation: z.enum(['internal', 'external']),
  administration: z.object({ global: z.boolean(), scopes: z.array(reference) }),
  groups: z.array(reference),
  external_sharing: z.never().optional(),
  contexts: z
    .array(context)
    .max(maxContexts)
    .refine((contexts) => new Set(contexts.map(({ ref }) => ref)).size === contexts.length),
})
export type ActorFacts = z.output<typeof factsSchema>

export const unavailable: Unavailable = { outcome: 'unavailable' }
const mismatch: Mismatch = { outcome: 'refused', reason: 'identity_mismatch' }

export function actorQuery({ instance, actor }: BoundActor): ActorQuery {
  return { contract_version: contractVersion, instance, operation_id: `op-${randomSecret()}`, actor }
}

// Every answer, success or error, applies only when it echoes this exact operation and identity, and
// the context when the query has one.
// Only a correlated 403 `identity_mismatch` is definitive; anything else but a correlated 200 is
// unavailable.
export function correlate(
  query: ActorQuery & { context?: string },
  answer: ProviderAnswer,
): { body: z.output<typeof echo> } | Mismatch | Unavailable {
  if ('failure' in answer) return unavailable
  const body = echo.safeParse(answer.body)
  if (
    !body.success ||
    body.data.contract_version !== query.contract_version ||
    body.data.instance !== query.instance ||
    body.data.operation_id !== query.operation_id ||
    !isDeepStrictEqual(body.data.actor, query.actor) ||
    (query.context !== undefined && body.data.context !== query.context)
  )
    return unavailable
  if (answer.status === 403 && body.data.error?.class === 'identity_mismatch') {
    // An error beside facts, groups or subjects contradicts itself, so it settles nothing.
    const contradicted = ['facts', 'groups', 'subjects'].some((answered) => answered in body.data)
    return contradicted ? unavailable : mismatch
  }
  if (answer.status !== 200 || body.data.error) return unavailable
  return { body: body.data }
}

// The actor's facts: a complete set, or nothing. A context missing from a valid set is a detachment; an
// invalid set proves nothing about any context.
export function confirmActor(query: ActorQuery, answer: ProviderAnswer): Confirmation {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const facts = factsSchema.safeParse(correlated.body.facts)
  if (!facts.success) return unavailable
  if (exceedsCeiling(query.actor.kind, facts.data)) return { outcome: 'refused', reason: 'ceiling_violation' }
  if (facts.data.status === 'inactive') return { outcome: 'refused', reason: 'inactive' }
  return { outcome: 'confirmed', facts: facts.data }
}

// An external actor and a service hold no administration and no power in any context, except that a
// service may inherit a rank.
function exceedsCeiling(
  kind: DelegatedActor['kind'],
  { affiliation, administration, contexts }: ActorFacts,
): boolean {
  const external = affiliation === 'external'
  if (!external && kind !== 'service') return false
  return (
    administration.global ||
    administration.scopes.length > 0 ||
    contexts.some(
      (context) =>
        context.create ||
        context.target_internal ||
        context.open_identified ||
        context.open_anonymous ||
        (external && context.inherited_rank !== 'none'),
    )
  )
}

// A group the actor may not discover carries only its reference and whether it is active; an
// unknown or deleted reference is hidden and inactive.
const hiddenGroup = z.strictObject({ ref: reference, discoverable: z.literal(false), active: z.boolean() })
const visibleGroup = z
  .strictObject({
    ref: reference,
    discoverable: z.literal(true),
    active: z.boolean(),
    label: z.string().min(1),
    kind: z.string().min(1),
    affiliation: z.enum(['internal', 'external']),
    // Whether it may become a new recipient in the context of the query. An inactive group never may.
    eligible: z.boolean(),
  })
  .refine(({ active, eligible }) => active || !eligible)
type GroupDescriptor = z.output<typeof hiddenGroup> | VisibleGroup
type VisibleGroup = z.output<typeof visibleGroup>
const describedAnswer = z.object({
  groups: z.array(z.discriminatedUnion('discoverable', [hiddenGroup, visibleGroup])),
})
const foundAnswer = z.object({ groups: z.array(visibleGroup), next_cursor: reference.nullable() })

export type Description = { outcome: 'described'; groups: GroupDescriptor[] } | Mismatch | Unavailable
export type SearchPage =
  { outcome: 'found'; groups: VisibleGroup[]; next: string | null } | Mismatch | Unavailable

// One descriptor for each requested reference, in request order. A missing, duplicate or extra
// descriptor makes the whole answer unavailable, so no grant can drop out of a partial answer.
export function describedGroups(
  query: DirectoryQuery,
  refs: readonly string[],
  answer: ProviderAnswer,
): Description {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = describedAnswer.safeParse(correlated.body)
  if (!body.success) return unavailable
  const byRef = new Map(body.data.groups.map((group) => [group.ref, group]))
  if (byRef.size !== body.data.groups.length || byRef.size !== refs.length) return unavailable
  const groups = refs.map((ref) => byRef.get(ref))
  return groups.every((group) => group !== undefined) ? { outcome: 'described', groups } : unavailable
}

// A search lists discoverable groups only: one hidden entry makes the page unavailable.
export function foundGroups(query: DirectoryQuery, limit: number, answer: ProviderAnswer): SearchPage {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = foundAnswer.safeParse(correlated.body)
  if (!body.success) return unavailable
  const { groups, next_cursor } = body.data
  if (groups.length > limit || new Set(groups.map((group) => group.ref)).size !== groups.length)
    return unavailable
  return { outcome: 'found', groups, next: next_cursor }
}
