import type { SearchPage } from './actor-confirmation'
import { type ContextualProjection, isContextual } from './actor-projection'
import { requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { recipientRefusal } from './contextual-opening'
import { ContextRefusal } from './creation-context'
import { readState } from './delegated-audience-state'
import type { ShownGroup } from './delegated-audience-view'
import { AuthorityUnavailable, type OperationContext } from './operation'
import type { GroupQuery } from './provider-client'

// The one use of an operation's single group or recipient query (ADR-0002 §3). An answer that cannot
// be used refuses the operation as a whole; no partial answer is shown.
export function usable<T extends { outcome: string }>(answer: T) {
  if (answer.outcome === 'unavailable') throw new AuthorityUnavailable()
  if (answer.outcome === 'refused') throw new ArtefactError('forbidden', 'This identity has no access')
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

// The same page under contract version 2, in the context of the operation. A group this actor may see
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
  if (!isContextual(actor) || !query) throw new Error('A search by document requires contract version 2')
  const { id, context } = await readState(db, actor, slug, expectedId)
  if (context === null) throw new ContextRefusal('unbound_context')
  const { groups, nextCursor } = await discoverTargets({ actor, groups: query }, text, cursor)
  // The search took time: only who is still a Manager of this document sees what it found.
  await readState(db, actor, slug, id)
  return {
    artefactId: id,
    groups: groups.map(({ eligible, ...group }) => {
      const { reference: ref, ...shown } = group
      const reason = recipientRefusal(actor, context, { ref, ...shown, discoverable: true, eligible })
      return { ...group, addable: reason === null, ...(reason && { reason }) }
    }),
    nextCursor,
  }
}
