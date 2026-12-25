import type {
  Confirmation,
  ContextFacts,
  ContextualConfirmation,
  ContextualVersion,
  ContractVersion,
} from './actor-confirmation'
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
  // provider answer never change a decision or the catalogue digest. Under a contextual version it also
  // lists the contexts whose documents the actor can own (`owns`), and those they receive internally
  // (`receives`, version 2) or where they inherit each rank (`inherits`, version 3).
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
type Legacy = Projected & { version: '1'; externalSharing: boolean }
// Contract versions 2 (docs/proposals/contextual-authority-v2 §4) and 3: every context the actor is attached to,
// sorted by reference, including those without any power.
// A service never opens a new route, whatever its rank.
type Contextual = Projected & {
  version: ContextualVersion
  contexts: readonly ContextFacts[]
  service: boolean
}
export type DelegatedProjection = { id: string; delegated: Legacy | Contextual }
export type ContextualProjection = { id: string; delegated: Contextual }
export type Actor = Member | DelegatedProjection

export function isDelegated(actor: Actor): actor is DelegatedProjection {
  return 'delegated' in actor
}

export function isContextual(actor: Actor): actor is ContextualProjection {
  return isDelegated(actor) && actor.delegated.version !== '1'
}

// Contract version 3: collective access is each person's own rank in the document's context, never a level
// that the document stores.
export function inheritsRank(actor: Actor): boolean {
  return isDelegated(actor) && actor.delegated.version === '3'
}

type Collective = { receives: string[] } | { inherits: Record<'reader' | 'editor' | 'manager', string[]> }

// What gives the actor collective access to the documents of each context, under the version of the facts.
function collective(version: ContextualVersion, contexts: ContextFacts[]): Collective {
  const where = (holds: (context: ContextFacts) => boolean) => contexts.filter(holds).map(({ ref }) => ref)
  if (version === '2')
    return { receives: where((held) => 'receive_internal' in held && held.receive_internal) }
  const at = (rank: string) => where((held) => 'inherited_rank' in held && held.inherited_rank === rank)
  return { inherits: { reader: at('reader'), editor: at('editor'), manager: at('manager') } }
}

type ConfirmedFacts = {
  affiliation: 'internal' | 'external'
  administration: { global: boolean; scopes: string[] }
  groups: string[]
}
function project<V extends ContractVersion>(
  version: V,
  { instance, actor }: BoundActor,
  ensure: D1PreparedStatement,
  { affiliation, administration, groups: named }: ConfirmedFacts,
  contexts: ({ owns: string[] } & Collective) | undefined,
) {
  // A scope never implies a rank; confirmation already refuses any administration for a service.
  const admin = administration.global
  const groups = [...new Set(named)].sort()
  return {
    version,
    facts: JSON.stringify({ instance, affiliation, admin, groups, ...contexts }),
    instance,
    human: actor.kind === 'human',
    identity: JSON.stringify([instance, actor]),
    affiliation,
    admin,
    groups,
    scopes: [...new Set(administration.scopes)].sort(),
    ensure,
  }
}

// Only a confirmed identity is projected; any other answer gives no actor and therefore no right.
export async function projectDelegatedActor(
  db: D1Database,
  bound: BoundActor,
  confirmation: Confirmation,
): Promise<DelegatedProjection | null> {
  const reference = await attribution(db, bound, confirmation)
  if (!reference || confirmation.outcome !== 'confirmed') return null
  const { facts } = confirmation
  return {
    id: reference.memberId,
    delegated: {
      ...project('1', bound, reference.ensure, facts, undefined),
      externalSharing: facts.external_sharing,
    },
  }
}

// The confirmed contextual facts of one operation (docs/proposals/contextual-authority-v2 §6.2).
// Only the people of a context can own its documents, themselves or through an agent, whatever their
// powers or rank there; collective access is a fact of its own.
export async function projectContextualActor(
  db: D1Database,
  bound: BoundActor,
  confirmation: ContextualConfirmation,
  version: ContextualVersion,
): Promise<ContextualProjection | null> {
  const reference = await attribution(db, bound, confirmation)
  if (!reference || confirmation.outcome !== 'confirmed') return null
  const { facts } = confirmation
  const contexts = facts.contexts.toSorted((a, b) => (a.ref < b.ref ? -1 : 1))
  const owner = facts.affiliation === 'internal' && bound.actor.kind !== 'service'
  return {
    id: reference.memberId,
    delegated: {
      ...project(version, bound, reference.ensure, facts, {
        owns: owner ? contexts.map(({ ref }) => ref) : [],
        ...collective(version, contexts),
      }),
      contexts,
      service: bound.actor.kind === 'service',
    },
  }
}

// The facts of exactly one context, or `null` when the actor is not attached to it. Nothing stands in for
// a missing context: not another context, a group, a scope or global administration.
export function contextFacts({ delegated }: ContextualProjection, ref: string): ContextFacts | null {
  return delegated.contexts.find((context) => context.ref === ref) ?? null
}

export function opensExternally({ delegated }: DelegatedProjection): boolean {
  return delegated.version === '1' && delegated.externalSharing
}

// The bound value of the facts parameter in delegated SQL, or `undefined` for standalone SQL.
export function actorFacts(actor: Actor): string | undefined {
  return isDelegated(actor) ? actor.delegated.facts : undefined
}

// One effective capability to open external access (ADR-0003). Standalone: active internal
// membership of the designated active internal group, read in the caller's statement; a missing
// (NULL) or archived group enables nobody. Delegated: the `external_sharing` fact alone, which contextual
// versions do not have. It implies
// no document right; the setting and the routes it guards belong to their callers. Like the facts
// parameter, `member` and `designatedGroup` are bound only for standalone SQL: the delegated value is
// a constant read from this operation's facts.
export function externalSharingSql(actor: Actor, member: string, designatedGroup: string): string {
  if (isDelegated(actor)) return opensExternally(actor) ? '1' : '0'
  return `EXISTS (SELECT 1 FROM members sharing_member
    JOIN group_members sharing_gm ON sharing_gm.member_id = sharing_member.id
    JOIN groups sharing_group ON sharing_group.id = sharing_gm.group_id
    WHERE sharing_member.id = ${member} AND sharing_member.status = 'active'
      AND sharing_member.affiliation = 'internal' AND sharing_group.id = ${designatedGroup}
      AND sharing_group.status = 'active' AND sharing_group.affiliation = 'internal')`
}
