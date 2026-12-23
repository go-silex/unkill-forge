import type { Config, Runtime } from '../config'
import { type Actor, isDelegated } from './actor-projection'
import { requireArtefactAccess, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkArtefactId, checkSlug, guardedActor, liveHead, tooLarge } from './artefact-head'
import { auditGuarded, refusedChange } from './audit'
import { externalOpeningGuard, openingRefusal, refusedOpening } from './external-sharing'
import { hashSecret } from './index'
import { generateShareKey, sealShareKey, unsealShareKey, validShareKey } from './share-keys'
import { type ShareLinkMetadata, shareLinkColumns } from './share-usage'

// The one owner of share-link management. Every decision reads the operation's actor, and every write
// checks again in its own statement, with the same facts, the artefact ID, slug, liveness, Manager rank
// and the active links it relies on. A refused write aborts its whole batch (`auditGuarded`), and the
// decision is read again to report it. Anonymous delivery by key never comes through here.

const maxActiveShareLinks = 100

export class AccessConfirmationError extends ArtefactError {
  constructor(readonly activeLinks: number) {
    super('conflict', `Confirm revocation of all active share links (current count: ${activeLinks})`)
  }
}

export async function shareLinkMetadata(
  db: D1Database,
  artefactId: string,
  actor: Actor,
  includeCreator: boolean,
) {
  const guarded = guardedActor(actor, 'a', 3)
  const { results } = await db
    .prepare(
      'SELECT '.concat(
        shareLinkColumns,
        includeCreator ? ', m.name AS creator' : '',
        ' FROM share_links s JOIN artefacts a ON a.id = s.artefact_id',
        includeCreator ? ' JOIN members m ON m.id = s.created_by' : '',
        ' WHERE s.artefact_id = ?1 AND s.revoked_at IS NULL AND a.deleted_at IS NULL AND ',
        guarded.rank,
        ' = 3 ORDER BY s.created_at DESC, s.id LIMIT ?2',
      ),
    )
    .bind(artefactId, maxActiveShareLinks, ...guarded.values)
    .all<ShareLinkMetadata & { creator?: string }>()
  return results
}

function shareUrl(origin: string, slug: string, key: string) {
  return `${origin}/s/${slug}/${key}/`
}

export async function createShareLink(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  { slug, label, key: suppliedKey }: { slug: string; label?: string; key?: unknown },
  expectedId?: string,
) {
  const artefact = await liveHead(db, actor, slug, 'manager', expectedId)
  if (suppliedKey !== undefined) requireMember(actor, 'admin')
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
  const guarded = guardedActor(actor, 'a', 10)
  // After the guarded insert and its entry: every new share link is a new route.
  const opening = externalOpeningGuard(db, config, actor, artefact.id, { link: true })
  try {
    await db.batch([
      ...guarded.first,
      db
        .prepare(
          `INSERT INTO share_links (id, artefact_id, label, key_hash, key_sealed, created_by, created_at)
          SELECT ?1, a.id, ?2, ?3, ?4, ?10, ?5 FROM artefacts a
          WHERE a.id = ?6 AND a.slug = ?7 AND a.deleted_at IS NULL AND `.concat(
            guarded.rank,
            ' = 3 AND (NOT ?9 OR ',
            guarded.admin,
            `) AND NOT EXISTS (
              SELECT 1 FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL LIMIT 1 OFFSET ?8
            ) ON CONFLICT(key_hash) DO NOTHING`,
          ),
        )
        .bind(
          id,
          label ?? null,
          keyHash,
          sealed,
          now,
          artefact.id,
          slug,
          maxActiveShareLinks - 1,
          Number(suppliedKey !== undefined),
          ...guarded.values,
        ),
      auditGuarded(db, now, actor.id, 'share.create', { id }, artefact.id),
      ...(opening ? [opening] : []),
    ])
    return { id, url: shareUrl(config.readOrigin, slug, key) }
  } catch (error) {
    if (refusedOpening(error)) throw await openingRefusal(db, config, actor, artefact.id, { link: true })
    if (!refusedChange(error)) throw error
  }
  await liveHead(db, actor, slug, 'manager', artefact.id)
  if (suppliedKey !== undefined) {
    const current = guardedActor(actor, 'a', 1)
    const admin = await db
      .prepare('SELECT 1 WHERE '.concat(current.admin))
      .bind(...current.values)
      .first()
    if (!admin) throw new ArtefactError('forbidden', 'Only an admin can supply a share key')
  }
  const keyExists = await db.prepare('SELECT 1 FROM share_links WHERE key_hash = ?').bind(keyHash).first()
  if (keyExists) throw new ArtefactError('conflict', 'Share key is unavailable')
  throw tooLarge('Active share link count', maxActiveShareLinks)
}

export async function listShareLinks(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  expectedId?: string,
) {
  const { id } = await liveHead(db, actor, slug, 'manager', expectedId)
  return { shareLinks: await shareLinkMetadata(db, id, actor, false) }
}

// Delegated, only a Manager learns that a link exists: anyone else gets one answer, whether it is
// active, revoked or unknown.
export function managedLink<T extends { rank: number }>(
  actor: Actor,
  link: T | null | undefined,
  notFound: string,
) {
  if (!link || link.rank === 0 || (link.rank < 3 && isDelegated(actor)))
    throw new ArtefactError('not_found', notFound)
  requireArtefactAccess(link.rank, 'manager')
  return link
}

