import type { Visit } from './visits'

export type ShareLinkMetadata = {
  id: string
  label: string | null
  createdAt: number
  lastUsedAt: number | null
  visits: number
  nonBotVisits: number
  firstVisitAt: number | null
  lastVisitAt: number | null
}

// Keyless share link fields; the query aliases `share_links` as `s`.
export const shareLinkColumns = `s.id, s.label, s.created_at AS createdAt, s.last_used_at AS lastUsedAt,
  s.visits, s.non_bot_visits AS nonBotVisits, s.first_visit_at AS firstVisitAt, s.last_visit_at AS lastVisitAt`

const shareUseInterval = 60_000

/** After a share file resolves: `last_used_at` at most once a minute. */
export function trackShareUse(
  db: D1Database,
  ctx: ExecutionContext,
  link: { id: string; lastUsedAt: number | null },
) {
  const now = Date.now()
  const cutoff = now - shareUseInterval
  if (link.lastUsedAt !== null && link.lastUsedAt > cutoff) return
  ctx.waitUntil(
    // Recheck the cutoff in D1 so parallel subresources cannot each write.
    db
      .prepare(`UPDATE share_links SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL
        AND (last_used_at IS NULL OR last_used_at <= ?)`)
      .bind(now, link.id, cutoff)
      .run()
      .catch(() => console.error('Forge share usage tracking failed')),
  )
}

// One visit after the response: the row and the totals advance together; a link removed meanwhile records nothing.
export function recordShareVisit(db: D1Database, ctx: ExecutionContext, id: string, visit: Visit) {
  const at = Date.now()
  ctx.waitUntil(
    db
      .batch([
        db
          .prepare(`INSERT INTO share_link_visits (share_link_id, at, country, referrer_host, bot, browser)
            SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM share_links WHERE id = ?1)`)
          .bind(id, at, visit.country, visit.referrerHost, visit.bot ? 1 : 0, visit.browser),
        // Batches can commit out of order: keep the earliest and latest times.
        db
          .prepare(`UPDATE share_links SET visits = visits + 1, non_bot_visits = non_bot_visits + ?3,
            first_visit_at = MIN(COALESCE(first_visit_at, ?2), ?2), last_visit_at = MAX(COALESCE(last_visit_at, ?2), ?2)
            WHERE id = ?1 AND changes() = 1`)
          .bind(id, at, visit.bot ? 0 : 1),
      ])
      .catch(() => console.error('Forge share visit tracking failed')),
  )
}
