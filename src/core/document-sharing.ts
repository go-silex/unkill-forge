import type { Runtime } from '../config'
import type { InheritedRank } from './actor-confirmation'
import { contextFacts, type DelegatedProjection } from './actor-projection'
import type { Visibility } from './artefact-head'
import { type Openings, openingRefusalSql, openings } from './context-powers'
import { type ContextRefusal, type CreationOption, documentContext } from './creation-context'

// What a person is told about sharing a document in delegated mode, from the facts of the operation
// that reads it. Nothing here asks the application, authorizes a write or names a group.

export type DocumentSharing = {
  // `detached`: the document has a context, which this actor is not attached to and is not shown.
  attachment: 'attached' | 'detached' | 'none'
  context: CreationOption | null
  // Independent facts about the actor in that context: their own current rank there, which a document that
  // does not inherit access ignores (`inheritsAccess` of its details and audience), and
  // opening documents to it or to others, which gives no right on this one.
  inheritedRank: InheritedRank
  openings: Openings
}

export async function documentSharing(
  runtime: Runtime,
  actor: DelegatedProjection,
  id: string,
): Promise<DocumentSharing> {
  return sharingIn(actor, await documentContext(runtime, { id }))
}

// The same facts for a document whose stored context the operation already read.
export function sharingIn(actor: DelegatedProjection, stored: string | null): DocumentSharing {
  const facts = stored === null ? null : contextFacts(actor, stored)
  return {
    attachment: stored === null ? 'none' : facts ? 'attached' : 'detached',
    context: facts && { ref: facts.ref, kind: facts.kind },
    inheritedRank: facts?.inherited_rank ?? 'none',
    openings: openings(actor, stored),
  }
}

// The access that restoring a deleted document would bring back.
export type RestoredAccess = {
  visibility: Visibility
  // Whether the ranks of its context come back.
  inheritsAccess: boolean
  activeLinks: number
  // Short URLs that lead to one of those links, and so work again with it.
  shortLinks: number
  hasGroups: boolean
  // Why the restore would be refused whatever its groups are.
  refusal: ContextRefusal['reason'] | null
  // It has groups, and the actor could not bring back an active external one. A listing describes no group,
  // so it never says whether there is one: its stored affiliation may be that of a hidden group.
  groupsMayRefuse: boolean
}
type StoredAccess = Omit<RestoredAccess, 'inheritsAccess' | 'hasGroups' | 'groupsMayRefuse'> & {
  inherits: number
  groups: number
  context: string | null
}

// That access on the row `a`, as one SQL expression, so that a listing reads it with the deletion it lists.
// Its refusal is the rule of the restore itself, groups aside.
export function restoredAccessSql(actor: DelegatedProjection, bind: (value: unknown) => string) {
  const instance = bind(actor.delegated.instance)
  const refusal = openingRefusalSql(actor, { restore: true, inactive: 'all' }, bind) ?? 'NULL'
  return `json_object('visibility', a.visibility, 'inherits', a.inherits_access,
    'activeLinks', (SELECT count(*) FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL),
    'shortLinks', (SELECT count(*) FROM short_links l JOIN share_links s ON s.id = l.share_link_id
      WHERE s.artefact_id = a.id AND s.revoked_at IS NULL),
    'groups', (SELECT count(*) FROM artefact_grants WHERE artefact_id = a.id AND delegated_instance = `.concat(
    instance,
    `), 'context', CASE WHEN a.context_instance = `,
    instance,
    ` THEN a.context_ref END, 'refusal', `,
    refusal,
    ')',
  )
}

export function readRestoredAccess(actor: DelegatedProjection, stored: string): RestoredAccess {
  const { inherits, groups, context, ...access } = JSON.parse(stored) as StoredAccess
  const groupsMayRefuse = groups > 0 && !access.refusal && !openings(actor, context).identified
  return { ...access, inheritsAccess: !!inherits, hasGroups: groups > 0, groupsMayRefuse }
}
