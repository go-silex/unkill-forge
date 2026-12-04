import type { Runtime } from '../config'
import { accessRankSql, requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkArtefactId, checkSlug, liveAdminSql, liveHead, tooLarge } from './artefact-head'
import { auditChange, hashSecret, type Member } from './index'
import { generateShareKey, sealShareKey, unsealShareKey, validShareKey } from './share-keys'
import { type ShareLinkMetadata, shareLinkColumns } from './share-usage'

const maxActiveShareLinks = 100

export class AccessConfirmationError extends ArtefactError {
  constructor(readonly activeLinks: number) {
    super('conflict', `Confirm revocation of all active share links (current count: ${activeLinks})`)
  }
}

const shareListFilter = ` WHERE s.artefact_id = ?1 AND s.revoked_at IS NULL AND a.deleted_at IS NULL
  AND `.concat(accessRankSql('a', '?2'), ' = 3 ORDER BY s.created_at DESC, s.id LIMIT ?3')
const shareListSource = ' FROM share_links s JOIN artefacts a ON a.id = s.artefact_id'
const listSql = 'SELECT '.concat(shareLinkColumns, shareListSource, shareListFilter)
const listWithCreatorsSql = 'SELECT '.concat(
  shareLinkColumns,
  ', m.name AS creator',
  shareListSource,
  ' JOIN members m ON m.id = s.created_by',
  shareListFilter,
)

export async function shareLinkMetadata(
  db: D1Database,
  artefactId: string,
  memberId: string,
  includeCreator: boolean,
) {
  const { results } = await db
    .prepare(includeCreator ? listWithCreatorsSql : listSql)
    .bind(artefactId, memberId, maxActiveShareLinks)
    .all<ShareLinkMetadata & { creator?: string }>()
  return results
}

function shareUrl(origin: string, slug: string, key: string) {
  return `${origin}/s/${slug}/${key}/`
}

const createSql =
  `INSERT INTO share_links (id, artefact_id, label, key_hash, key_sealed, created_by, created_at)
  SELECT ?1, a.id, ?2, ?3, ?4, ?6, ?5 FROM artefacts a
  WHERE a.id = ?7 AND a.slug = ?8 AND a.deleted_at IS NULL AND `.concat(
    accessRankSql('a', '?6'),
    ` = 3
    AND (NOT ?10 OR `,
    liveAdminSql('?6'),
    `) AND NOT EXISTS (
      SELECT 1 FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL LIMIT 1 OFFSET ?9
    ) ON CONFLICT(key_hash) DO NOTHING`,
  )

export async function createShareLink(
  { env: { DB: db }, config }: Runtime,
  member: Member,
  { slug, label, key: suppliedKey }: { slug: string; label?: string; key?: unknown },
  expectedId?: string,
) {
  const artefact = await liveHead(db, member, slug, 'manager', expectedId)
  if (suppliedKey !== undefined) requireMember(member, 'admin')
  if (suppliedKey !== undefined && (typeof suppliedKey !== 'string' || !validShareKey(suppliedKey))) {
    throw new ArtefactError('invalid_input', 'Share keys must contain 16–128 URL-safe characters')
  }
  const key = suppliedKey ?? generateShareKey()
  const id = crypto.randomUUID()
  const now = Date.now()
  const [keyHash, sealed] = await Promise.all([
    hashSecret(key),
    sealShareKey(config.sealKey, id, artefact.id, key),
  ])
  const [insert] = await db.batch([
    db
      .prepare(createSql)
      .bind(
        id,
        label ?? null,
        keyHash,
        sealed,
        now,
        member.id,
        artefact.id,
        slug,
        maxActiveShareLinks - 1,
        Number(suppliedKey !== undefined),
      ),
    auditChange(db, now, member.id, 'share.create', { id }, artefact.id),
  ])
  if (insert.meta.changes !== 1) {
    await liveHead(db, member, slug, 'manager', artefact.id)
    if (
      suppliedKey !== undefined &&
      !(await db
        .prepare('SELECT 1 WHERE '.concat(liveAdminSql('?1')))
        .bind(member.id)
        .first())
    )
      throw new ArtefactError('forbidden', 'Only an admin can supply a share key')
    const keyExists = await db.prepare('SELECT 1 FROM share_links WHERE key_hash = ?').bind(keyHash).first()
    if (keyExists) throw new ArtefactError('conflict', 'Share key is unavailable')
    throw tooLarge('Active share link count', maxActiveShareLinks)
  }
  return { id, url: shareUrl(config.readOrigin, slug, key) }
}

export async function listShareLinks({ env: { DB: db } }: Runtime, member: Member, slug: string) {
  const { id } = await liveHead(db, member, slug, 'manager')
  return { shareLinks: await shareLinkMetadata(db, id, member.id, false) }
}

