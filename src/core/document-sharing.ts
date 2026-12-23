import type { Runtime } from '../config'
import { type ContextualProjection, contextFacts } from './actor-projection'
import type { InternalAccess } from './artefact-access'
import type { Visibility } from './artefact-head'
import { type Openings, openings } from './contextual-opening'
import { ContextRefusal, type CreationOption, documentContext } from './creation-context'
import { requireExternalOpening } from './external-sharing'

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

type DeletedAudience = {
  id: string
  visibility: Visibility
  internalAccess: InternalAccess
  activeLinks: number
  // Short URLs that lead to one of those links, and so work again with it.
  shortLinks: number
  hasGroups: number
}
export type RestoredAccess = Omit<DeletedAudience, 'hasGroups'> & {
  hasGroups: boolean
  // Why the restore would be refused if every external group it brings back is active: a listing asks the
  // application nothing, and a restore, which does, counts only the active ones.
  refusal: ContextRefusal['reason'] | null
}

// The access that restoring each of these deleted documents would bring back, for the administrator who
// already lists them. The refusal is the decision of the restore itself.
export async function restoredAccess(
  { env: { DB: db }, config }: Runtime,
  actor: ContextualProjection,
  ids: string[],
): Promise<Map<string, RestoredAccess>> {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.visibility, a.internal_access AS internalAccess,
      (SELECT count(*) FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL) AS activeLinks,
      (SELECT count(*) FROM short_links l JOIN share_links s ON s.id = l.share_link_id
        WHERE s.artefact_id = a.id AND s.revoked_at IS NULL) AS shortLinks,
      EXISTS (SELECT 1 FROM artefact_grants WHERE artefact_id = a.id AND delegated_instance = ?2) AS hasGroups
      FROM artefacts a WHERE a.id IN (SELECT value FROM json_each(?1)) AND a.deleted_at IS NOT NULL`,
    )
    .bind(JSON.stringify(ids), actor.delegated.instance)
    .all<DeletedAudience>()
  const rows = results.map(async (row): Promise<[string, RestoredAccess]> => {
    const refusal = await requireExternalOpening(db, config, actor, row.id, { restore: true }).then(
      () => null,
      (error: unknown) => {
        if (error instanceof ContextRefusal) return error.reason
        throw error
      },
    )
    return [row.id, { ...row, hasGroups: !!row.hasGroups, refusal }]
  })
  return new Map(await Promise.all(rows))
}
