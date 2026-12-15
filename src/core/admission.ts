import { denyExternalAdmin } from './external-admin'
import type { Member } from './index'
import { claimInvite } from './invite-admission'
import { applyProviderMembership, type ProviderMembership } from './provider-membership'

type Admission = ProviderMembership & {
  provider: string
  subject: string
  name: string
  email: string | null
  emailVerified: boolean
  adminEmails: readonly string[]
  bootstrapAdmin?: boolean
  autoJoin: boolean
  accessRequests: boolean
  inviteHash: string | null
  flowGeneration: number
  flowCreatedAt: number
  sid: string | null
  authTime: number
  sessionHash: string
  expiresAt: number
  now: number
}

type Result = Member | 'refused' | 'claim-denied' | 'invalid-session'

function bootstrapAction({ affiliation, email, emailVerified, bootstrapAdmin, adminEmails }: Admission) {
  if (affiliation === 'external' || !emailVerified || !email) return null
  if (bootstrapAdmin) return 'member.bootstrap.oidc'
  return adminEmails.includes(email.toLowerCase()) ? 'member.bootstrap' : null
}

export async function startIdentitySession(db: D1Database, input: Admission): Promise<Result> {
  const { provider, subject, name, email, emailVerified, now, affiliation, accessRequests } = input
  const { flowGeneration, flowCreatedAt, sid, sessionHash } = input
  // Nominative routes are not an invitation admission path.
  const inviteHash = input.bootstrapAdmin ? null : input.inviteHash
  const id = crypto.randomUUID()
  const proof = crypto.randomUUID()
  const bootstrap = bootstrapAction(input)
  const bootstrapAudit = bootstrap ? crypto.randomUUID() : null
  const queries = [
    ...(affiliation === 'external' ? denyExternalAdmin(db, provider, subject, now) : []),
    db
      .prepare(`WITH candidate AS (
        SELECT ?1 = 'member.bootstrap.oidc'
          OR (?1 = 'member.bootstrap'
            AND NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'member.bootstrap')
            AND NOT EXISTS (SELECT 1 FROM members WHERE role = 'admin' AND status = 'active')) AS bootstrap
      )
      INSERT INTO members (id, kind, name, email, role, affiliation, status, created_at)
      SELECT ?, 'human', ?, ?, CASE WHEN bootstrap THEN 'admin' ELSE 'viewer' END, COALESCE(?, 'internal'),
        CASE WHEN bootstrap THEN 'active' ELSE 'pending' END, ? FROM candidate
      WHERE (bootstrap OR ?) AND NOT EXISTS (SELECT 1 FROM identities WHERE provider = ? AND subject = ?)
        AND NOT EXISTS (SELECT 1 FROM identity_cutovers WHERE source_provider = ? AND source_subject = ?)
        AND NOT EXISTS (SELECT 1 FROM identity_revocations r WHERE r.provider = ? AND r.received_at >= ?
          AND ((r.sid IS NULL AND r.subject = ?) OR (r.sid = ? AND (r.subject IS NULL OR r.subject = ?))))`)
      .bind(
        bootstrap ?? '',
        id,
        name,
        email,
        affiliation,
        now,
        +(accessRequests || input.autoJoin || inviteHash !== null),
        provider,
        subject,
        provider,
        subject,
        provider,
        flowCreatedAt,
        subject,
        sid,
        subject,
      ),
    db
      .prepare(`INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
      SELECT ?, ?, id, ?, ?, ? FROM members WHERE id = ?`)
      .bind(provider, subject, email, +emailVerified, now, id),
    ...(bootstrap
      ? [
          db
            .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT ?, ?, id, ?, json_object('provider', ?, 'affiliation', affiliation)
        FROM members WHERE id = ? AND role = 'admin'`)
            .bind(bootstrapAudit, now, bootstrap, provider, id),
        ]
      : []),
    ...(inviteHash === null
      ? []
      : claimInvite(db, {
          inviteHash,
          provider,
          subject,
          sid,
          flowGeneration,
          flowCreatedAt,
          checkedAt: now,
          affiliation,
          newMemberId: id,
        })),
    ...(input.autoJoin
      ? [
          db
            .prepare(`UPDATE members SET role = CASE affiliation
      WHEN 'external' THEN 'viewer' ELSE 'publisher' END, status = 'active' WHERE id = ? AND status = 'pending'`)
            .bind(id),
        ]
      : []),
    db
      .prepare(`INSERT INTO sessions
        (id_hash, member_id, provider, subject, sid, auth_time, created_at, validated_at, expires_at, generation)
      SELECT ?, m.id, i.provider, i.subject, ?, ?, ?, ?, ?, m.generation
      FROM identities i JOIN members m ON m.id = i.member_id
      WHERE i.provider = ? AND i.subject = ? AND i.last_login_at <= ? AND m.generation <= ?
        AND (m.status = 'active' OR (? AND m.status = 'pending')) AND (m.role <> 'admin' OR ? IS NOT 'external')
        AND NOT EXISTS (SELECT 1 FROM identity_revocations r WHERE r.provider = i.provider AND r.received_at >= ?
          AND ((r.sid IS NULL AND r.subject = i.subject)
            OR (r.sid = ? AND (r.subject IS NULL OR r.subject = i.subject))))`)
      .bind(
        sessionHash,
        sid,
        input.authTime,
        now,
        now,
        input.expiresAt,
        provider,
        subject,
        now,
        flowGeneration,
        +accessRequests,
        affiliation,
        flowCreatedAt,
        sid,
      ),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?, ?, member_id, 'session.start', json_object('provider', provider) FROM sessions WHERE id_hash = ?`)
      .bind(proof, now, sessionHash),
    ...applyProviderMembership(db, proof, provider, input, now),
    db
      .prepare(`UPDATE identities SET email = ?, email_verified = ?, last_login_at = ?
      WHERE member_id = (SELECT member_id FROM audit_log WHERE id = ?)`)
      .bind(email, +emailVerified, now, proof),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?, ?, m.id, 'member.join', json_object('provider', ?, 'affiliation', m.affiliation)
      FROM members m JOIN sessions s ON s.member_id = m.id WHERE m.id = ? AND s.id_hash = ?
      AND NOT EXISTS (SELECT 1 FROM audit_log WHERE id = ?)`)
      .bind(crypto.randomUUID(), now, provider, id, sessionHash, bootstrapAudit),
    // A provisional member exists only inside this batch when an invite fails and requests are closed.
    ...(!accessRequests && inviteHash !== null && !input.autoJoin
      ? [
          db
            .prepare(`DELETE FROM identities WHERE member_id = ? AND NOT EXISTS
        (SELECT 1 FROM sessions WHERE id_hash = ?)`)
            .bind(id, sessionHash),
          db
            .prepare(
              `DELETE FROM members WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE id_hash = ?)`,
            )
            .bind(id, sessionHash),
        ]
      : []),
    db
      .prepare(`SELECT m.id, m.kind, m.name, m.email, CASE WHEN m.role = 'admin' THEN 'admin' ELSE 'member' END AS role,
        m.affiliation, m.status, EXISTS (SELECT 1 FROM sessions WHERE id_hash = ?) AS started
      FROM identities i JOIN members m ON m.id = i.member_id WHERE i.provider = ? AND i.subject = ?`)
      .bind(sessionHash, provider, subject),
  ]
  const admitted = (await db.batch<Member & { started: number }>(queries)).at(-1)?.results[0]
  if (!admitted || admitted.status === 'removed' || (!accessRequests && admitted.status === 'pending'))
    return 'refused'
  if (admitted.role === 'admin' && affiliation === 'external') return 'claim-denied'
  if (!admitted.started) return 'invalid-session'
  const { started: _, ...member } = admitted
  return member
}
