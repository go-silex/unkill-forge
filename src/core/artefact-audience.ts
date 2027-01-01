import type { Runtime } from '../config'
import { type Actor, actorFacts, isDelegated } from './actor-projection'
import { accessRankSql, activeInternalSql, requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import {
  type Audience,
  type AudienceState,
  audienceStateSql,
  auditAudience,
  checkGrantWrite,
  groupGrantsSql,
  parseGroupGrants,
  prepareAudience,
  replaceGroupGrants,
  requestedGroupGrantsSql,
} from './artefact-grants'
import {
  canTransferSql,
  checkArtefactId,
  checkSlug,
  diagnostic,
  liveHead,
  type Visibility,
} from './artefact-head'
import { auditGuarded, refusedChange } from './audit'
import { refuseInternalLevel } from './context-powers'
import {
  ExternalSharingError,
  externalOpeningGuard,
  openingRefusal,
  refusedOpening,
} from './external-sharing'
import { auditChange, type Member } from './index'
import { localAdministration } from './local-authority'

// What a review showed: the grants, and the version of the document, which every new revision or title advances.
type AudienceChange = Audience & { visibility?: Visibility; grantSnapshot?: string; updatedAt?: number }

// Check authority and any displayed grant identities before changes. A Manager can
// remove their own grant, and a stale form must not grant access to a reused slug.
const updateAudienceSql = `UPDATE artefacts AS a
  SET internal_access = CASE WHEN a.slug = ?5 AND a.deleted_at IS NULL AND `.concat(
  accessRankSql('a', '?6'),
  ' = 3 AND (?8 IS NULL OR ',
  groupGrantsSql('a', 'snapshot'),
  ` = ?8) AND (?9 IS NULL OR a.updated_at = ?9) THEN COALESCE(?1, a.internal_access) END,
    visibility = COALESCE(?2, a.visibility),
    updated_at = CASE WHEN a.internal_access <> ?1 OR a.visibility <> ?2
      OR (?7 IS NOT NULL AND `,
  groupGrantsSql('a'),
  ' <> ',
  requestedGroupGrantsSql('?7'),
  `) THEN MAX(?3, a.updated_at) ELSE a.updated_at END WHERE a.id = ?4`,
)
const auditVisibilitySql = `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
  SELECT ?1, ?2, ?3, 'artefact.visibility', a.id, json_object('visibility', ?4)
  FROM artefacts a WHERE a.id = ?5 AND a.slug = ?6 AND a.deleted_at IS NULL AND a.visibility <> ?4`

export async function setAudience(
  { env: { DB: db }, config }: Runtime,
  member: Member,
  slug: string,
  input: AudienceChange,
  expectedId?: string,
) {
  const audience = prepareAudience(input, config)
  const { internalAccess, visibility, groupsJson } = audience
  const { id } = await liveHead(db, member, slug, 'manager', expectedId)
  const now = Date.now()
  const write = { id, actorId: member.id, now }
  // First, against the audience before the change; it reads no `changes()`.
  const opening = externalOpeningGuard(db, config, member, id, { visibility, localGroups: groupsJson })
  const entries = [
    ...(internalAccess !== null || groupsJson !== null ? [auditAudience(db, write, audience)] : []),
    ...(visibility === null
      ? []
      : [db.prepare(auditVisibilitySql).bind(crypto.randomUUID(), now, member.id, visibility, id, slug)]),
  ]
  const first = opening ? 1 : 0
  const statements = [
    ...(opening ? [opening] : []),
    ...entries,
    db
      .prepare(updateAudienceSql)
      .bind(
        internalAccess,
        visibility,
        now,
        id,
        slug,
        member.id,
        groupsJson,
        input.grantSnapshot ?? null,
        input.updatedAt ?? null,
      ),
    ...(groupsJson === null ? [] : replaceGroupGrants(db, write, groupsJson)),
    db.prepare(audienceStateSql).bind(id),
  ]
  try {
    const results = await db.batch<AudienceState>(statements)
    const updated = results.at(-1)?.results[0]
    if (updated)
      return {
        visibility: updated.visibility,
        internalAccess: updated.internalAccess,
        groups: parseGroupGrants(updated.groupsJson),
        // Each kind of change writes its entry only when it changes something.
        changed: results.slice(first, first + entries.length).some(({ meta }) => meta.changes > 0),
      }
  } catch (error) {
    checkGrantWrite(error)
    if (refusedOpening(error)) {
      // The guard runs first: report a lost Manager rank or a replaced artefact before it.
      await liveHead(db, member, slug, 'manager', id)
      throw new ExternalSharingError()
    }
    if (!/NOT NULL constraint failed: artefacts\.internal_access\b/.test(diagnostic(error))) throw error
  }
  await liveHead(db, member, slug, 'manager', id)
  throw new ArtefactError('conflict', 'Artefact changed')
}

// Visibility alone, independent of the audience and of share links. Its guarded update re-checks the
// artefact ID, slug, liveness and the Manager rank under the same actor facts; an unchanged
// visibility writes nothing, so a delegated reference is never created for it.
export async function setVisibility(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  slug: string,
  visibility: Visibility,
  expectedId?: string,
  // Only a delegated request may name one, and is then refused whole.
  internalAccess?: unknown,
) {
  prepareAudience({ visibility })
  const { id } = await liveHead(db, actor, slug, 'manager', expectedId)
  refuseInternalLevel({ internalAccess })
  const facts = actorFacts(actor)
  const now = Date.now()
  const opening = externalOpeningGuard(db, config, actor, id, { visibility })
  try {
    await db.batch([
      ...(isDelegated(actor) ? [actor.delegated.ensure] : []),
      ...(opening ? [opening] : []),
      db
        .prepare(
          `UPDATE artefacts AS a SET visibility = CASE WHEN a.slug = ?3 AND a.deleted_at IS NULL AND `.concat(
            accessRankSql('a', '?5', facts === undefined ? undefined : '?6'),
            ' = 3 THEN ?1 END, updated_at = MAX(?2, a.updated_at) WHERE a.id = ?4 AND a.visibility <> ?1',
          ),
        )
        .bind(visibility, now, slug, id, actor.id, ...(facts === undefined ? [] : [facts])),
      auditGuarded(db, now, actor.id, 'artefact.visibility', { visibility }, id),
    ])
    return { visibility }
  } catch (error) {
    if (refusedOpening(error)) {
      await liveHead(db, actor, slug, 'manager', id)
      throw await openingRefusal(db, config, actor, id, { visibility })
    }
    // A refused rank aborts on the NOT NULL visibility; an unchanged one on the missing audit detail.
    if (
      !refusedChange(error) &&
      !/NOT NULL constraint failed: artefacts\.visibility\b/.test(diagnostic(error))
    )
      throw error
  }
  await liveHead(db, actor, slug, 'manager', id)
  const current = await db
    .prepare('SELECT visibility FROM artefacts WHERE id = ? AND slug = ? AND deleted_at IS NULL')
    .bind(id, slug)
    .first<Visibility>('visibility')
  if (current !== visibility) throw new ArtefactError('conflict', 'Artefact changed')
  return { visibility }
}

export type EligibleOwner = { id: string; name: string }

const transferTargetSql = (facts?: string) =>
  `SELECT a.id, a.title, a.owner_id AS ownerId, `.concat(
    accessRankSql('a', '?2', facts),
    ' AS rank, ',
    canTransferSql('a', '?2', facts),
    ' AS allowed FROM artefacts a WHERE a.slug = ?1 AND a.deleted_at IS NULL',
  )

// The live document whose ownership the actor may transfer.
export async function transferTarget(db: D1Database, actor: Actor, slug: string, expectedId?: string) {
  checkSlug(slug)
  requireMember(actor)
  const facts = actorFacts(actor)
  const row = await db
    .prepare(transferTargetSql(facts === undefined ? undefined : '?3'))
    .bind(slug, actor.id, ...(facts === undefined ? [] : [facts]))
    .first<{ id: string; title: string; ownerId: string; rank: number; allowed: number }>()
  if (!row) throw new ArtefactError('not_found', 'Artefact not found')
  requireArtefactAccess(row.rank, 'manager')
  if (!row.allowed) throw new ArtefactError('forbidden', 'Only the owner or an admin can transfer ownership')
  checkArtefactId(row, expectedId)
  return row
}

const transferSql = `UPDATE artefacts AS a SET owner_id = ?1, updated_at = MAX(?2, updated_at)
  WHERE a.id = ?3 AND a.slug = ?4 AND a.owner_id = ?5 AND a.deleted_at IS NULL AND `.concat(
  activeInternalSql('?1'),
  ' AND ',
  canTransferSql('a', '?6'),
)

// Standalone only, as the lists of `admin-lists.ts`: delegated, only the application says who may own a document
// (`delegated-transfer.ts`).
export async function transferArtefact(
  runtime: Runtime,
  member: Member,
  slug: string,
  newOwnerId: string,
  expectedOwnerId: string,
  expectedId: string,
) {
  const db = localAdministration(runtime)
  const { id, ownerId } = await transferTarget(db, member, slug, expectedId)
  if (ownerId !== expectedOwnerId) throw new ArtefactError('conflict', 'The artefact owner changed')
  if (newOwnerId === ownerId) throw new ArtefactError('invalid_input', 'Choose a different owner')
  const now = Date.now()
  const [changed, , recipient] = await db.batch<EligibleOwner>([
    db.prepare(transferSql).bind(newOwnerId, now, id, slug, expectedOwnerId, member.id),
    auditChange(db, now, member.id, 'artefact.transfer', { from: expectedOwnerId, to: newOwnerId }, id),
    db
      .prepare("SELECT id, name FROM members WHERE id = ? AND status = 'active' AND affiliation = 'internal'")
      .bind(newOwnerId),
  ])
  const owner = recipient.results[0]
  if (changed.meta.changes !== 1) {
    const current = await transferTarget(db, member, slug, expectedId)
    if (current.ownerId !== expectedOwnerId) throw new ArtefactError('conflict', 'The artefact owner changed')
    if (!owner) throw new ArtefactError('invalid_input', 'Choose an active internal member')
    throw new ArtefactError('conflict', 'Artefact changed')
  }
  return { owner: { ...owner, active: true } }
}

const eligibleOwnersSql = `SELECT m.id, m.name FROM members m
  WHERE m.status = 'active' AND m.affiliation = 'internal' AND instr(lower(m.name), lower(?1)) > 0
    AND EXISTS (SELECT 1 FROM artefacts a WHERE a.id = ?2 AND a.slug = ?3 AND a.deleted_at IS NULL
      AND a.owner_id <> m.id AND `.concat(
  canTransferSql('a', '?4'),
  ') ORDER BY lower(m.name), m.id LIMIT 50',
)

export async function listEligibleOwners(
  runtime: Runtime,
  member: Member,
  slug: string,
  expectedId?: string,
  query = '',
) {
  const db = localAdministration(runtime)
  const { id } = await transferTarget(db, member, slug, expectedId)
  const { results: owners } = await db
    .prepare(eligibleOwnersSql)
    .bind(query.trim().slice(0, 100), id, slug, member.id)
    .all<EligibleOwner>()
  return { owners }
}
