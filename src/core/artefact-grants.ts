import type { Config } from '../config'
import {
  type ArtefactAccess,
  artefactAccessValues,
  type InternalAccess,
  internalAccessValues,
} from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkSlug, diagnostic, type Visibility } from './artefact-head'
import { type DirectoryGroupKey, validDirectoryKey } from './directory-groups'
import { bindingJsonSql, type GroupStatus } from './group-metadata'
import type { Affiliation } from './index'

export const maxGroupGrants = 50
type SlugGrant = { group: string; access: ArtefactAccess }
type GrantInput =
  | (SlugGrant & { expectedGroupId?: string; existingOnly?: true })
  | { externalGroup: DirectoryGroupKey; access: ArtefactAccess }
export type GroupGrant = SlugGrant & {
  name: string
  affiliation: Affiliation
  kind: string | null
  status: GroupStatus
  binding: DirectoryGroupKey | null
}
export type Audience = { internalAccess?: InternalAccess; groups?: GrantInput[] }
export type AudiencePreset = 'private' | 'internal' | 'groups' | 'public'
export type PreparedAudience = {
  internalAccess: InternalAccess | null
  groupsJson: string | null
  visibility: Visibility | null
}
type AudienceWrite = { id: string; actorId: string; now: number }

type InternalPolicy = Pick<Config, 'requireInternalAccess'>
type AudienceInput = Audience & { visibility?: Visibility }

// Every requested audience passes here, whether it creates a document or changes one, so this is the one
// place that refuses `none`. The types demand the policy from any caller that can carry an internal level.
export function prepareAudience(input: Omit<AudienceInput, 'internalAccess'>): PreparedAudience
export function prepareAudience(input: AudienceInput, policy: InternalPolicy): PreparedAudience
export function prepareAudience(
  { internalAccess, groups, visibility }: AudienceInput,
  policy?: InternalPolicy,
): PreparedAudience {
  if (internalAccess !== undefined && !internalAccessValues.includes(internalAccess))
    throw new ArtefactError('invalid_input', 'Invalid internal access')
  if (internalAccess === 'none' && policy?.requireInternalAccess) throw new InternalAccessRequiredError()
  if (visibility !== undefined && visibility !== 'private' && visibility !== 'public')
    throw new ArtefactError('invalid_input', 'Invalid visibility')
  let groupsJson = null
  if (groups !== undefined) {
    if (groups.length > maxGroupGrants)
      throw new ArtefactError('invalid_input', `An artefact can have at most ${maxGroupGrants} group grants`)
    groupsJson = JSON.stringify(
      groups.map((grant) => {
        const { access } = grant
        if (!artefactAccessValues.includes(access))
          throw new ArtefactError('invalid_input', 'Invalid group access')
        if ('group' in grant) {
          checkSlug(grant.group)
          return {
            group: grant.group,
            access,
            expectedGroupId: grant.expectedGroupId,
            existingOnly: grant.existingOnly,
          }
        }
        const { source, externalType, externalId } = grant.externalGroup
        const externalGroup = { source, externalType, externalId }
        if (!validDirectoryKey(externalGroup))
          throw new ArtefactError('invalid_input', 'Invalid external group binding')
        return { externalGroup, access }
      }),
    )
  }
  return { internalAccess: internalAccess ?? null, groupsJson, visibility: visibility ?? null }
}

// The grants that can apply to the actor make a Groups audience: local groups standalone, and with a
// delegated actor's `facts` only references of their instance. A reference of another instance, or a
// local group in delegated mode, never classifies a document.
export function hasGroupGrantsSql(artefact: string, facts?: string) {
  return facts === undefined
    ? `EXISTS (SELECT 1 FROM artefact_grants WHERE artefact_id = ${artefact}.id AND group_id IS NOT NULL)`
    : `EXISTS (SELECT 1 FROM artefact_grants WHERE artefact_id = ${artefact}.id AND group_id IS NULL
      AND delegated_instance = json_extract(${facts}, '$.instance'))`
}

const boundGroupJoin = 'LEFT JOIN group_bindings b ON b.group_id = g.id'

function grantJson(access: string) {
  return `json_object('group', g.slug, 'name', g.name, 'affiliation', g.affiliation,
    'kind', g.kind, 'status', g.status, 'binding', json(`.concat(bindingJsonSql, "), 'access', ", access, ')')
}

export function groupGrantsSql(artefact: string, projection: 'grants' | 'snapshot' = 'grants') {
  const from = 'FROM artefact_grants ag JOIN groups g ON g.id = ag.group_id '
  const where = ' WHERE ag.artefact_id = '.concat(artefact, '.id)')
  return projection === 'snapshot'
    ? '(SELECT hex(json_group_array(json_array(g.id, g.slug, ag.access) ORDER BY g.slug)) '.concat(
        from,
        where,
      )
    : '(SELECT json_group_array('.concat(
        grantJson('ag.access'),
        ' ORDER BY g.slug) ',
        from,
        boundGroupJoin,
        where,
      )
}

export function parseGroupGrants(json: string): GroupGrant[] {
  return JSON.parse(json) as GroupGrant[]
}