// A link belongs to one artefact for life, so its ID alone names the document whatever its slug.
async function activeLink(
  db: D1Database,
  actor: Actor,
  id: string,
  slug?: string,
  expectedId?: string,
  reveal = false,
) {
  requireMember(actor)
  const guarded = guardedActor(actor, 'a', 5)
  const link = await db
    .prepare(
      "SELECT s.artefact_id AS artefactId, CASE WHEN ?4 THEN s.key_sealed ELSE '' END AS sealed, a.slug, ".concat(
        guarded.rank,
        ` AS rank FROM share_links s JOIN artefacts a ON a.id = s.artefact_id
        WHERE s.id = ?1 AND s.revoked_at IS NULL AND a.deleted_at IS NULL AND (?2 IS NULL OR a.slug = ?2)
          AND (?3 IS NULL OR a.id = ?3)`,
      ),
    )
    .bind(id, slug ?? null, expectedId ?? null, Number(reveal), ...guarded.values)
    .first<{ artefactId: string; sealed: string; slug: string; rank: number }>()
  return managedLink(actor, link, 'Share link not found')
}

// Opens the sealed key that one statement read together with its decision.
export async function openShareUrl(
  config: Config,
  link: { id: string; artefactId: string; slug: string; sealed: string },
) {
  const key = await unsealShareKey(config.sealKey, link.id, link.artefactId, link.sealed)
  return shareUrl(config.readOrigin, link.slug, key)
}

export async function getShareLink(
  { env: { DB: db }, config }: Runtime,
  actor: Actor,
  id: string,
  slug?: string,
  expectedId?: string,
) {
  const link = await activeLink(db, actor, id, slug, expectedId, true)
  return { url: await openShareUrl(config, { ...link, id }) }
}

export async function revokeShareLink(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  id: string,
  slug?: string,
  expectedId?: string,
) {
  const { artefactId } = await activeLink(db, actor, id, slug, expectedId)
  const now = Date.now()
  const guarded = guardedActor(actor, 'a', 5)
  try {
    await db.batch([
      ...guarded.first,
      db
        .prepare(
          `UPDATE share_links SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL AND artefact_id = ?3
          AND EXISTS (SELECT 1 FROM artefacts a WHERE a.id = ?3 AND a.deleted_at IS NULL
            AND (?4 IS NULL OR a.slug = ?4) AND `.concat(guarded.rank, ' = 3)'),
        )
        .bind(now, id, artefactId, slug ?? null, ...guarded.values),
      auditGuarded(db, now, actor.id, 'share.revoke', { id }, artefactId),
    ])
    return {}
  } catch (error) {
    if (!refusedChange(error)) throw error
  }
  await activeLink(db, actor, id, slug, expectedId)
  throw new ArtefactError('conflict', 'Share link changed')
}

const activeCountSql = '(SELECT COUNT(*) FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL)'

// Refuses a confirmation of any other number of active links than the current one.
async function checkConfirmedCount(
  db: D1Database,
  actor: Actor,
  slug: string,
  expectedId: string,
  confirmedCount: number,
) {
  const guarded = guardedActor(actor, 'a', 2)
  const row = await db
    .prepare(
      'SELECT a.id, '.concat(
        guarded.rank,
        ' AS rank, ',
        activeCountSql,
        ' AS count FROM artefacts a WHERE a.slug = ?1 AND a.deleted_at IS NULL',
      ),
    )
    .bind(slug, ...guarded.values)
    .first<{ id: string; rank: number; count: number }>()
  if (!row) throw new ArtefactError('not_found', 'Artefact not found')
  requireArtefactAccess(row.rank, 'manager')
  checkArtefactId(row, expectedId)
  if (row.count !== confirmedCount) throw new AccessConfirmationError(row.count)
}

export async function revokeAllShareLinks(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  expectedId: string,
  confirmedCount: number,
) {
  requireMember(actor)
  checkSlug(slug)
  if (!Number.isSafeInteger(confirmedCount) || confirmedCount < 0 || confirmedCount > maxActiveShareLinks)
    throw new ArtefactError('invalid_input', 'Invalid share link count')
  await checkConfirmedCount(db, actor, slug, expectedId, confirmedCount)
  if (confirmedCount === 0) return { revoked: 0 }
  const now = Date.now()
  const guarded = guardedActor(actor, 'a', 5)
  try {
    await db.batch([
      ...guarded.first,
      db
        .prepare(
          `UPDATE share_links SET revoked_at = ?1 WHERE revoked_at IS NULL AND artefact_id = (
          SELECT a.id FROM artefacts a WHERE a.slug = ?2 AND a.id = ?3 AND a.deleted_at IS NULL AND `.concat(
            guarded.rank,
            ' = 3 AND ',
            activeCountSql,
            ' = ?4)',
          ),
        )
        .bind(now, slug, expectedId, confirmedCount, ...guarded.values),
      auditGuarded(
        db,
        now,
        actor.id,
        'share.revoke_all',
        { count: confirmedCount },
        expectedId,
        confirmedCount,
      ),
    ])
    return { revoked: confirmedCount }
  } catch (error) {
    if (!refusedChange(error)) throw error
  }
  // No link was touched: report what changed since the confirmation was checked.
  await checkConfirmedCount(db, actor, slug, expectedId, confirmedCount)
  throw new ArtefactError('conflict', 'Share links changed')
}
