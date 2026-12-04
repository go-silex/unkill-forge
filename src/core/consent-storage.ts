import type { BrowserSession } from './index'

const consentLifetime = 5 * 60_000
const expiryBatchSize = 16
const instanceCapacity = 256
const memberCapacity = 8

export async function putConsent(
  db: D1Database,
  tokenHash: string,
  session: Pick<BrowserSession, 'idHash' | 'member'>,
  request: string,
  now: number,
): Promise<boolean> {
  const [, insert] = await db.batch([
    db
      .prepare(`DELETE FROM oauth_consents WHERE rowid IN (
        SELECT rowid FROM oauth_consents INDEXED BY oauth_consents_expiry
        WHERE expires_at <= ? ORDER BY expires_at, rowid LIMIT ?
      )`)
      .bind(now, expiryBatchSize),
    // Below the instance cap, this window contains every resident row. Drive the member
    // check from that same window, not from the member's potentially many sessions.
    db
      .prepare(`WITH resident AS MATERIALIZED (
        SELECT session_hash FROM oauth_consents INDEXED BY oauth_consents_session LIMIT ?1
      )
      INSERT INTO oauth_consents (token_hash, session_hash, request_url, expires_at)
      SELECT ?2, ?3, ?4, ?5
      WHERE CASE WHEN (SELECT count(*) FROM resident) < ?1 THEN NOT EXISTS (
        SELECT 1 FROM resident CROSS JOIN sessions ON sessions.id_hash = resident.session_hash
        WHERE sessions.member_id = ?6 LIMIT 1 OFFSET ?7
      ) ELSE 0 END`)
      .bind(
        instanceCapacity,
        tokenHash,
        session.idHash,
        request,
        now + consentLifetime,
        session.member.id,
        memberCapacity - 1,
      ),
  ])
  return insert.meta.changes === 1
}

export function consumeConsent(
  db: D1Database,
  tokenHash: string,
  sessionHash: string,
  now: number,
): Promise<string | null> {
  return db
    .prepare(
      'DELETE FROM oauth_consents WHERE token_hash = ? AND session_hash = ? AND expires_at > ? RETURNING request_url',
    )
    .bind(tokenHash, sessionHash, now)
    .first<string>('request_url')
}