export type AudienceState = { internalAccess: InternalAccess; visibility: Visibility; groupsJson: string }
export const audienceStateSql = 'SELECT a.internal_access AS internalAccess, a.visibility, '.concat(
  groupGrantsSql('a'),
  ' AS groupsJson FROM artefacts a WHERE a.id = ?',
)

export function resolveGroupGrantsSql(input: string) {
  return 'FROM json_each('.concat(
    input,
    `) entry
    LEFT JOIN group_bindings target
      ON target.source_id = json_extract(entry.value, '$.externalGroup.source')
      AND target.external_type = json_extract(entry.value, '$.externalGroup.externalType')
      AND target.external_id = json_extract(entry.value, '$.externalGroup.externalId')
    LEFT JOIN groups g ON (g.slug = json_extract(entry.value, '$.group')
      AND (json_extract(entry.value, '$.expectedGroupId') IS NULL OR g.id = json_extract(entry.value, '$.expectedGroupId')))
      OR g.id = target.group_id`,
  )
}

const requestedAccess = "json_extract(entry.value, '$.access')"
export function requestedGroupGrantsSql(input: string) {
  return '(SELECT json_group_array('.concat(
    grantJson(requestedAccess),
    ' ORDER BY g.slug) ',
    resolveGroupGrantsSql(input),
    ' ',
    boundGroupJoin,
    ')',
  )
}

export function audiencePreset({
  visibility,
  internalAccess,
  hasGroups,
}: {
  visibility: Visibility
  internalAccess?: InternalAccess
  hasGroups: number | boolean
}): AudiencePreset {
  if (visibility === 'public') return 'public'
  if (hasGroups) return 'groups'
  return internalAccess === undefined || internalAccess === 'none' ? 'private' : 'internal'
}

const auditAudienceSql = `WITH audiences AS MATERIALIZED (
    SELECT a.internal_access, `.concat(
  groupGrantsSql('a'),
  ' AS previous, CASE WHEN ?6 IS NOT NULL THEN ',
  requestedGroupGrantsSql('?6'),
  ` END AS requested FROM artefacts a WHERE a.id = ?4
  )
  INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
  SELECT ?1, ?2, ?3, 'artefact.audience', ?4, json_object(
    'before', json_object('internalAccess', internal_access, 'groups', json(previous)),
    'after', json_object('internalAccess', COALESCE(?5, internal_access), 'groups', json(COALESCE(requested, previous))))
  FROM audiences WHERE internal_access <> ?5 OR previous <> requested`,
)

export function auditAudience(
  db: D1Database,
  { id, actorId, now }: AudienceWrite,
  { internalAccess, groupsJson }: PreparedAudience,
) {
  return db.prepare(auditAudienceSql).bind(crypto.randomUUID(), now, actorId, id, internalAccess, groupsJson)
}

// Text edits are limited to existing grants; archived grants can only keep their current role.
// An unknown, duplicate or ineligible target gets a NULL ID and rolls back the batch.
const upsertGroupGrantsSql = `WITH targets AS MATERIALIZED (
  SELECT CASE WHEN count(*) OVER (PARTITION BY g.id) = 1
    AND (g.affiliation = 'internal' OR `.concat(
  requestedAccess,
  ` = 'reader')
    AND ((g.status = 'active' AND json_extract(entry.value, '$.existingOnly') IS NOT 1) OR EXISTS (
      SELECT 1 FROM artefact_grants previous WHERE previous.artefact_id = ?1
        AND previous.group_id = g.id AND (g.status = 'active' OR previous.access = `,
  requestedAccess,
  '))) THEN g.id END AS group_id, ',
  requestedAccess,
  ' AS access ',
  resolveGroupGrantsSql('?2'),
  `
)
INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
  SELECT ?1, group_id, access, ?3, ?4 FROM targets WHERE true
  ON CONFLICT (artefact_id, group_id) DO UPDATE SET
    access = excluded.access, granted_by = excluded.granted_by, granted_at = excluded.granted_at
  WHERE artefact_grants.access <> excluded.access`,
)

// Local audience edits touch only local grants; application references keep their own operations.
const pruneGroupGrantsSql =
  'DELETE FROM artefact_grants WHERE artefact_id = ?1 AND group_id IS NOT NULL AND group_id NOT IN (SELECT g.id '.concat(
    resolveGroupGrantsSql('?2'),
    ')',
  )

export function replaceGroupGrants(db: D1Database, { id, actorId, now }: AudienceWrite, groupsJson: string) {
  return [
    db.prepare(upsertGroupGrantsSql).bind(id, groupsJson, actorId, now),
    db.prepare(pruneGroupGrantsSql).bind(id, groupsJson),
  ]
}

export class InternalAccessRequiredError extends ArtefactError {
  constructor() {
    super(
      'invalid_input',
      'Every document on this instance is open to its internal members, so internal access cannot be none. Nothing was changed. Choose reader, editor or manager, or omit internalAccess.',
    )
  }
}

export class GroupGrantWriteError extends ArtefactError {
  constructor() {
    super(
      'invalid_input',
      'Unknown or duplicate group. You cannot grant access to an archived group or access above Reader to an external group.',
    )
  }
}

export function checkGrantWrite(error: unknown) {
  if (/NOT NULL constraint failed: artefact_grants\.group_id\b/.test(diagnostic(error))) {
    throw new GroupGrantWriteError()
  }
}
