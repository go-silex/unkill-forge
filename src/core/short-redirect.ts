import type { Runtime } from '../config'
import { unsealShareKey } from './share-keys'
import { isShortCode } from './short-links'
import type { Visit } from './visits'

export async function resolveShortLink({ env: { DB: db }, config }: Runtime, code: string) {
  if (!isShortCode(code)) return { kind: 'not-found' } as const
  const link = await db
    .prepare(`SELECT l.id, l.target_url AS url, s.id AS shareId, s.key_sealed AS sealed, s.artefact_id AS artefactId,
      a.slug FROM short_links l
      LEFT JOIN share_links s ON s.id = l.share_link_id AND s.revoked_at IS NULL
      LEFT JOIN artefacts a ON a.id = s.artefact_id AND a.deleted_at IS NULL WHERE l.code = ?`)
    .bind(code)
    .first<{
      id: string
      url: string | null
      shareId: string
      sealed: string
      artefactId: string
      slug: string | null
    }>()
  if (!link) return { kind: 'not-found' } as const
  if (link.url !== null) return { kind: 'redirect', id: link.id, location: link.url } as const
  if (link.slug === null) return { kind: 'expired' } as const
  const key = await unsealShareKey(config.sealKey, link.shareId, link.artefactId, link.sealed)
  return { kind: 'redirect', id: link.id, location: `${config.readOrigin}/s/${link.slug}/${key}/` } as const
}

// The visit row and the totals advance together; a link deleted meanwhile records nothing.
export function recordShortLinkVisit(db: D1Database, id: string, visit: Visit, at: number) {
  return db.batch([
    db
      .prepare(`INSERT INTO short_link_visits (short_link_id, at, country, referrer_host, bot, browser)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM short_links WHERE id = ?1)`)
      .bind(id, at, visit.country, visit.referrerHost, visit.bot ? 1 : 0, visit.browser),
    db
      .prepare(`UPDATE short_links SET visits = visits + 1, non_bot_visits = non_bot_visits + ?2
        WHERE id = ?1 AND changes() = 1`)
      .bind(id, visit.bot ? 0 : 1),
  ])
}
