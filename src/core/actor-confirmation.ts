import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { BoundActor, DelegatedActor } from './delegated-identity'
import { randomSecret } from './index'

// What a provider answer means for one operation (ADR-0002 §2–§4). The provider client sends the
// queries; this module alone decides what an answer establishes.
// An installation speaks exactly one contract version: the query fixes it, and an answer in any other
// version establishes nothing.
export type ContractVersion = '1' | '2' | '3'
// Versions 2 and 3 share everything but one field of each context: version 2 says whether the actor
// receives the internal level a document stores, version 3 the actor's own internal rank there.
export type ContextualVersion = Exclude<ContractVersion, '1'>
export type ActorQuery<V extends ContractVersion = '1'> = {
  contract_version: V
  instance: string
  operation_id: string
  actor: DelegatedActor
}
// A contextual group query concerns exactly one context; an answer about any other establishes nothing.
export type ContextualActorQuery = ActorQuery<ContextualVersion>
export type ContextualQuery = ContextualActorQuery & { context: string }
type DirectoryQuery = ActorQuery | ContextualQuery
// A timeout, transport or mutual-authentication failure, or an answer past the deadline, is `failure`.
export type ProviderAnswer = { status: number; body: unknown } | { failure: true }
export type Unavailable = { outcome: 'unavailable' }
export type Mismatch = { outcome: 'refused'; reason: 'identity_mismatch' }
export type Confirmation =
  | { outcome: 'confirmed'; facts: ActorFacts }
  | { outcome: 'refused'; reason: 'identity_mismatch' | 'inactive' | 'service_administration' }
  | Unavailable
export type ContextualConfirmation =
  | { outcome: 'confirmed'; facts: ContextualFacts }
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
const factsSchema = z.object({
  status: z.enum(['active', 'inactive']),
  affiliation: z.enum(['internal', 'external']),
  administration: z.object({ global: z.boolean(), scopes: z.array(reference) }),
  groups: z.array(reference),
  external_sharing: z.boolean(),
})
type ActorFacts = z.output<typeof factsSchema>

// Contract version 2 (docs/proposals/contextual-authority-v2 §5.1): each context the actor is attached
// to, with its own powers. Being listed is the attachment; no power implies another.
const maxContexts = 100
const contextShape = {
  ref: z.string().regex(/^[\x21-\x7e]{1,128}$/),
  kind: z.enum(['unit', 'aggregate']),
  create: z.boolean(),
  target_internal: z.boolean(),
  open_identified: z.boolean(),
  open_anonymous: z.boolean(),
}
const receivingContext = z.strictObject({ ...contextShape, receive_internal: z.boolean() })
// Listed with `none`, the actor is attached without any inherited access.
const inheritingContext = z.strictObject({
  ...contextShape,
  inherited_rank: z.enum(['none', 'reader', 'editor', 'manager']),
})
export type InheritedRank = z.output<typeof inheritingContext>['inherited_rank']
export type ContextFacts = z.output<typeof receivingContext> | z.output<typeof inheritingContext>
// The binary version 1 fact has no contextual meaning, so its presence invalidates the facts.
const contextualFacts = <T extends typeof receivingContext | typeof inheritingContext>(context: T) =>
  factsSchema.extend({
    external_sharing: z.never().optional(),
    contexts: z
      .array(context)
      .max(maxContexts)
      .refine((contexts) => new Set(contexts.map(({ ref }) => ref)).size === contexts.length),
  })
const contextualFactsSchemas = {
  '2': contextualFacts(receivingContext),
  '3': contextualFacts(inheritingContext),
}
export type ContextualFacts = Omit<ActorFacts, 'external_sharing'> & { contexts: ContextFacts[] }

export const unavailable: Unavailable = { outcome: 'unavailable' }
const mismatch: Mismatch = { outcome: 'refused', reason: 'identity_mismatch' }

export function actorQuery(bound: BoundActor): ActorQuery
export function actorQuery<V extends ContractVersion>(bound: BoundActor, version: V): ActorQuery<V>
export function actorQuery(
  { instance, actor }: BoundActor,
  version: ContractVersion = '1',
): ActorQuery<ContractVersion> {
  return { contract_version: version, instance, operation_id: `op-${randomSecret()}`, actor }
}

// Every answer, success or error, applies only when it echoes this exact operation and identity, and
// the context when the query has one.
// Only a correlated 403 `identity_mismatch` is definitive; anything else but a correlated 200 is
// unavailable.
export function correlate(
  query: ActorQuery<ContractVersion> & { context?: string },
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
    // Contextual: an error beside facts, groups or subjects contradicts itself, so it settles nothing.
    const contradicted = ['facts', 'groups', 'subjects'].some((answered) => answered in body.data)
    return query.contract_version !== '1' && contradicted ? unavailable : mismatch
  }
  if (answer.status !== 200 || body.data.error) return unavailable
  return { body: body.data }
}

export function confirmActor(query: ActorQuery, answer: ProviderAnswer): Confirmation {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const facts = factsSchema.safeParse(correlated.body.facts)
  if (!facts.success) return unavailable
  const { administration, status } = facts.data
  if (query.actor.kind === 'service' && (administration.global || administration.scopes.length))
    return { outcome: 'refused', reason: 'service_administration' }
  if (status === 'inactive') return { outcome: 'refused', reason: 'inactive' }
  return { outcome: 'confirmed', facts: facts.data }
}

