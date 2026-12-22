import { type ArtefactAccess, artefactAccessValues } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { maxGroupGrants } from './artefact-grants'
import { diagnostic } from './artefact-head'
import type { Affiliation } from './index'

// Storage of grants to application groups (ADR-0002 §3), rows of the one `artefact_grants` model.
// A grant names a stable, opaque reference within the selected instance and the affiliation the
// application reported when it was granted. Forge stores no label, membership or group row, and these
// operations confer nothing: deciding who may write which grant, and what a grant grants, belongs to
// the callers. Local group grants and these never match each other, even for equal values.
export type DelegatedGrant = { reference: string; affiliation: Affiliation; access: ArtefactAccess }
type GrantWrite = { id: string; actorId: string; now: number }

const affiliations: readonly string[] = ['internal', 'external'] satisfies Affiliation[]

export function prepareDelegatedGrants(grants: DelegatedGrant[]): string {
  if (grants.length > maxGroupGrants)
    throw new ArtefactError('invalid_input', `An artefact can have at most ${maxGroupGrants} group grants`)
  const seen = new Set<string>()
  return JSON.stringify(
    grants.map(({ reference, affiliation, access }) => {
      if (
        typeof reference !== 'string' ||
        reference.length < 1 ||
        reference.length > 256 ||
        seen.has(reference)
      )
        throw new ArtefactError('invalid_input', 'Invalid or duplicate group reference')
      seen.add(reference)
      if (!affiliations.includes(affiliation))
        throw new ArtefactError('invalid_input', 'Invalid group affiliation')
      if (!artefactAccessValues.includes(access) || (affiliation === 'external' && access !== 'reader'))
        throw new ArtefactError('invalid_input', 'Invalid group access')
      return { reference, affiliation, access }
    }),
  )
}

// Shape checks of requested grants before any query. The affiliation to record comes from the
// application's description, never from the request.
export function checkRequestedGrants(groups: Omit<DelegatedGrant, 'affiliation'>[]) {
  prepareDelegatedGrants(groups.map((grant) => ({ ...grant, affiliation: 'internal' })))
}

// The artefact's grants for the instance, by reference.
export function delegatedGrantsSql(artefact: string, instance: string) {
  return `(SELECT json_group_array(json_object('reference', delegated_group,
    'affiliation', delegated_affiliation, 'access', access) ORDER BY delegated_group)
    FROM artefact_grants WHERE artefact_id = ${artefact}.id AND group_id IS NULL
      AND delegated_instance = ${instance})`
}

export function parseDelegatedGrants(json: string): DelegatedGrant[] {
  return JSON.parse(json) as DelegatedGrant[]
}

// Creates or changes the role of the prepared grants. A reference keeps its affiliation; an
// existing grant's grantor and time change only with its role.
export function upsertDelegatedGrants(
  db: D1Database,
  { id, actorId, now }: GrantWrite,
  instance: string,
  grantsJson: string,
) {
  return db
    .prepare(`INSERT INTO artefact_grants
        (artefact_id, access, granted_by, granted_at, delegated_instance, delegated_group, delegated_affiliation)
      SELECT ?1, json_extract(value, '$.access'), ?3, ?4, ?5, json_extract(value, '$.reference'),
        json_extract(value, '$.affiliation') FROM json_each(?2) WHERE true
      ON CONFLICT (delegated_instance, delegated_group, artefact_id) WHERE group_id IS NULL DO UPDATE SET
        access = excluded.access, granted_by = excluded.granted_by, granted_at = excluded.granted_at
      WHERE artefact_grants.access <> excluded.access`)
    .bind(id, grantsJson, actorId, now, instance)
}

// Removes exactly the named references from the artefact; which ones is the caller's decision.
export function removeDelegatedGrants(db: D1Database, id: string, instance: string, references: string[]) {
  return db
    .prepare(`DELETE FROM artefact_grants WHERE artefact_id = ?1 AND group_id IS NULL
      AND delegated_instance = ?2 AND delegated_group IN (SELECT value FROM json_each(?3))`)
    .bind(id, instance, JSON.stringify(references))
}

export function checkDelegatedGrantWrite(error: unknown) {
  const message = diagnostic(error)
  if (/Delegated group affiliation is immutable/.test(message))
    throw new ArtefactError('invalid_input', 'A group reference cannot change affiliation')
  if (/Too many delegated group grants/.test(message))
    throw new ArtefactError('invalid_input', `An artefact can have at most ${maxGroupGrants} group grants`)
}
