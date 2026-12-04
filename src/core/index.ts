import { base64url } from 'jose'
import type { Provider } from '../config'
import { auditChange } from './audit'
import { applyProviderMembership, type ProviderMembership } from './provider-membership'

export { auditChange } from './audit'

export type Role = 'member' | 'admin'
export type Affiliation = 'internal' | 'external'
export type Member = {
  id: string
  kind: 'human' | 'bot'
  name: string
  email: string | null
  role: Role
  affiliation: Affiliation
  status: 'pending' | 'active' | 'removed'
}
type FlowKey = { stateHash: string; browserHash: string; provider: string }
type ConsumedFlow = {
  returnPath: string
  sessionHash: string | null
  retryLoginHint: string | null
  createdAt: number
  inviteHash: string | null
  generation: number
}
type PendingFlow = FlowKey & Omit<ConsumedFlow, 'generation'> & { expiresAt: number }
export type BrowserSession = {
  idHash: string
  provider: string
  subject: string
  loginHint: string
  sid: string | null
  validatedAt: number
  expiresAt: number
  generation: number
  member: Member
}
export type Grant = {
  memberId: string
  provider: string
  subject: string
  sid: string | null
  grantedAt: number
  generation: number
}

const encoder = new TextEncoder()

export function randomSecret(): string {
  return base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
}

export async function hashSecret(value: string): Promise<string> {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
}

export async function putFlow(db: D1Database, flow: PendingFlow): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM login_flows WHERE expires_at <= ?').bind(flow.createdAt),
    db
      .prepare(`INSERT INTO login_flows
        (state_hash, browser_hash, provider, return_path, session_hash, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        flow.stateHash,
        flow.browserHash,
        flow.provider,
        flow.returnPath,
        flow.sessionHash,
        flow.createdAt,
        flow.expiresAt,
      ),
    ...(flow.inviteHash === null && flow.retryLoginHint === null
      ? []
      : [
          db
            .prepare(
              'UPDATE login_flow_metadata SET invite_hash = ?, retry_login_hint = ? WHERE state_hash = ?',
            )
            .bind(flow.inviteHash, flow.retryLoginHint, flow.stateHash),
        ]),
  ])
}

export async function consumeFlow(
  db: D1Database,
  key: FlowKey & { now: number },
): Promise<ConsumedFlow | null> {
  const [flow] = await db.batch<ConsumedFlow>([
    db
      .prepare(`SELECT return_path AS returnPath, session_hash AS sessionHash, created_at AS createdAt,
        retry_login_hint AS retryLoginHint,
        invite_hash AS inviteHash, COALESCE(generation, 0) AS generation
        FROM login_flows f LEFT JOIN login_flow_metadata m USING (state_hash)
        WHERE f.state_hash = ? AND browser_hash = ? AND provider = ? AND expires_at > ?`)
      .bind(key.stateHash, key.browserHash, key.provider, key.now),
    db
      .prepare(
        `DELETE FROM login_flows WHERE state_hash = ? AND browser_hash = ? AND provider = ? AND expires_at > ?`,
      )
      .bind(key.stateHash, key.browserHash, key.provider, key.now),
  ])
  return flow.results[0] ?? null
}

export async function readSession(
  db: D1Database,
  idHash: string,
  now: number,
): Promise<BrowserSession | null> {
  const row = await db
    .prepare(`SELECT s.id_hash AS idHash, s.provider, s.subject, sid, validated_at AS validatedAt, expires_at AS expiresAt,
    COALESCE(CASE WHEN i.email_verified = 1 THEN i.email END, s.subject) AS loginHint,
    m.id, m.kind, m.name, m.email, CASE WHEN m.role = 'admin' THEN 'admin' ELSE 'member' END AS role,
    m.affiliation, m.status, m.generation
    FROM sessions s JOIN members m ON s.member_id = m.id
    LEFT JOIN identities i ON i.member_id = m.id AND i.provider = s.provider AND i.subject = s.subject
    WHERE s.id_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL AND m.status <> 'removed'
    AND s.generation = m.generation`)
    .bind(idHash, now)
    .first<Omit<BrowserSession, 'member'> & Member>()
  if (!row) return null
  const { id, kind, name, email, role, affiliation, status, ...session } = row
  return { ...session, member: { id, kind, name, email, role, affiliation, status } }
}

export function sessionIsFresh(provider: Provider, session: BrowserSession, now: number) {
  return (
    provider.type !== 'oidc' ||
    provider.revalidateAfterMinutes === 0 ||
    now - session.validatedAt < provider.revalidateAfterMinutes * 60_000
  )
}

export async function revalidateSession(
  db: D1Database,
  session: Pick<BrowserSession, 'idHash' | 'provider' | 'subject' | 'sid'> &
    ProviderMembership & { now: number; flowCreatedAt: number; accessRequests: boolean },
): Promise<'revalidated' | 'claim-denied' | 'stale'> {
  const { idHash, provider, subject, sid, now, flowCreatedAt } = session
  const proof = crypto.randomUUID()
  const results = await db.batch([
    db
      .prepare(`UPDATE sessions SET sid = COALESCE(?, sid), validated_at = ?
      WHERE id_hash = ? AND provider = ? AND subject = ? AND expires_at > ? AND revoked_at IS NULL AND validated_at <= ?
      AND EXISTS (SELECT 1 FROM members m JOIN identities i ON i.member_id = m.id WHERE m.id = sessions.member_id
        AND (m.status = 'active' OR (? AND m.status = 'pending')) AND m.generation = sessions.generation
        AND i.last_login_at <= ? AND (m.role <> 'admin' OR ? IS NOT 'external'))
      AND NOT EXISTS (SELECT 1 FROM identity_revocations r WHERE r.provider = ? AND r.received_at >= ?
        AND ((r.sid IS NULL AND r.subject = ?) OR (r.sid = ? AND (r.subject IS NULL OR r.subject = ?))))`)
      .bind(
        sid,
        now,
        idHash,
        provider,
        subject,
        now,
        flowCreatedAt,
        +session.accessRequests,
        flowCreatedAt,
        session.affiliation,
        provider,
        flowCreatedAt,
        subject,
        sid,
        subject,
      ),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?, ?, member_id, 'session.revalidate', '{}' FROM sessions WHERE id_hash = ? AND changes() = 1`)
      .bind(proof, now, idHash),
    ...applyProviderMembership(db, proof, provider, session, now),
    db
      .prepare(
        'UPDATE identities SET last_login_at = ? WHERE member_id = (SELECT member_id FROM audit_log WHERE id = ?)',
      )
      .bind(now, proof),
    ...(session.affiliation === 'external'
      ? [
          db
            .prepare(`SELECT 1 FROM sessions s JOIN members m ON m.id = s.member_id
            WHERE s.id_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL AND m.role = 'admin'
              AND m.status = 'active' AND m.generation = s.generation`)
            .bind(idHash, now),
        ]
      : []),
  ])
  if (results[0].meta.changes === 1) return 'revalidated'
  return session.affiliation === 'external' && results.at(-1)?.results.length ? 'claim-denied' : 'stale'
}

