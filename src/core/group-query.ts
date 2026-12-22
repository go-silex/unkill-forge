import { requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { AuthorityUnavailable, type OperationContext } from './operation'
import type { GroupQuery } from './provider-client'

// The one use of an operation's single group query (ADR-0002 §3): a description or a search, never
// both. An answer that cannot be used refuses the operation as a whole; no partial answer is shown.
function usable<T extends { outcome: string }>(answer: T) {
  if (answer.outcome === 'unavailable') throw new AuthorityUnavailable()
  if (answer.outcome === 'refused') throw new ArtefactError('forbidden', 'This identity has no access')
  return answer as Exclude<T, { outcome: 'unavailable' | 'refused' }>
}

// One descriptor for each reference, in request order.
export async function describeGroups(query: Pick<GroupQuery, 'describe'> | null, refs: readonly string[]) {
  if (!query) throw new Error('A delegated operation has its group query')
  return usable(await query.describe(refs)).groups
}

// One page of the groups the application lets this actor discover, active or not. Discovery confers
// nothing: choosing a group still goes through the audience decision, which describes it again.
export async function discoverGroups({ actor, groups: query }: OperationContext, text = '', cursor?: string) {
  requireMember(actor, 'internal')
  if (!query) throw new Error('A delegated operation has its group query')
  const { groups, next } = usable(await query.search(text, cursor))
  return {
    groups: groups.map(({ ref, label, kind, affiliation, active }) => ({
      reference: ref,
      label,
      kind,
      affiliation,
      active,
    })),
    nextCursor: next ?? undefined,
  }
}
