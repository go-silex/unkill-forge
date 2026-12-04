import type { Runtime } from '../config'
import { accessRankSql, requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkSlug } from './artefact-head'
import type { Member } from './index'
import { type ShareLinkMetadata, shareLinkColumns } from './share-usage'
import { maxStatsDays, shareLinkVisits, visitStats } from './visits'

export async function shareLinkStats(
  { env: { DB: db } }: Runtime,
  member: Member,
  { slug, id, days = 30 }: { slug: string; id: string; days?: number },
) {
  requireMember(member)
  checkSlug(slug)
  if (!Number.isInteger(days) || days < 1 || days > maxStatsDays)
    throw new ArtefactError('invalid_input', `Days must be an integer from 1 to ${maxStatsDays}`)
  // The link, its artefact's liveness and the breakdowns come from one batch, so one snapshot.
  const link = db
    .prepare(
      'SELECT '.concat(
        shareLinkColumns,
        ', ',
        accessRankSql('a', '?3'),
        ` AS rank
      FROM share_links s JOIN artefacts a ON a.id = s.artefact_id
      WHERE s.id = ?1 AND a.slug = ?2 AND a.deleted_at IS NULL AND s.revoked_at IS NULL`,
      ),
    )
    .bind(id, slug, member.id)
  const { head, stats } = await visitStats<ShareLinkMetadata & { rank: number }>(
    db,
    shareLinkVisits,
    id,
    days,
    Date.now(),
    link,
  )
  if (!head || head.rank === 0)
    throw new ArtefactError('not_found', 'No active share link of this artefact has this ID')
  const { rank, ...metadata } = head
  requireArtefactAccess(rank, 'manager')
  return { ...metadata, stats }
}
