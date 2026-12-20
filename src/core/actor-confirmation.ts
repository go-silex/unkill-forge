import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { BoundActor, DelegatedActor } from './delegated-identity'
import { randomSecret } from './index'

// The provider's answer about one bound identity (ADR-0002 §2, §4). The lookup itself belongs to
// the provider client; this module only says what an answer means.
export type ActorQuery = {
  contract_version: '1'
  instance: string
  operation_id: string
  actor: DelegatedActor
}
// A timeout, transport or mutual-authentication failure, or an answer past the deadline, is `failure`.
export type ProviderAnswer = { status: number; body: unknown } | { failure: true }
export type Confirmation =
  | { outcome: 'confirmed'; facts: ActorFacts }
  | { outcome: 'refused'; reason: 'identity_mismatch' | 'inactive' | 'service_administration' }
  | { outcome: 'unavailable' }

const reference = z.string().min(1)
const human = z.strictObject({ kind: z.literal('human'), subject: reference })
const actor = z.discriminatedUnion('kind', [
  human,
  z.strictObject({ kind: z.literal('agent'), subject: reference, represents: human }),
  z.strictObject({ kind: z.literal('service'), subject: reference }),
])
const echo = z.object({
  contract_version: z.literal('1'),
  instance: z.string(),
  operation_id: z.string(),
  actor,
  facts: z.unknown().optional(),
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

export function actorQuery({ instance, actor }: BoundActor): ActorQuery {
  return { contract_version: '1', instance, operation_id: `op-${randomSecret()}`, actor }
}

export function confirmActor(query: ActorQuery, answer: ProviderAnswer): Confirmation {
  const unavailable = { outcome: 'unavailable' } as const
  if ('failure' in answer) return unavailable
  const body = echo.safeParse(answer.body)
  // An answer that does not echo this exact operation and identity applies to nothing.
  if (
    !body.success ||
    body.data.instance !== query.instance ||
    body.data.operation_id !== query.operation_id ||
    !isDeepStrictEqual(body.data.actor, query.actor)
  )
    return unavailable
  if (answer.status === 403)
    return body.data.error?.class === 'identity_mismatch'
      ? { outcome: 'refused', reason: 'identity_mismatch' }
      : unavailable
  const facts = factsSchema.safeParse(body.data.facts)
  if (answer.status !== 200 || body.data.error || !facts.success) return unavailable
  const { administration, status } = facts.data
  if (query.actor.kind === 'service' && (administration.global || administration.scopes.length))
    return { outcome: 'refused', reason: 'service_administration' }
  if (status === 'inactive') return { outcome: 'refused', reason: 'inactive' }
  return { outcome: 'confirmed', facts: facts.data }
}
