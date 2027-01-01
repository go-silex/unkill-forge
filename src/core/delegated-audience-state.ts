import type { DelegatedProjection } from './actor-projection'
import { accessRankSql, requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError, IdentityRefusal } from './artefact-error'
import { checkArtefactId, checkSlug, type Visibility } from './artefact-head'
import { hasActiveShareLinksSql } from './audience-level'
import type { StoredGrant } from './delegated-audience-plan'

// What a delegated audience decision reads: the audience of one live document, every grant of the facts'
// instance on it and their version. `delegated-audience.ts` decides on it and its guard compares it.

export type Row = {
  id: string
  visibility: Visibility
  inheritsAccess: number
  // Whether it has an active share link.
  shared: number
  // The document's context in the facts' instance.
  context: string | null
  rank: number
  grants: string
}
export type State = Row & { stored: StoredGrant[]; version: number }

// The version of the instance's grants on the artefact: how many changes of them were committed.
// Equal values and an equal time do not make a recreated grant the one presented (#327), so neither
// the presentation nor the guard compares grants alone. Every write of these grants is
// `setDelegatedAudience`, which records in the same batch an `artefact.audience` entry by a delegated
// actor of the instance whose grants differ before and after (`auditDetail`). Entries are never deleted, so the count only grows, whatever
// the clock or the order of entries with equal times.
function versionSql(facts: string) {
  return `(SELECT count(*) FROM audit_log change
    JOIN members author ON author.id = change.member_id AND author.kind = 'delegated'
      AND author.delegated_instance = json_extract(${facts}, '$.instance')
    WHERE change.artefact_id = a.id AND change.action = 'artefact.audience'
      AND (json_extract(change.detail_json, '$.before.groups') IS NOT json_extract(change.detail_json, '$.after.groups')
        OR json_extract(change.detail_json, '$.before.hiddenGroups')
          IS NOT json_extract(change.detail_json, '$.after.hiddenGroups')))`
}

// The artefact's grants of the facts' instance and their version, in a stable order and text.
function snapshotSql(facts: string) {
  return `json_object('version', ${versionSql(facts)}, 'grants', (SELECT json_group_array(json_object(
    'reference', delegated_group, 'affiliation', delegated_affiliation, 'access', access,
    'grantedBy', granted_by, 'grantedAt', granted_at) ORDER BY delegated_group)
    FROM artefact_grants WHERE artefact_id = a.id AND group_id IS NULL
      AND delegated_instance = json_extract(${facts}, '$.instance')))`
}
const stateColumns =
  `SELECT a.id, a.visibility, a.inherits_access AS inheritsAccess, ${hasActiveShareLinksSql('a')} AS shared,
  CASE WHEN a.context_instance = json_extract(?3, '$.instance') THEN a.context_ref END AS context, `.concat(
    accessRankSql('a', '?2', '?3'),
    ' AS rank, ',
    snapshotSql('?3'),
    ' AS grants FROM artefacts a WHERE ',
  )
const headSql = stateColumns.concat('a.slug = ?1 AND a.deleted_at IS NULL')
export const resultSql = stateColumns.concat('a.id = ?1')

export function state(row: Row): State {
  const { version, grants } = JSON.parse(row.grants) as { version: number; grants: StoredGrant[] }
  return { ...row, stored: grants, version }
}

export async function readState(
  db: D1Database,
  actor: DelegatedProjection,
  slug: string,
  expectedId?: string,
) {
  requireMember(actor)
  checkSlug(slug)
  const row = await db.prepare(headSql).bind(slug, actor.id, actor.delegated.facts).first<Row>()
  if (!row) throw new ArtefactError('not_found', 'Artefact not found')
  requireArtefactAccess(row.rank, 'manager')
  checkArtefactId(row, expectedId)
  return state(row)
}

// Where a delegated decision ends. Whatever was read or asked meanwhile, its result or its
// refusal reaches only who is still a Manager of that same document, checked after everything else. A
// `written` result was already decided by the guard of its batch, and may have lowered the actor's own rank.
// An ended identity gets its own refusal without another read, and a failure that is no refusal says nothing
// about the document: both are passed on as they are.
export async function releaseToManager<T>(
  db: D1Database,
  actor: DelegatedProjection,
  { slug, id }: { slug: string; id: string },
  work: () => Promise<T>,
  written = false,
): Promise<T> {
  let result: T
  try {
    result = await work()
  } catch (error) {
    if (error instanceof ArtefactError && !(error instanceof IdentityRefusal))
      await readState(db, actor, slug, id)
    throw error
  }
  if (!written) await readState(db, actor, slug, id)
  return result
}

// Writes only when the artefact, the Manager rank under these facts, the audience and every grant
// of the instance are still those the decision read; otherwise the NOT NULL failure aborts the batch.
// A change of inherited access also holds to whether share links open the document.
export const guardSql = `UPDATE artefacts AS a
  SET internal_access = CASE WHEN a.slug = ?4 AND a.deleted_at IS NULL AND `.concat(
  accessRankSql('a', '?5', '?6'),
  ` = 3 AND a.visibility = ?7 AND a.inherits_access = ?11
    AND (?10 IS NULL OR ${hasActiveShareLinksSql('a')} = ?12)
    AND (?13 IS NULL OR a.updated_at = ?13) AND `,
  snapshotSql('?6'),
  ` = ?8 THEN a.internal_access END,
    visibility = COALESCE(?1, a.visibility), inherits_access = COALESCE(?10, a.inherits_access),
    updated_at = CASE WHEN ?9 THEN MAX(?2, a.updated_at) ELSE a.updated_at END
  WHERE a.id = ?3`,
)
