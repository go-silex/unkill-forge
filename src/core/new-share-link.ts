import type { Config } from '../config'
import type { Actor } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { guardedActor } from './artefact-head'
import { auditGuarded } from './audit'
import { hashSecret } from './index'
import { generateShareKey, sealShareKey } from './share-keys'

export const maxActiveShareLinks = 100

export function shareUrl(origin: string, slug: string, key: string) {
  return `${origin}/s/${slug}/${key}/`
}

// A new link and the statements that write it, for a batch of its own or for one that also changes the
// audience. `insert` stays together: its entry aborts the batch when the live document, the Manager rank
// or the number of active links refuses the link. The caller adds the guard of the route it opens.
export async function newShareLink(
  db: D1Database,
  config: Config,
  actor: Actor,
  artefact: { id: string; slug: string },
  { label, key: suppliedKey }: { label?: string; key?: string } = {},
) {
  const key = suppliedKey ?? generateShareKey()
  const id = crypto.randomUUID()
  const now = Date.now()
  const [keyHash, sealed] = await Promise.all([
    hashSecret(key),
    sealShareKey(config.sealKey, id, artefact.id, key),
  ])
  const guarded = guardedActor(actor, 'a', 10)
  return {
    id,
    url: shareUrl(config.readOrigin, artefact.slug, key),
    keyHash,
    first: guarded.first,
    insert: [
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
          artefact.slug,
          maxActiveShareLinks - 1,
          Number(suppliedKey !== undefined),
          ...guarded.values,
        ),
      auditGuarded(db, now, actor.id, 'share.create', { id }, artefact.id),
    ],
  }
}

export class ShareLinkLimitError extends ArtefactError {
  constructor() {
    super('too_large', `Active share link count exceeds the configured limit of ${maxActiveShareLinks}`)
  }
}

// Reports why a batch refused a link for a Manager of the live document, when it is the number of links.
export async function requireShareLinkRoom(db: D1Database, artefactId: string) {
  const full = await db
    .prepare('SELECT 1 FROM share_links WHERE artefact_id = ? AND revoked_at IS NULL LIMIT 1 OFFSET ?')
    .bind(artefactId, maxActiveShareLinks - 1)
    .first()
  if (full) throw new ShareLinkLimitError()
}
