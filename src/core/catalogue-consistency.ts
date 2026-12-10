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

export async function catalogueMarker(db: D1Database) {
  return (
    (await db.prepare('SELECT COALESCE(MAX(rowid), 0) AS marker FROM audit_log').first<number>('marker')) ?? 0
  )
}

export async function catalogueChanged(
  db: D1Database,
  memberId: string,
  scopes: string[],
  tag: string | undefined,
  access: string | null,
  marker: number,
  sort: 'recent' | 'title',
  updatedAt: number,
  id: string,
) {
  const affectsOrder = `log.action IN ('artefact.publish', 'artefact.restore_revision', 'artefact.rename',
    'artefact.restore_deleted', 'artefact.visibility', 'artefact.audience', 'artefact.tags',
    'artefact.transfer', 'share.create'${sort === 'recent' ? ", 'artefact.notes'" : ''})`
  const sql = [
    'SELECT EXISTS (SELECT 1 FROM audit_log log CROSS JOIN artefacts a',
    'WHERE log.rowid > ?9 AND a.id = log.artefact_id AND a.visibility IN (?2, ?8) AND',
    catalogueEligibleSql,
    'AND',
    affectsOrder,
    sort === 'recent' ? 'AND (a.updated_at, a.id) >= (?3, ?4)' : '',
    ') AS changed',
  ].join(' ')
  return (
    (await db
      .prepare(sql)
      .bind(memberId, scopes[0], updatedAt, id, tag ?? null, null, access, scopes[1] ?? null, marker)
      .first<number>('changed')) === 1
  )
}
