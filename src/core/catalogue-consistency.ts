import { accessRankSql } from './artefact-access'
import { hasGroupGrantsSql } from './artefact-grants'

export function hasActiveShareLinksSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM share_links INDEXED BY share_links_active_artefact
    WHERE artefact_id = ${alias}.id AND revoked_at IS NULL)`
}
const shared = hasActiveShareLinksSql('a')
const hasGroups = hasGroupGrantsSql('a')
export const catalogueEligibleSql = [
  'a.deleted_at IS NULL AND',
  `${accessRankSql('a', '?1')} >= 1`,
  `AND (?5 IS NULL OR EXISTS (SELECT 1 FROM artefact_tags WHERE artefact_id = a.id AND tag = ?5))
  AND CASE ?7 WHEN 'private' THEN a.internal_access = 'none' AND NOT ${hasGroups}
    WHEN 'internal' THEN a.internal_access <> 'none' AND NOT ${hasGroups}
    WHEN 'groups' THEN ${hasGroups} WHEN 'shared' THEN`,
  shared,
  'ELSE 1 END',
].join(' ')

// Match the group affiliation constraint used by artefact-access in the same DB read.
export async function catalogueState(db: D1Database, memberId: string) {
  const row = await db
    .prepare(`SELECT
      (SELECT json_array(status, affiliation, role) FROM members WHERE id = ?1) AS member,
      (SELECT json_group_array(id) FROM
        (SELECT g.id FROM group_members gm JOIN groups g ON g.id = gm.group_id
         JOIN members m ON m.id = gm.member_id AND g.affiliation = m.affiliation
         WHERE gm.member_id = ?1 ORDER BY g.id)) AS groups`)
    .bind(memberId)
    .first<{ member: string | null; groups: string }>()
  if (!row) throw new Error('Failed to read catalogue state')
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([row.member, row.groups])),
  )
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
