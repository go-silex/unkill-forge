import { base64url } from 'jose'
import { z } from 'zod'
import type { Runtime } from '../config'
import { type Actor, isDelegated } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { decodeCursor, guardedActor } from './artefact-head'
import { trimLookahead } from './pagination'

// When a document was opened outside the team and closed again, from the audit entries its changes wrote.
// Nothing is deduced beyond them: a route that no entry of the document records, such as the end of a
// grant whose group was deleted, is absent.
export type OutsideEvent = {
  at: number
  opened: boolean
  // `group`: a group that is not named here, nor said to be outside the team.
  recipient:
    | { kind: 'public' }
    | { kind: 'link'; label: string | null }
    | { kind: 'client'; name: string }
    | { kind: 'links' | 'group'; count: number }
  // `null`: a person this reader is not told about, or none recorded.
  by: { name: string } | 'self' | null
}
type EventRow = {
  at: number
  position: number
  opened: number
  kind: OutsideEvent['recipient']['kind']
  name: string | null
  count: number
  memberId: string | null
  member: string | null
}

const pageSize = 20
const cursorShape = z.tuple([z.uuid(), z.int()])
const key = (grant: string) =>
  `COALESCE(json_extract(${grant}.value, '$.group'), json_extract(${grant}.value, '$.reference'))`

// Only a Manager's statement has rows. Standalone, a Manager is an internal member, to whom every group is
// visible (`visibleGroupSql`). An audience entry holds the grants before and after it: a group on one side
// only was added or removed. Entries written before groups carried an affiliation take it from the
// local group that already had this slug; a group known to be internal is left out.
// Entries follow the order they were written in: `at` is taken before the write, so overlapping changes can
// carry it in the other order. A page continues from the position in this document's own history, never from
// the row number, which counts the whole instance.
// An entry that disabled links together gives their number and date alone. They are named only when exactly
// that number of links ended at that date; otherwise the number stands.
// `?3` is 1 for a delegated reader: Forge asks the application nothing for a read, so it cannot know which
// groups this person may discover, and gives neither their name nor their affiliation.
const eventsSql = (rank: string) => `WITH entries AS MATERIALIZED (
  SELECT l.rowid AS seq, l.at, l.member_id, l.action, l.detail_json AS detail,
    json_extract(l.detail_json, '$.visibility') AS visibility,
    lag(json_extract(l.detail_json, '$.visibility')) OVER (PARTITION BY l.action ORDER BY l.rowid) AS previous
  FROM audit_log l JOIN artefacts a ON a.id = l.artefact_id
  WHERE l.artefact_id = ?1 AND a.deleted_at IS NULL AND ${rank} = 3 AND l.action IN
    ('artefact.audience', 'artefact.visibility', 'share.create', 'share.revoke', 'share.revoke_all')
), closed AS MATERIALIZED (
  SELECT rowid AS item, label, revoked_at, count(*) OVER (PARTITION BY revoked_at) AS together
  FROM share_links WHERE artefact_id = ?1 AND revoked_at IS NOT NULL
), events AS (
  SELECT e.at, e.seq, 0 AS item, e.member_id,
    e.action = 'share.create' OR COALESCE(e.visibility = 'public', 0) AS opened,
    CASE e.action WHEN 'artefact.visibility' THEN 'public' ELSE 'link' END AS kind, s.label AS name, 1 AS count
  FROM entries e LEFT JOIN share_links s ON s.id = json_extract(e.detail, '$.id') AND s.artefact_id = ?1
  WHERE e.action IN ('share.create', 'share.revoke')
    OR (e.action = 'artefact.visibility' AND e.visibility <> COALESCE(e.previous, 'private'))
  UNION ALL
  SELECT e.at, e.seq, COALESCE(c.item, 0), e.member_id, 0, CASE WHEN c.item IS NULL THEN 'links' ELSE 'link' END,
    c.label, json_extract(e.detail, '$.count')
  FROM entries e LEFT JOIN closed c ON c.revoked_at = e.at AND c.together = json_extract(e.detail, '$.count')
  WHERE e.action = 'share.revoke_all'
  UNION ALL
  SELECT at, seq, item, member_id, opened, CASE WHEN named THEN 'client' ELSE 'group' END, CASE WHEN named THEN name END, 1
  FROM (
    SELECT e.at, e.seq, 1 + 2 * grant.key + side.opened AS item, e.member_id, side.opened,
      COALESCE(json_extract(grant.value, '$.name'), g.name) AS name,
      COALESCE(json_extract(grant.value, '$.affiliation'), g.affiliation) AS affiliation,
      NOT ?3 AND COALESCE(json_extract(grant.value, '$.affiliation'), g.affiliation) IS 'external' AS named
    FROM entries e
      CROSS JOIN (SELECT 1 AS opened, '$.after.groups' AS here, '$.before.groups' AS there
        UNION ALL SELECT 0, '$.before.groups', '$.after.groups') side
      CROSS JOIN json_each(e.detail, side.here) grant
      LEFT JOIN groups g ON g.slug = json_extract(grant.value, '$.group') AND g.created_at <= e.at
    WHERE e.action = 'artefact.audience' AND NOT EXISTS (
      SELECT 1 FROM json_each(e.detail, side.there) other WHERE ${key('other')} = ${key('grant')})
  ) WHERE affiliation IS NOT 'internal'
  UNION ALL
  SELECT e.at, e.seq, 0, e.member_id, 0, 'group', NULL,
    json_extract(e.detail, '$.before.hiddenGroups') - json_extract(e.detail, '$.after.hiddenGroups')
  FROM entries e WHERE e.action = 'artefact.audience'
    AND json_extract(e.detail, '$.before.hiddenGroups') > json_extract(e.detail, '$.after.hiddenGroups')
)
SELECT v.at, v.position, v.opened, v.kind, v.name, v.count, v.member_id AS memberId, m.name AS member
  FROM (SELECT *, row_number() OVER (ORDER BY seq, item) AS position FROM events) v
    LEFT JOIN members m ON m.id = v.member_id
  WHERE ?2 IS NULL OR v.position < ?2
  ORDER BY v.position DESC LIMIT ${pageSize + 1}`

function recipient({ kind, name, count }: EventRow): OutsideEvent['recipient'] {
  if (kind === 'public') return { kind }
  if (kind === 'link') return { kind, label: name }
  if (kind === 'client') return { kind, name: name ?? '' }
  return { kind, count }
}

export async function outsideHistory(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  artefactId: string,
  cursor?: string,
): Promise<{ events: OutsideEvent[]; nextCursor?: string }> {
  const after = cursor === undefined ? null : decodeCursor(cursor, cursorShape)
  if (after && after[0] !== artefactId)
    throw new ArtefactError('invalid_input', 'Cursor belongs to a different artefact')
  const delegated = isDelegated(actor)
  const guarded = guardedActor(actor, 'a', 4)
  const { results } = await db
    .prepare(eventsSql(guarded.rank))
    .bind(artefactId, after?.[1] ?? null, Number(delegated), ...guarded.values)
    .all<EventRow>()
  const last = trimLookahead(results, pageSize)
  return {
    events: results.map((row) => ({
      at: row.at,
      opened: row.opened === 1,
      recipient: recipient(row),
      // Delegated, whether this reader may discover another person is the application's to say.
      by: row.memberId === actor.id ? 'self' : delegated || row.member === null ? null : { name: row.member },
    })),
    nextCursor: last ? base64url.encode(JSON.stringify([artefactId, last.position])) : undefined,
  }
}
