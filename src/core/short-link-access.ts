import type { Config } from '../config'
import { accessRankSql, activeInternalSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import type { Member } from './index'

// A revoked link or soft-deleted artefact is still managed by the same audience.
// Once purge clears the reference, the expired code can be repaired by any internal member.
export function accessibleShortLinkSql(memberId: string): string {
  return [
    activeInternalSql(memberId),
    'AND (l.share_link_id IS NULL OR EXISTS (SELECT 1 FROM share_links s',
    'JOIN artefacts a ON a.id = s.artefact_id WHERE s.id = l.share_link_id AND',
    accessRankSql('a', memberId),
    '>= 3))',
  ].join(' ')
}

const accessibleByCode = [
  'SELECT l.id FROM short_links l WHERE l.code = ?1 AND (?2 IS NULL OR l.id = ?2) AND',
  accessibleShortLinkSql('?3'),
].join(' ')

export async function requireShortLink(db: D1Database, memberId: string, code: string, expectedId?: string) {
  const id = await db
    .prepare(accessibleByCode)
    .bind(code, expectedId ?? null, memberId)
    .first<string>('id')
  if (!id) throw new ArtefactError('not_found', 'No short link has this code')
  return id
}

export const linkColumns = `l.id, l.code, l.target_url AS targetUrl, l.share_link_id AS shareLinkId, a.slug,
  s.revoked_at AS revokedAt, a.deleted_at AS deletedAt, l.visits, l.non_bot_visits AS nonBotVisits,
  l.created_by AS creatorId, m.name AS creatorName, m.kind AS creatorKind, l.created_at AS createdAt,
  l.updated_at AS updatedAt
  FROM short_links l JOIN members m ON m.id = l.created_by
  LEFT JOIN share_links s ON s.id = l.share_link_id LEFT JOIN artefacts a ON a.id = s.artefact_id`

export type LinkRow = {
  id: string
  code: string
  targetUrl: string | null
  shareLinkId: string | null
  slug: string | null
  revokedAt: number | null
  deletedAt: number | null
  visits: number
  nonBotVisits: number
  creatorId: string
  creatorName: string
  creatorKind: Member['kind']
  createdAt: number
  updatedAt: number
}

export function shortLink(config: Config, row: LinkRow) {
  return {
    id: row.id,
    code: row.code,
    url: `${config.shortOrigin}/${row.code}`,
    target:
      row.targetUrl === null
        ? {
            type: 'share' as const,
            shareLinkId: row.shareLinkId,
            slug: row.slug,
            active: row.slug !== null && row.revokedAt === null && row.deletedAt === null,
          }
        : { type: 'url' as const, url: row.targetUrl },
    visits: row.visits,
    nonBotVisits: row.nonBotVisits,
    createdBy: { id: row.creatorId, name: row.creatorName, kind: row.creatorKind },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}
