import type { SearchPage } from './actor-confirmation'
import { type ContextualProjection, type DelegatedProjection, isContextual } from './actor-projection'
import { requireMember } from './artefact-access'
import { ArtefactError, IdentityRefusal } from './artefact-error'
import { recipientRefusal } from './contextual-opening'
import { ContextRefusal } from './creation-context'
import { readState, releaseToManager } from './delegated-audience-state'
import type { ShownGroup } from './delegated-audience-view'
import { AuthorityUnavailable, type OperationContext } from './operation'
import type { GroupQuery } from './provider-client'

// The one use of an operation's single group or recipient query (ADR-0002 §3). An answer that cannot
// be used refuses the operation as a whole; no partial answer is shown.
export function usable<T extends { outcome: string }>(answer: T) {
  if (answer.outcome === 'unavailable') throw new AuthorityUnavailable()
  if (answer.outcome === 'refused') throw new IdentityRefusal('This identity has no access')
  return answer as Exclude<T, { outcome: 'unavailable' | 'refused' }>
}

// One descriptor for each reference, in request order.
export async function describeGroups(query: Pick<GroupQuery, 'describe'> | null, refs: readonly string[]) {
  if (!query) throw new Error('A delegated operation has its group query')
  return usable(await query.describe(refs)).groups
}

// The descriptor of each reference, asked in one description, or without a query when there is none.
export async function describeByReference(query: Pick<GroupQuery, 'describe'> | null, refs: string[]) {
  const groups = refs.length ? await describeGroups(query, refs) : []
  return new Map(groups.map((group) => [group.ref, group]))
}

// The same for a change of the audience of an existing document to `named`. A new group for a service was
// already refused before this call: here, a hidden group that holds a grant gets that same refusal, which
// must not tell it from one that holds none. During an outage nothing tells a hidden grant from a visible
// one, so a service that names a group gets it too. The operation still records the outage.
export async function describeForChange(
  actor: DelegatedProjection,
  query: Pick<GroupQuery, 'describe'> | null,
  refs: string[],
  named: readonly { reference: string }[] = [],
) {
  const service = isContextual(actor) && actor.delegated.service && named.length > 0
  const described = await describeByReference(query, refs).catch((error: unknown) => {
    if (service && error instanceof AuthorityUnavailable) throw new ContextRefusal('ceiling_route')
    throw error
  })
  if (service && named.some(({ reference }) => !described.get(reference)?.discoverable))
    throw new ContextRefusal('ceiling_route')
  return described
}

// One page of the groups the application lets this actor discover, active or not. Discovery confers
// nothing: choosing a group still goes through the audience decision, which describes it again.
export async function discoverGroups({ actor, groups: query }: OperationContext, text = '', cursor?: string) {
  requireMember(actor, 'internal')
  // A version 2 search needs the context of a document or a creation (`discoverTargets`).
  if (isContextual(actor)) throw new ArtefactError('forbidden', 'Group search needs a context')
  if (!query) throw new Error('A delegated operation has its group query')
  const { groups, next } = usable(await query.search(text, cursor))
  return { groups: groups.map(listed), nextCursor: next ?? undefined }
}

type Found = Extract<SearchPage, { outcome: 'found' }>['groups'][number]
export type ListedGroup = ShownGroup & { active: boolean }
const listed = ({ ref, label, kind, affiliation, active }: Found): ListedGroup => ({
  reference: ref,
  label,
  kind,
  affiliation,
  active,
})

// The same page under a contextual contract, in the context of the operation. A group this actor may see
// but not add there is listed with `eligible: false`; one hidden from this actor is not listed at all.
export async function discoverTargets(
  { actor, groups: query }: { actor: ContextualProjection; groups: Pick<GroupQuery, 'search'> },
  text = '',
  cursor?: string,
) {
  requireMember(actor, 'internal')
  const { groups, next } = usable(await query.search(text, cursor))
  return {
    groups: groups.map((group) => ({ ...listed(group), eligible: group.eligible === true })),
    nextCursor: next ?? undefined,
  }
}

// The same page for a document whose recipients this Manager chooses, with why they cannot add a group they
// may see. Searching is no administration of the groups, and choosing one still goes through the audience
// decision.
export async function discoverRecipients(
  db: D1Database,
  { actor, groups: query }: OperationContext,
  slug: string,
  expectedId: string,
  text?: string,
  cursor?: string,
) {
  if (!isContextual(actor) || !query) throw new Error('A search by document requires a contextual contract')
  const { id, context } = await readState(db, actor, slug, expectedId)
  return releaseToManager(db, actor, { slug, id }, async () => {
    if (context === null) throw new ContextRefusal('unbound_context')
    const { groups, nextCursor } = await discoverTargets({ actor, groups: query }, text, cursor)
    return {
      artefactId: id,
      groups: groups.map(({ eligible, ...group }) => {
        const { reference: ref, ...shown } = group
        const reason = recipientRefusal(actor, context, { ref, ...shown, discoverable: true, eligible })
        return { ...group, addable: reason === null, ...(reason && { reason }) }
      }),
      nextCursor,
    }
  })
}
