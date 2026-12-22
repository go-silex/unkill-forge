import type { Confirmation, ContextFacts, ContextualConfirmation } from './actor-confirmation'
import { attribution } from './attribution'
import type { BoundActor } from './delegated-identity'
import type { Member } from './index'

// The actor every document decision of one operation sees (ADR-0002 §8). Standalone, it is the local
// member, whose status, role, affiliation and memberships the decision reads from D1 in its own
// statement. Delegated, the operation's confirmed facts replace them: `id` is the attribution
// reference that owner and author columns record, and no local members row, role, status, affiliation
// or membership takes part in the decision. Credential validity stays with the caller's local checks.
export type DelegatedProjection = {
  id: string
  delegated: {
    // Bound as one JSON parameter; group references are sorted and unique, so order and duplicates
    // in the provider answer never change a decision or the catalogue digest.
    facts: string
    // The instance of the facts, for writes scoped to it.
    instance: string
    // Whether the acting identity is a person in their own browser session, not an agent or a service.
    human: boolean
    // The acting identity: the instance and the actor, an agent with the human it represents. Unlike
    // `id`, it tells a human's own operations from each of their agents'.
    identity: string
    affiliation: 'internal' | 'external'
    admin: boolean
    // The actor's groups, and those they administer in the application, for the page that shows them
    // to the actor. Decisions read `facts`; a scope is never a right in Forge.
    groups: readonly string[]
    scopes: readonly string[]
    externalSharing: boolean
    // Creates the reference on first use; run first in a batch that writes `id`.
    ensure: D1PreparedStatement
  }
}
export type Actor = Member | DelegatedProjection

export function isDelegated(actor: Actor): actor is DelegatedProjection {
  return 'delegated' in actor
}

// Only a confirmed identity is projected; any other answer gives no actor and therefore no right.
export async function projectDelegatedActor(
  db: D1Database,
  bound: BoundActor,
  confirmation: Confirmation,
): Promise<DelegatedProjection | null> {
  const reference = await attribution(db, bound, confirmation)
  if (!reference || confirmation.outcome !== 'confirmed') return null
  const { affiliation, administration, groups, external_sharing } = confirmation.facts
  // A scope never implies a rank; confirmation already refuses any administration for a service.
  const admin = administration.global
  const memberships = [...new Set(groups)].sort()
  return {
    id: reference.memberId,
    delegated: {
      facts: JSON.stringify({
        instance: bound.instance,
        affiliation,
        admin,
        groups: memberships,
      }),
      instance: bound.instance,
      human: bound.actor.kind === 'human',
      identity: JSON.stringify([bound.instance, bound.actor]),
      affiliation,
      admin,
      groups: memberships,
      scopes: [...new Set(administration.scopes)].sort(),
      externalSharing: external_sharing,
      ensure: reference.ensure,
    },
  }
}

// The confirmed contract version 2 facts of one operation (docs/proposals/contextual-authority-v2 §4).
// Not an `Actor`: the version 1 document rules read one affiliation for every document, which would lend
// the powers of one context to the documents of another.
export type ContextualProjection = {
  // The attribution reference, instance and acting identity, as in `DelegatedProjection`.
  id: string
  instance: string
  identity: string
  ensure: D1PreparedStatement
  affiliation: 'internal' | 'external'
  admin: boolean
  // Sorted and unique, so the order of the provider answer never changes a decision.
  groups: readonly string[]
  // Every context the actor is attached to, sorted by reference, including those without any power.
  contexts: readonly ContextFacts[]
}

export async function projectContextualActor(
  db: D1Database,
  bound: BoundActor,
  confirmation: ContextualConfirmation,
): Promise<ContextualProjection | null> {
  const reference = await attribution(db, bound, confirmation)
  if (!reference || confirmation.outcome !== 'confirmed') return null
  const { affiliation, administration, groups, contexts } = confirmation.facts
  return {
    id: reference.memberId,
    instance: bound.instance,
    identity: JSON.stringify([bound.instance, bound.actor]),
    ensure: reference.ensure,
    affiliation,
    admin: administration.global,
    groups: [...new Set(groups)].sort(),
    contexts: contexts.toSorted((a, b) => (a.ref < b.ref ? -1 : 1)),
  }
}

// The facts of exactly one context, or `null` when the actor is not attached to it. Nothing stands in for
// a missing context: not another context, a group, a scope or global administration.
export function contextFacts({ contexts }: ContextualProjection, ref: string): ContextFacts | null {
  return contexts.find((context) => context.ref === ref) ?? null
}

// The bound value of the facts parameter in delegated SQL, or `undefined` for standalone SQL.
export function actorFacts(actor: Actor): string | undefined {
  return isDelegated(actor) ? actor.delegated.facts : undefined
}

// One effective capability to open external access (ADR-0003). Standalone: active internal
// membership of the designated active internal group, read in the caller's statement; a missing
// (NULL) or archived group enables nobody. Delegated: the `external_sharing` fact alone. It implies
// no document right; the setting and the routes it guards belong to their callers. Like the facts
// parameter, `member` and `designatedGroup` are bound only for standalone SQL: the delegated value is
// a constant read from this operation's facts.
export function externalSharingSql(actor: Actor, member: string, designatedGroup: string): string {
  if (isDelegated(actor)) return actor.delegated.externalSharing ? '1' : '0'
  return `EXISTS (SELECT 1 FROM members sharing_member
    JOIN group_members sharing_gm ON sharing_gm.member_id = sharing_member.id
    JOIN groups sharing_group ON sharing_group.id = sharing_gm.group_id
    WHERE sharing_member.id = ${member} AND sharing_member.status = 'active'
      AND sharing_member.affiliation = 'internal' AND sharing_group.id = ${designatedGroup}
      AND sharing_group.status = 'active' AND sharing_group.affiliation = 'internal')`
}
