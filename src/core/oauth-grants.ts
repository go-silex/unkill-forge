import type { Grant, Member } from './index'

// An OAuth grant ends once no client has refreshed it for this long. Revocation records must outlive
// it: daily maintenance derives their retention from this value.
export const grantIdleSeconds = 90 * 24 * 3_600

// Credential validity alone: identity, generation and revocations. Delegated mode stops here; the
// operation's facts, not the local status, decide what the actor may do.
export const grantCredentialSource = `FROM members m
    JOIN identities i ON m.id = i.member_id WHERE m.id = ? AND i.provider = ? AND i.subject = ?
    AND m.generation = ?
    AND NOT EXISTS (SELECT 1 FROM identity_revocations r WHERE r.provider = i.provider AND r.received_at >= ?
      AND ((r.sid IS NULL AND r.subject = i.subject) OR (r.sid = ? AND (r.subject IS NULL OR r.subject = i.subject))))
    AND NOT EXISTS (SELECT 1 FROM oauth_code_replays WHERE grant_id = ?)
    AND NOT EXISTS (SELECT 1 FROM oauth_grant_revocations WHERE grant_id = ?)`
export const liveGrantSource = grantCredentialSource.concat(" AND m.status = 'active'")

export function grantBindings(grant: Grant, grantId: string) {
  return [
    grant.memberId,
    grant.provider,
    grant.subject,
    grant.generation,
    grant.grantedAt,
    grant.sid,
    grantId,
    grantId,
  ]
}

const grantMemberColumns = `SELECT m.id, m.kind, m.name, m.email, CASE WHEN m.role = 'admin' THEN 'admin' ELSE 'member' END AS role,
    m.affiliation, m.status `

// Delegated, only the grant's validity counts (`grantCredentialSource`).
export function grantMember(
  db: D1Database,
  grant: Grant,
  grantId: string,
  delegated = false,
): Promise<Member | null> {
  return db
    .prepare(grantMemberColumns + (delegated ? grantCredentialSource : liveGrantSource))
    .bind(...grantBindings(grant, grantId))
    .first<Member>()
}

// A recorded revocation refuses the grant on every later check. The earliest revocation time is kept.
export async function recordGrantRevocation(db: D1Database, grantId: string, now: number): Promise<void> {
  await db
    .prepare('INSERT OR IGNORE INTO oauth_grant_revocations (grant_id, revoked_at) VALUES (?, ?)')
    .bind(grantId, now)
    .run()
}

// Those of these grants that the database refuses, whatever the provider's KV records still say.
export async function endedGrants(db: D1Database, grantIds: readonly string[]): Promise<Set<string>> {
  const { results } = await db
    .prepare(`SELECT value AS id FROM json_each(?)
      WHERE value IN (SELECT grant_id FROM oauth_grant_revocations)
        OR value IN (SELECT grant_id FROM oauth_code_replays)`)
    .bind(JSON.stringify(grantIds))
    .all<{ id: string }>()
  return new Set(results.map(({ id }) => id))
}

function codeReplayStatement(db: D1Database, grantId: string): D1PreparedStatement {
  return db
    .prepare(`INSERT OR IGNORE INTO oauth_code_replays (grant_id)
      SELECT grant_id FROM oauth_code_redemptions WHERE grant_id = ?`)
    .bind(grantId)
}

export async function recordAuthorizationCodeReplay(db: D1Database, grantId: string): Promise<void> {
  await codeReplayStatement(db, grantId).run()
}

export async function redeemAuthorizationCode(
  db: D1Database,
  grantId: string,
  now: number,
): Promise<boolean> {
  const [, reservation] = await db.batch([
    codeReplayStatement(db, grantId),
    db
      .prepare(`INSERT OR IGNORE INTO oauth_code_redemptions (grant_id, redeemed_at)
        SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM oauth_code_replays WHERE grant_id = ?)`)
      .bind(grantId, now, grantId),
  ])
  return reservation?.meta.changes === 1
}

export async function releaseAuthorizationCode(db: D1Database, grantId: string): Promise<boolean> {
  const { meta } = await db
    .prepare(`DELETE FROM oauth_code_redemptions WHERE grant_id = ?
      AND NOT EXISTS (SELECT 1 FROM oauth_code_replays WHERE grant_id = ?)`)
    .bind(grantId, grantId)
    .run()
  return meta.changes === 1
}
