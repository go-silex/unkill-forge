import type { Runtime } from '../config'
import {
  accessRankSql,
  activeInternalSql,
  type InternalAccess,
  internalAccessValues,
  requireArtefactAccess,
  requireMember,
} from './artefact-access'
import { ArtefactError } from './artefact-error'
import {
  canTransferSql,
  checkArtefactId,
  checkSlug,
  liveAdminSql,
  liveHead,
  type Visibility,
} from './artefact-head'
import {
  type ArtefactOwner,
  artefactOwner,
  artefactOwnerColumns,
  type OwnerColumns,
} from './artefact-queries'
import { auditChange, type Member } from './index'
import { trimLookahead } from './pagination'

export type Audience = { internalAccess?: InternalAccess }
type AudienceChange = Audience & { visibility?: Visibility }

export function validateAudience({ internalAccess, visibility }: AudienceChange) {
  if (internalAccess !== undefined && !internalAccessValues.includes(internalAccess))
    throw new ArtefactError('invalid_input', 'Invalid internal access')
  if (visibility !== undefined && visibility !== 'private' && visibility !== 'public')
    throw new ArtefactError('invalid_input', 'Invalid visibility')
}

const auditAudienceSql = `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
  SELECT ?1, ?2, ?3, 'artefact.audience', a.id,
    json_object('before', json_object('internalAccess', a.internal_access), 'after', json_object('internalAccess', ?4))
  FROM artefacts a WHERE a.id = ?5 AND a.slug = ?6 AND a.deleted_at IS NULL AND a.internal_access <> ?4
  AND `.concat(accessRankSql('a', '?3'), ' = 3')

export function auditAudience(
  db: D1Database,
  now: number,
  actorId: string,
  id: string,
  slug: string,
  access: InternalAccess,
) {
  return db.prepare(auditAudienceSql).bind(crypto.randomUUID(), now, actorId, access, id, slug)
}

const updateAudienceSql = `UPDATE artefacts AS a SET internal_access = COALESCE(?1, a.internal_access),
  visibility = COALESCE(?2, a.visibility), updated_at = CASE
    WHEN a.internal_access <> ?1 OR a.visibility <> ?2 THEN MAX(?3, a.updated_at) ELSE a.updated_at END
  WHERE a.id = ?4 AND a.slug = ?5 AND a.deleted_at IS NULL AND `.concat(
  accessRankSql('a', '?6'),
  ` = 3
  RETURNING internal_access AS internalAccess, visibility`,
)
const auditVisibilitySql = `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
  SELECT ?1, ?2, ?3, 'artefact.visibility', a.id, json_object('visibility', ?4)
  FROM artefacts a WHERE a.id = ?5 AND a.slug = ?6 AND a.deleted_at IS NULL AND a.visibility <> ?4
  AND `.concat(accessRankSql('a', '?3'), ' = 3')

export async function setAudience(
  { env: { DB: db } }: Runtime,
  member: Member,
  slug: string,
  { internalAccess, visibility }: AudienceChange,
  expectedId?: string,
) {
  validateAudience({ internalAccess, visibility })
  const { id } = await liveHead(db, member, slug, 'manager', expectedId)
  const now = Date.now()
  const batch = []
  if (internalAccess !== undefined) batch.push(auditAudience(db, now, member.id, id, slug, internalAccess))
  if (visibility !== undefined)
    batch.push(db.prepare(auditVisibilitySql).bind(crypto.randomUUID(), now, member.id, visibility, id, slug))
  batch.push(
    db.prepare(updateAudienceSql).bind(internalAccess ?? null, visibility ?? null, now, id, slug, member.id),
  )
  const updated = (await db.batch<{ internalAccess: InternalAccess; visibility: Visibility }>(batch)).at(-1)
    ?.results[0]
  if (!updated) {
    await liveHead(db, member, slug, 'manager', id)
    throw new ArtefactError('conflict', 'Artefact changed')
  }
  return updated
}

export async function setVisibility(
  runtime: Runtime,
  member: Member,
  slug: string,
  visibility: Visibility,
  expectedId?: string,
) {
  const result = await setAudience(runtime, member, slug, { visibility }, expectedId)
  return { visibility: result.visibility }
}

export type EligibleOwner = { id: string; name: string }
export type InactiveOwnerArtefact = {
  id: string
  slug: string
  title: string
  updatedAt: number
  owner: ArtefactOwner
}

const transferTargetSql = `SELECT a.id, a.owner_id AS ownerId, `.concat(
  accessRankSql('a', '?2'),
  ' AS rank, ',
  canTransferSql('a', '?2'),
  ' AS allowed FROM artefacts a WHERE a.slug = ?1 AND a.deleted_at IS NULL',
)

async function transferTarget(db: D1Database, member: Member, slug: string, expectedId?: string) {
  checkSlug(slug)
  requireMember(member)
  const row = await db
    .prepare(transferTargetSql)
    .bind(slug, member.id)
    .first<{ id: string; ownerId: string; rank: number; allowed: number }>()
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

export async function transferArtefact(
  { env: { DB: db } }: Runtime,
  member: Member,
  slug: string,
  newOwnerId: string,
  expectedOwnerId: string,
  expectedId: string,
) {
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
  { env: { DB: db } }: Runtime,
  member: Member,
  slug: string,
  expectedId?: string,
  query = '',
) {
  const { id } = await transferTarget(db, member, slug, expectedId)
  const { results: owners } = await db
    .prepare(eligibleOwnersSql)
    .bind(query.trim().slice(0, 100), id, slug, member.id)
    .all<EligibleOwner>()
  return { owners }
}

const inactiveOwnersSql = `SELECT a.id, a.slug, a.title, a.updated_at AS updatedAt, `.concat(
  artefactOwnerColumns,
  ` FROM artefacts a JOIN members owner ON owner.id = a.owner_id
    WHERE a.deleted_at IS NULL AND (owner.status <> 'active' OR owner.affiliation <> 'internal')
      AND a.slug > ?1 AND `,
  liveAdminSql('?2'),
  ' ORDER BY a.slug LIMIT 51',
)

export async function listInactiveOwners({ env: { DB: db } }: Runtime, member: Member, cursor = '') {
  requireMember(member, 'admin')
  const { results } = await db
    .prepare(inactiveOwnersSql)
    .bind(cursor, member.id)
    .all<Omit<InactiveOwnerArtefact, 'owner'> & OwnerColumns>()
  const last = trimLookahead(results, 50)
  return {
    artefacts: results.map(
      ({ ownerId, ownerName, ownerActive, ...row }): InactiveOwnerArtefact => ({
        ...row,
        owner: artefactOwner({ ownerId, ownerName, ownerActive }),
      }),
    ),
    nextCursor: last?.slug,
  }
}
