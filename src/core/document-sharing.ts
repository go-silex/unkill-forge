import type { Runtime } from '../config'
import { type ContextualProjection, contextFacts } from './actor-projection'
import type { InternalAccess } from './artefact-access'
import type { Visibility } from './artefact-head'
import { contextualRefusalSql, type Openings, openings } from './contextual-opening'
import { type ContextRefusal, type CreationOption, documentContext } from './creation-context'

// What a person is told about sharing a document under contract version 2, from the facts of the operation
// that reads it. Nothing here asks the application, authorizes a write or names a group.

export type DocumentSharing = {
  // `detached`: the document has a context, which this actor is not attached to and is not shown.
  attachment: 'attached' | 'detached' | 'none'
  context: CreationOption | null
  // Two independent facts about the actor in that context: receiving its internal documents, and opening
  // documents to it or to others. Neither gives any right on this document.
  receivesInternal: boolean
  openings: Openings
}

export async function documentSharing(
  runtime: Runtime,
  actor: ContextualProjection,
  id: string,
): Promise<DocumentSharing> {
  return sharingIn(actor, await documentContext(runtime, { id }))
}

// The same facts for a document whose stored context the operation already read.
export function sharingIn(actor: ContextualProjection, stored: string | null): DocumentSharing {
  const facts = stored === null ? null : contextFacts(actor, stored)
  return {
    attachment: stored === null ? 'none' : facts ? 'attached' : 'detached',
    context: facts && { ref: facts.ref, kind: facts.kind },
    receivesInternal: facts?.receive_internal ?? false,
    openings: openings(actor, stored),
  }
}

// The access that restoring a deleted document would bring back.
export type RestoredAccess = {
  visibility: Visibility
  internalAccess: InternalAccess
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
type StoredAccess = Omit<RestoredAccess, 'hasGroups' | 'groupsMayRefuse'> & {
  groups: number
  context: string | null
}

// That access on the row `a`, as one SQL expression, so that a listing reads it with the deletion it lists.
// Its refusal is the rule of the restore itself, groups aside.
export function restoredAccessSql(actor: ContextualProjection, bind: (value: unknown) => string) {
  const instance = bind(actor.delegated.instance)
  const refusal = contextualRefusalSql(actor, { restore: true, inactive: 'all' }, bind) ?? 'NULL'
  return `json_object('visibility', a.visibility, 'internalAccess', a.internal_access,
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

export function readRestoredAccess(actor: ContextualProjection, stored: string): RestoredAccess {
  const { groups, context, ...access } = JSON.parse(stored) as StoredAccess
  const groupsMayRefuse = groups > 0 && !access.refusal && !openings(actor, context).identified
  return { ...access, hasGroups: groups > 0, groupsMayRefuse }
}
