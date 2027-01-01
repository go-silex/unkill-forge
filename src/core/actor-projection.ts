import type { Confirmation, ContextFacts, InheritedRank } from './actor-confirmation'
import { attribution } from './attribution'
import type { BoundActor } from './delegated-identity'
import type { Member } from './index'

// The actor every document decision of one operation sees (ADR-0002 §8). Standalone, it is the local
// member, whose status, role, affiliation and memberships the decision reads from D1 in its own
// statement. Delegated, the operation's confirmed facts replace them: `id` is the attribution
// reference that owner and author columns record, and no local members row, role, status, affiliation
// or membership takes part in the decision. Credential validity stays with the caller's local checks.
type Projected = {
  // Bound as one JSON parameter; references are sorted and unique, so order and duplicates in the
  // provider answer never change a decision or the catalogue digest. It also lists
  // the contexts whose documents the actor can own (`owns`), and those where they inherit each rank (`inherits`).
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
  // Creates the reference on first use; run first in a batch that writes `id`.
  ensure: D1PreparedStatement
}
// `contexts`: every context the actor is attached to, sorted by reference, including those without any power.
// `service`: a service never opens a new route, whatever its rank.
export type DelegatedProjection = {
  id: string
  delegated: Projected & { contexts: readonly ContextFacts[]; service: boolean }
}
export type Actor = Member | DelegatedProjection

export function isDelegated(actor: Actor): actor is DelegatedProjection {
  return 'delegated' in actor
}

// The confirmed facts of one operation; any other answer gives no actor and therefore no right. Only the
// people of a context can own its documents, themselves or through an agent, whatever their powers or rank
// there; collective access is each person's own rank, a fact of its own.
export async function projectDelegatedActor(
  db: D1Database,
  bound: BoundActor,
  confirmation: Confirmation,
): Promise<DelegatedProjection | null> {
  const reference = await attribution(db, bound, confirmation)
  if (!reference || confirmation.outcome !== 'confirmed') return null
  const { affiliation, administration, groups: named, contexts: listed } = confirmation.facts
  const { instance, actor } = bound
  const contexts = listed.toSorted((a, b) => (a.ref < b.ref ? -1 : 1))
  const service = actor.kind === 'service'
  const at = (rank: InheritedRank) =>
    contexts.filter(({ inherited_rank }) => inherited_rank === rank).map(({ ref }) => ref)
  // A scope never implies a rank; confirmation already refuses any administration for a service.
  const admin = administration.global
  const groups = [...new Set(named)].sort()
  return {
    id: reference.memberId,
    delegated: {
      facts: JSON.stringify({
        instance,
        affiliation,
        admin,
        groups,
        owns: affiliation === 'internal' && !service ? contexts.map(({ ref }) => ref) : [],
        inherits: { reader: at('reader'), editor: at('editor'), manager: at('manager') },
      }),
      instance,
      human: actor.kind === 'human',
      identity: JSON.stringify([instance, actor]),
      affiliation,
      admin,
      groups,
      scopes: [...new Set(administration.scopes)].sort(),
      ensure: reference.ensure,
      contexts,
      service,
    },
  }
}

// The facts of exactly one context, or `null` when the actor is not attached to it. Nothing stands in for
// a missing context: not another context, a group, a scope or global administration.
export function contextFacts({ delegated }: DelegatedProjection, ref: string): ContextFacts | null {
  return delegated.contexts.find((context) => context.ref === ref) ?? null
}

// The bound value of the facts parameter in delegated SQL, or `undefined` for standalone SQL.
export function actorFacts(actor: Actor): string | undefined {
  return isDelegated(actor) ? actor.delegated.facts : undefined
}

// The facts of an external person whose only group is this one, attached to no context.
export const clientFacts = ({ delegated: { instance } }: DelegatedProjection, group: string) =>
  JSON.stringify({
    instance,
    affiliation: 'external',
    admin: false,
    groups: [group],
    owns: [],
    inherits: { reader: [], editor: [], manager: [] },
  })

// The standalone capability to open external access (ADR-0003): active internal membership of the
// designated active internal group, read in the caller's statement; a missing (NULL) or archived group
// enables nobody. It implies no document right; the setting and the routes it guards belong to their
// callers.
export function externalSharingSql(member: string, designatedGroup: string): string {
  return `EXISTS (SELECT 1 FROM members sharing_member
    JOIN group_members sharing_gm ON sharing_gm.member_id = sharing_member.id
    JOIN groups sharing_group ON sharing_group.id = sharing_gm.group_id
    WHERE sharing_member.id = ${member} AND sharing_member.status = 'active'
      AND sharing_member.affiliation = 'internal' AND sharing_group.id = ${designatedGroup}
      AND sharing_group.status = 'active' AND sharing_group.affiliation = 'internal')`
}
