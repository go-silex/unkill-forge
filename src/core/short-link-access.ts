import type { Config } from '../config'
import type { Actor } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { guardedActor } from './artefact-head'
import type { Member } from './index'

// The operation's actor in a short-link statement, ranked on the artefact alias `a`.
type ShortLinkActor = { internal: string; rank: string }

// A revoked link or soft-deleted artefact is still managed by the same audience.
// Once purge clears the reference, the expired code can be repaired by any internal member.
export function accessibleShortLinkSql({ internal, rank }: ShortLinkActor): string {
  return [
    internal,
    'AND (l.share_link_id IS NULL OR EXISTS (SELECT 1 FROM share_links s',
    'JOIN artefacts a ON a.id = s.artefact_id WHERE s.id = l.share_link_id AND',
    rank,
    '>= 3))',
  ].join(' ')
}

// A short link and its destination as one request saw them.
export type ShortLinkState = { id: string; targetUrl: string | null; shareLinkId: string | null }

// What a code named when the request arrived, before its lookup: a code deleted and reused, or a
// destination replaced meanwhile, is refused. A free code pins an ID no link has. Discloses nothing:
// only the later decision answers.
export async function arrivalShortLink(db: D1Database, code: string): Promise<ShortLinkState> {
  const link = await db
    .prepare(
      'SELECT id, target_url AS targetUrl, share_link_id AS shareLinkId FROM short_links WHERE code = ?',
    )
    .bind(code)
    .first<ShortLinkState>()
  return link ?? { id: 'none', targetUrl: null, shareLinkId: null }
}

export async function requireShortLink(db: D1Database, actor: Actor, code: string, expectedId?: string) {
  const guarded = guardedActor(actor, 'a', 3)
  const link = await db
    .prepare(
      [
        'SELECT l.id, l.target_url AS targetUrl, l.share_link_id AS shareLinkId,',
        '(SELECT target.artefact_id FROM share_links target WHERE target.id = l.share_link_id) AS artefactId',
        'FROM short_links l WHERE l.code = ?1 AND (?2 IS NULL OR l.id = ?2) AND',
        accessibleShortLinkSql(guarded),
      ].join(' '),
    )
    .bind(code, expectedId ?? null, ...guarded.values)
    .first<ShortLinkState & { artefactId: string | null }>()
  if (!link) throw new ArtefactError('not_found', 'No short link has this code')
  return link
}

// The link a write decides on: the expected one, still with the same destination.
export async function requireUnchangedShortLink(
  db: D1Database,
  actor: Actor,
  code: string,
  expected?: ShortLinkState,
) {
  const link = await requireShortLink(db, actor, code, expected?.id)
  if (expected && (link.targetUrl !== expected.targetUrl || link.shareLinkId !== expected.shareLinkId))
    throw new ArtefactError('conflict', 'The short link has changed')
  return link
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
