import type { Runtime } from '../config'
import type { Actor } from './actor-projection'
import { requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkArtefactId, checkSlug, guardedActor } from './artefact-head'
import { type ShareLinkMetadata, shareLinkColumns } from './share-usage'
import { maxStatsDays, shareLinkVisits, visitStats } from './visits'

export async function shareLinkStats(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  { slug, id, days = 30 }: { slug: string; id: string; days?: number },
  expectedId?: string,
) {
  requireMember(actor)
  checkSlug(slug)
  if (!Number.isInteger(days) || days < 1 || days > maxStatsDays)
    throw new ArtefactError('invalid_input', `Days must be an integer from 1 to ${maxStatsDays}`)
  const guarded = guardedActor(actor, 'a', 3)
  // The link, its artefact's liveness and the breakdowns come from one batch, so one snapshot.
  const link = db
    .prepare(
      'SELECT '.concat(
        shareLinkColumns,
        ', a.id AS artefactId, ',
        guarded.rank,
        ` AS rank
      FROM share_links s JOIN artefacts a ON a.id = s.artefact_id
      WHERE s.id = ?1 AND a.slug = ?2 AND a.deleted_at IS NULL AND s.revoked_at IS NULL`,
      ),
    )
    .bind(id, slug, ...guarded.values)
  const { head, stats } = await visitStats<ShareLinkMetadata & { artefactId: string; rank: number }>(
    db,
    shareLinkVisits,
    id,
    days,
    Date.now(),
    link,
  )
  if (!head || head.rank === 0)
    throw new ArtefactError('not_found', 'No active share link of this artefact has this ID')
  const { artefactId, rank, ...metadata } = head
  requireArtefactAccess(rank, 'manager')
  checkArtefactId({ id: artefactId }, expectedId)
  return { ...metadata, stats }
}