// Contextual facts: a complete set, or nothing. A context missing from a valid set is a detachment; an
// invalid set proves nothing about any context.
export function confirmContextualActor(
  query: ContextualActorQuery,
  answer: ProviderAnswer,
): ContextualConfirmation {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const facts = contextualFactsSchemas[query.contract_version].safeParse(correlated.body.facts)
  if (!facts.success) return unavailable
  if (exceedsCeiling(query.actor.kind, facts.data)) return { outcome: 'refused', reason: 'ceiling_violation' }
  if (facts.data.status === 'inactive') return { outcome: 'refused', reason: 'inactive' }
  return { outcome: 'confirmed', facts: facts.data }
}

// An external actor and a service hold no administration and no power in any context, except that a
// service may receive the internal collection or inherit a rank.
function exceedsCeiling(
  kind: DelegatedActor['kind'],
  { affiliation, administration, contexts }: ContextualFacts,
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
        (external &&
          ('inherited_rank' in context ? context.inherited_rank !== 'none' : context.receive_internal)),
    )
  )
}

// A group the actor may not discover carries only its reference and whether it is active; an
// unknown or deleted reference is hidden and inactive.
const hiddenGroup = z.strictObject({ ref: reference, discoverable: z.literal(false), active: z.boolean() })
const visibleGroup = z.strictObject({
  ref: reference,
  discoverable: z.literal(true),
  active: z.boolean(),
  label: z.string().min(1),
  kind: z.string().min(1),
  affiliation: z.enum(['internal', 'external']),
})
// Contextual versions also say whether a visible group may become a new recipient in the context of the query. An
// inactive group never may.
const targetGroup = visibleGroup
  .extend({ eligible: z.boolean() })
  .refine(({ active, eligible }) => active || !eligible)
// `eligible` is present exactly in contextual versions: version 1 answers with it, and contextual answers
// without it, are unavailable.
export type GroupDescriptor = z.output<typeof hiddenGroup> | VisibleGroup
type VisibleGroup = z.output<typeof visibleGroup> & { eligible?: boolean }
const groupAnswers = (visible: typeof visibleGroup | typeof targetGroup) => ({
  described: z.object({ groups: z.array(z.discriminatedUnion('discoverable', [hiddenGroup, visible])) }),
  found: z.object({ groups: z.array(visible), next_cursor: reference.nullable() }),
})
const contextualGroups = groupAnswers(targetGroup)
const groupSchemas = { '1': groupAnswers(visibleGroup), '2': contextualGroups, '3': contextualGroups }

export type Description = { outcome: 'described'; groups: GroupDescriptor[] } | Mismatch | Unavailable
export type SearchPage =
  | { outcome: 'found'; groups: VisibleGroup[]; next: string | null }
  | Mismatch
  | Unavailable

// One descriptor for each requested reference, in request order. A missing, duplicate or extra
// descriptor makes the whole answer unavailable, so no grant can drop out of a partial answer.
export function describedGroups(
  query: DirectoryQuery,
  refs: readonly string[],
  answer: ProviderAnswer,
): Description {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = groupSchemas[query.contract_version].described.safeParse(correlated.body)
  if (!body.success) return unavailable
  const byRef = new Map(body.data.groups.map((group) => [group.ref, group]))
  if (byRef.size !== body.data.groups.length || byRef.size !== refs.length) return unavailable
  const groups = refs.map((ref) => byRef.get(ref))
  return groups.every((group) => group !== undefined) ? { outcome: 'described', groups } : unavailable
}

// The third query (ADR-0002 §3): people who may receive a document's ownership. The application alone
// decides that another person is an active internal human whom the actor may discover.
const recipientPage = z.object({
  recipients: z.array(z.strictObject({ subject: reference, label: z.string().min(1) })),
  next_cursor: reference.nullable(),
})
const recipientVerdict = z.object({
  recipient: z.strictObject({ subject: reference, eligible: z.boolean() }),
})

export type RecipientPage =
  | { outcome: 'found'; recipients: z.output<typeof recipientPage>['recipients']; next: string | null }
  | Mismatch
  | Unavailable
export type RecipientVerdict = { outcome: 'answered'; eligible: boolean } | Mismatch | Unavailable

export function foundRecipients(query: ActorQuery, limit: number, answer: ProviderAnswer): RecipientPage {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = recipientPage.safeParse(correlated.body)
  if (!body.success) return unavailable
  const { recipients, next_cursor } = body.data
  if (
    recipients.length > limit ||
    new Set(recipients.map(({ subject }) => subject)).size !== recipients.length
  )
    return unavailable
  return { outcome: 'found', recipients, next: next_cursor }
}

// A verdict about any other person than the one asked about confirms nothing.
export function confirmedRecipient(
  query: ActorQuery,
  subject: string,
  answer: ProviderAnswer,
): RecipientVerdict {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = recipientVerdict.safeParse(correlated.body)
  if (!body.success || body.data.recipient.subject !== subject) return unavailable
  return { outcome: 'answered', eligible: body.data.recipient.eligible }
}

// A search lists discoverable groups only: one hidden entry makes the page unavailable.
export function foundGroups(query: DirectoryQuery, limit: number, answer: ProviderAnswer): SearchPage {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = groupSchemas[query.contract_version].found.safeParse(correlated.body)
  if (!body.success) return unavailable
  const { groups, next_cursor } = body.data
  if (groups.length > limit || new Set(groups.map((group) => group.ref)).size !== groups.length)
    return unavailable
  return { outcome: 'found', groups, next: next_cursor }
}
