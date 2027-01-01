import type { Runtime } from '../config'
import { type Actor, isDelegated } from './actor-projection'
import { requireMember } from './artefact-access'
import { guardedActor } from './artefact-head'
import { type ArtefactDetails, getArtefactDetails } from './artefact-queries'
import { prepareDelegatedGrants } from './delegated-grants'
import { openableArtefacts } from './external-sharing'
import {
  type ChosenDocument,
  localGroup,
  openRecipient,
  type Refused,
  RefusedShare,
  type ReviewedDocument,
  refused,
} from './group-share-recipient'
import type { OperationContext } from './operation'

// Opens several documents to one external group, as one decision of the audience owner for each:
// `setAudience` or `setDelegatedAudience`. Nothing here decides access, and no document waits for another.

export type ShareReview = ChosenDocument & { document: ArtefactDetails | null } & (
    | { status: 'ready'; reviewed: ReviewedDocument }
    | { status: 'already' }
    | Refused
  )
export type ShareResult = ChosenDocument & { title: string | null } & (
    | { status: 'shared' | 'already' }
    | Refused
  )

// The folder the documents are chosen in, by its tag, and the group it is meant for: a local ID or the
// application's reference.
export type FolderClient = { tag: string; group: string }

// A document the folder still lists. The caller reads the version with it, and the write holds it: a document
// that leaves the folder in between is refused as changed.
async function listed(
  runtime: Runtime,
  { actor }: OperationContext,
  { tag }: FolderClient,
  { id, slug }: ChosenDocument,
) {
  const document = await getArtefactDetails(runtime, actor, slug)
  if (document.id !== id) throw new RefusedShare('changed')
  if (!document.tags.includes(tag) || document.archivedAt !== undefined) throw new RefusedShare('moved')
  return document
}

// The group as a choice of documents shows it, and those the actor may open to it now: as their Manager, with
// the power to open. Null when a local group no longer receives access. Delegated, only the review names it.
export async function shareableDocuments(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  group: string,
  ids: string[],
) {
  requireMember(actor, 'internal')
  const local = isDelegated(actor) ? null : await localGroup(db, group)
  if (!isDelegated(actor) && !local) return null
  const { rank, values } = guardedActor(actor, 'a', 2)
  const { results } = await db
    .prepare(
      'SELECT a.id FROM artefacts a WHERE a.id IN (SELECT value FROM json_each(?1)) AND a.deleted_at IS NULL AND '.concat(
        rank,
        ' = 3',
      ),
    )
    .bind(JSON.stringify(ids), ...values)
    .all<{ id: string }>()
  const added = { affiliation: 'external', access: 'reader' } as const
  const opening = isDelegated(actor)
    ? {
        delegatedGroups: {
          instance: actor.delegated.instance,
          writes: prepareDelegatedGrants([{ reference: group, ...added }]),
        },
      }
    : { localGroups: JSON.stringify([{ group: local?.slug, access: 'reader' }]) }
  const managed = results.map(({ id }) => id)
  return {
    name: local?.name ?? null,
    shareable: new Set(await openableArtefacts(db, config, actor, managed, opening)),
  }
}

// What sharing would do to each document now, without writing anything.
export async function reviewGroupShare(
  runtime: Runtime,
  operation: OperationContext,
  client: FolderClient,
  documents: ChosenDocument[],
) {
  const { name, standing } = await openRecipient(runtime, operation, client.group, documents)
  const reviews: ShareReview[] = []
  for (const { id, slug } of documents) {
    let document: ArtefactDetails | null = null
    try {
      document = await listed(runtime, operation, client, { id, slug })
      if (document.access !== 'manager') throw new RefusedShare('not_allowed')
      const ready = await standing(document)
      // The version read before the grants: a change in between refuses the confirmation.
      const { updatedAt } = document
      reviews.push(
        ready
          ? { id, slug, document, status: 'ready', reviewed: { id, slug, updatedAt, grants: ready.grants } }
          : { id, slug, document, status: 'already' },
      )
    } catch (error) {
      reviews.push({ id, slug, document, ...refused(error) })
    }
  }
  return { name, reviews }
}

// Each document of the review: shared as it was reviewed, or refused alone. One the review showed as already
// shared or refused comes without a version, and is never written.
export async function shareWithGroup(
  runtime: Runtime,
  operation: OperationContext,
  client: FolderClient,
  documents: (ReviewedDocument | ChosenDocument)[],
) {
  const { name, standing } = await openRecipient(runtime, operation, client.group, documents)
  const results: ShareResult[] = []
  for (const chosen of documents) {
    const { id, slug } = chosen
    let title: string | null = null
    try {
      const document = await listed(runtime, operation, client, chosen)
      title = document.title
      if (document.access !== 'manager') throw new RefusedShare('not_allowed')
      const ready = await standing(document)
      if (ready && !('grants' in chosen)) throw new RefusedShare('changed')
      const changed = ready && 'grants' in chosen && (await ready.share(chosen)).changed
      results.push({ id, slug, title, status: changed ? 'shared' : 'already' })
    } catch (error) {
      results.push({ id, slug, title, ...refused(error) })
    }
  }
  return { name, results }
}