const activeLinkSql =
  "SELECT s.artefact_id AS artefactId, CASE WHEN ?5 THEN s.key_sealed ELSE '' END AS sealed, a.slug, ".concat(
    accessRankSql('a', '?3'),
    ` AS rank FROM share_links s JOIN artefacts a ON a.id = s.artefact_id
  WHERE s.id = ?1 AND s.revoked_at IS NULL AND a.deleted_at IS NULL AND (?2 IS NULL OR a.slug = ?2)
    AND (?4 IS NULL OR a.id = ?4)`,
  )

async function activeLink(
  db: D1Database,
  member: Member,
  id: string,
  slug?: string,
  expectedId?: string,
  reveal = false,
) {
  requireMember(member)
  const link = await db
    .prepare(activeLinkSql)
    .bind(id, slug ?? null, member.id, expectedId ?? null, Number(reveal))
    .first<{ artefactId: string; sealed: string; slug: string; rank: number }>()
  if (!link || link.rank === 0) throw new ArtefactError('not_found', 'Share link not found')
  requireArtefactAccess(link.rank, 'manager')
  return link
}

export async function getShareLink(
  { env: { DB: db }, config }: Runtime,
  member: Member,
  id: string,
  slug?: string,
  expectedId?: string,
) {
  const link = await activeLink(db, member, id, slug, expectedId, true)
  const key = await unsealShareKey(config.sealKey, id, link.artefactId, link.sealed)
  return { url: shareUrl(config.readOrigin, link.slug, key) }
}

const revokeSql = `UPDATE share_links SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL
  AND EXISTS (SELECT 1 FROM artefacts a WHERE a.id = ?3 AND a.deleted_at IS NULL AND (?4 IS NULL OR a.slug = ?4)
    AND `.concat(accessRankSql('a', '?5'), ' = 3)')

export async function revokeShareLink(
  { env: { DB: db } }: Runtime,
  member: Member,
  id: string,
  slug?: string,
  expectedId?: string,
) {
  const { artefactId } = await activeLink(db, member, id, slug, expectedId)
  const now = Date.now()
  const [update] = await db.batch([
    db.prepare(revokeSql).bind(now, id, artefactId, slug ?? null, member.id),
    auditChange(db, now, member.id, 'share.revoke', { id }, artefactId),
  ])
  if (update.meta.changes !== 1) {
    await activeLink(db, member, id, slug, expectedId)
    throw new ArtefactError('conflict', 'Share link changed')
  }
  return {}
}

const revokeAllSql = `UPDATE share_links SET revoked_at = ?5 WHERE revoked_at IS NULL AND artefact_id = (
  SELECT a.id FROM artefacts a WHERE a.slug = ?1 AND a.id = ?3 AND a.deleted_at IS NULL AND `.concat(
  accessRankSql('a', '?2'),
  ` = 3
    AND (SELECT COUNT(*) FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL) = ?4
)`,
)
const activeCountSql =
  `SELECT id, rank, (SELECT COUNT(*) FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL)
  AS count FROM (SELECT a.id, `.concat(
    accessRankSql('a', '?2'),
    ` AS rank FROM artefacts a
    WHERE a.slug = ?1 AND a.deleted_at IS NULL) a`,
  )

export async function revokeAllShareLinks(
  { env: { DB: db } }: Runtime,
  member: Member,
  slug: string,
  expectedId: string,
  confirmedCount: number,
) {
  requireMember(member)
  checkSlug(slug)
  if (!Number.isSafeInteger(confirmedCount) || confirmedCount < 0 || confirmedCount > maxActiveShareLinks)
    throw new ArtefactError('invalid_input', 'Invalid share link count')
  const now = Date.now()
  // Read the conflict state and guard the count within the same transaction. No links are touched on mismatch.
  const [before] = await db.batch<{ id: string; rank: number; count: number }>([
    db.prepare(activeCountSql).bind(slug, member.id),
    db.prepare(revokeAllSql).bind(slug, member.id, expectedId, confirmedCount, now),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
      SELECT ?, ?, ?, 'share.revoke_all', ?, ? WHERE changes() > 0`)
      .bind(crypto.randomUUID(), now, member.id, expectedId, JSON.stringify({ count: confirmedCount })),
  ])
  const row = before.results[0]
  if (!row) throw new ArtefactError('not_found', 'Artefact not found')
  requireArtefactAccess(row.rank, 'manager')
  checkArtefactId(row, expectedId)
  if (row.count !== confirmedCount) throw new AccessConfirmationError(row.count)
  return { revoked: confirmedCount }
}