export async function revokeSession(db: D1Database, idHash: string, now: number): Promise<void> {
  await db.batch([
    db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL')
      .bind(now, idHash),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?, ?, member_id, 'session.end', '{}' FROM sessions WHERE id_hash = ? AND changes() = 1`)
      .bind(crypto.randomUUID(), now, idHash),
  ])
}

export async function recordRevocation(
  db: D1Database,
  input: { provider: string; jti: string; subject: string | null; sid: string | null; now: number },
): Promise<boolean> {
  const { provider, jti, subject, sid, now } = input
  const [result] = await db.batch([
    db
      .prepare(`INSERT INTO identity_revocations (provider, jti, subject, sid, received_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
      .bind(provider, jti, subject, sid, now),
    auditChange(db, now, null, 'identity.revoke', { provider, by: sid === null ? 'subject' : 'sid' }),
    db
      .prepare(`UPDATE sessions SET revoked_at = ? WHERE provider = ? AND revoked_at IS NULL AND changes() = 1
      AND ((? IS NULL AND subject = ?) OR (sid = ? AND (? IS NULL OR subject = ?)))`)
      .bind(now, provider, sid, subject, sid, subject, subject),
  ])
  return result.meta.changes === 1
}

export function activeMember(db: D1Database, memberId: string): Promise<Member | null> {
  return db
    .prepare(`SELECT id, kind, name, email, CASE WHEN role = 'admin' THEN 'admin' ELSE 'member' END AS role,
      affiliation, status FROM members WHERE id = ? AND status = 'active'`)
    .bind(memberId)
    .first<Member>()
}
