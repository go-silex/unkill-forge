import {
  type ArtefactAccess,
  artefactAccessValues,
  type InternalAccess,
  internalAccessValues,
} from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkSlug, diagnostic, type Visibility } from './artefact-head'

export const maxGroupGrants = 50
export type GroupGrant = { group: string; access: ArtefactAccess }
export type Audience = { internalAccess?: InternalAccess; groups?: GroupGrant[] }
export type AudiencePreset = 'private' | 'internal' | 'groups' | 'public'
export type PreparedAudience = {
  internalAccess: InternalAccess | null
  groupsJson: string | null
  visibility: Visibility | null
}
type AudienceWrite = { id: string; actorId: string; now: number }

export function prepareAudience({
  internalAccess,
  groups,
  visibility,
}: Audience & { visibility?: Visibility }): PreparedAudience {
  if (internalAccess !== undefined && !internalAccessValues.includes(internalAccess))
    throw new ArtefactError('invalid_input', 'Invalid internal access')
  if (visibility !== undefined && visibility !== 'private' && visibility !== 'public')
    throw new ArtefactError('invalid_input', 'Invalid visibility')
  let groupsJson = null
  if (groups !== undefined) {
    if (groups.length > maxGroupGrants)
      throw new ArtefactError('invalid_input', `An artefact can have at most ${maxGroupGrants} group grants`)
    const grants = groups.map(({ group, access }) => {
      checkSlug(group)
      if (!artefactAccessValues.includes(access))
        throw new ArtefactError('invalid_input', 'Invalid group access')
      return { group, access }
    })
    grants.sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : 0))
    for (let i = 1; i < grants.length; i++) {
      if (grants[i - 1].group === grants[i].group)
        throw new ArtefactError('invalid_input', 'Group grants cannot contain duplicate groups')
    }
    groupsJson = JSON.stringify(grants)
  }
  return { internalAccess: internalAccess ?? null, groupsJson, visibility: visibility ?? null }
}

export function hasGroupGrantsSql(artefact: string) {
  return `EXISTS (SELECT 1 FROM artefact_grants WHERE artefact_id = ${artefact}.id)`
}

export function groupGrantsSql(artefact: string, projection: 'grants' | 'snapshot' = 'grants') {
  const entry =
    projection === 'snapshot'
      ? 'json_array(g.id, g.slug, ag.access)'
      : "json_object('group', g.slug, 'access', ag.access)"
  const json = `(SELECT json_group_array(${entry} ORDER BY g.slug)
    FROM artefact_grants ag JOIN groups g ON g.id = ag.group_id WHERE ag.artefact_id = ${artefact}.id)`
  return projection === 'snapshot' ? `hex(${json})` : json
}

export function parseGroupGrants(json: string): GroupGrant[] {
  return JSON.parse(json) as GroupGrant[]
}

export function audiencePreset({
  visibility,
  internalAccess,
  hasGroups,
}: {
  visibility: Visibility
  internalAccess: InternalAccess
  hasGroups: number | boolean
}): AudiencePreset {
  if (visibility === 'public') return 'public'
  if (hasGroups) return 'groups'
  return internalAccess === 'none' ? 'private' : 'internal'
}

const auditAudienceSql = `WITH old AS MATERIALIZED (
    SELECT a.internal_access, `.concat(
  groupGrantsSql('a'),
  ` AS groups_json FROM artefacts a WHERE a.id = ?4
  )
  INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
  SELECT ?1, ?2, ?3, 'artefact.audience', ?4, json_object(
    'before', json_object('internalAccess', internal_access, 'groups', json(groups_json)),
    'after', json_object('internalAccess', COALESCE(?5, internal_access), 'groups', json(COALESCE(?6, groups_json))))
  FROM old WHERE internal_access <> ?5 OR groups_json <> ?6`,
)

export function auditAudience(
  db: D1Database,
  { id, actorId, now }: AudienceWrite,
  { internalAccess, groupsJson }: PreparedAudience,
) {
  return db.prepare(auditAudienceSql).bind(crypto.randomUUID(), now, actorId, id, internalAccess, groupsJson)
}

export function replaceGroupGrants(db: D1Database, { id, actorId, now }: AudienceWrite, groupsJson: string) {
  return [
    db
      .prepare(`DELETE FROM artefact_grants WHERE artefact_id = ?1 AND group_id NOT IN (
      SELECT g.id FROM json_each(?2) entry JOIN groups g ON g.slug = json_extract(entry.value, '$.group'))`)
      .bind(id, groupsJson),
    // Replacing an audience may keep an unchanged historical grant, but cannot add or change one
    // for an archived group. An unresolved target yields a NULL ID and rolls back the batch.
    db
      .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      SELECT a.id, g.id, json_extract(entry.value, '$.access'), ?3, ?4
      FROM artefacts a CROSS JOIN json_each(?2) entry LEFT JOIN groups g
        ON g.slug = json_extract(entry.value, '$.group')
        AND (g.affiliation = 'internal' OR json_extract(entry.value, '$.access') = 'reader')
        AND (g.status = 'active' OR EXISTS (
          SELECT 1 FROM artefact_grants previous WHERE previous.artefact_id = a.id
            AND previous.group_id = g.id AND previous.access = json_extract(entry.value, '$.access')
        ))
      WHERE a.id = ?1 ON CONFLICT (artefact_id, group_id) DO UPDATE SET
        access = excluded.access, granted_by = excluded.granted_by, granted_at = excluded.granted_at
      WHERE artefact_grants.access <> excluded.access`)
      .bind(id, groupsJson, actorId, now),
  ]
}

export function checkGrantWrite(error: unknown) {
  if (/NOT NULL constraint failed: artefact_grants\.group_id\b/.test(diagnostic(error))) {
    throw new ArtefactError(
      'invalid_input',
      'Unknown group, new access for an archived group, or access above Reader for an external group',
    )
  }
}
