import { type Actor, isDelegated } from './actor-projection'
import { accessRankSql } from './artefact-access'
import { hasGroupGrantsSql } from './artefact-grants'

// The one rule for every list, count, filter and gallery of documents `a`. Direct access ignores
// archiving, and so do the administrator's trash and ownership lists.
export const listedSql = 'a.deleted_at IS NULL AND a.archived_at IS NULL'
// The catalogue also lists the archived documents alone, by the same rule reversed.
export const catalogueListSql = (archived: boolean) =>
  archived ? 'a.deleted_at IS NULL AND a.archived_at IS NOT NULL' : listedSql

export function hasActiveShareLinksSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM share_links INDEXED BY share_links_active_artefact
    WHERE artefact_id = ${alias}.id AND revoked_at IS NULL)`
}
const shared = hasActiveShareLinksSql('a')
// `facts` is the delegated actor's facts parameter; standalone SQL has none.
export function catalogueEligibleSql(archived: boolean, facts?: string) {
  const hasGroups = hasGroupGrantsSql('a', facts)
  return [
    catalogueListSql(archived),
    'AND',
    `${accessRankSql('a', '?1', facts)} >= 1`,
    `AND CASE ?7 WHEN 'private' THEN a.internal_access = 'none' AND NOT ${hasGroups}
    WHEN 'internal' THEN a.internal_access <> 'none' AND NOT ${hasGroups}
    WHEN 'groups' THEN ${hasGroups} WHEN 'shared' THEN`,
    shared,
    'ELSE 1 END',
  ].join(' ')
}

async function digest(value: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// The authority a catalogue page was served under. Standalone, it matches the group affiliation
// constraint used by artefact-access in the same DB read. Delegated, it is the page's projected facts,
// whose groups are already sorted and unique; the external-sharing capability does not list documents.
export async function catalogueState(db: D1Database, actor: Actor) {
  if (isDelegated(actor)) return digest(['delegated', actor.id, actor.delegated.facts])
  const row = await db
    .prepare(`SELECT
      (SELECT json_array(status, affiliation, role) FROM members WHERE id = ?1) AS member,
      (SELECT json_group_array(id) FROM
        (SELECT g.id FROM group_members gm JOIN groups g ON g.id = gm.group_id
         JOIN members m ON m.id = gm.member_id AND g.affiliation = m.affiliation
         WHERE gm.member_id = ?1 ORDER BY g.id)) AS groups`)
    .bind(actor.id)
    .first<{ member: string | null; groups: string }>()
  if (!row) throw new Error('Failed to read catalogue state')
  return digest([row.member, row.groups])
}
