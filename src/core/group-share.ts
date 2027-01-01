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

async function managed(runtime: Runtime, { actor }: OperationContext, { id, slug }: ChosenDocument) {
  const document = await getArtefactDetails(runtime, actor, slug)
  if (document.id !== id) throw new RefusedShare('changed')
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
  group: string,
  documents: ChosenDocument[],
) {
  const { name, standing } = await openRecipient(runtime, operation, group, documents)
  const reviews: ShareReview[] = []
  for (const { id, slug } of documents) {
    let document: ArtefactDetails | null = null
    try {
      document = await managed(runtime, operation, { id, slug })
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

// The confirmed documents, each shared as it was reviewed or refused alone.
export async function shareWithGroup(
  runtime: Runtime,
  operation: OperationContext,
  group: string,
  documents: ReviewedDocument[],
) {
  const { name, standing } = await openRecipient(runtime, operation, group, documents)
  const results: ShareResult[] = []
  for (const reviewed of documents) {
    const { id, slug } = reviewed
    let title: string | null = null
    try {
      const document = await managed(runtime, operation, reviewed)
      title = document.title
      if (document.access !== 'manager') throw new RefusedShare('not_allowed')
      const ready = await standing(document)
      const changed = ready && (await ready.share(reviewed)).changed
      results.push({ id, slug, title, status: changed ? 'shared' : 'already' })
    } catch (error) {
      results.push({ id, slug, title, ...refused(error) })
    }
  }
  return { name, results }
}
