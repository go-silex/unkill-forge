import { resetMemberCredentials } from './member-credentials'

export function denyExternalAdmin(
  db: D1Database,
  provider: string,
  subject: string,
  now: number,
  origin?: { source: string },
) {
  const proof = crypto.randomUUID()
  return [
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?, ?, NULL, 'identity.revoke',
        CASE WHEN ? IS NULL THEN json_object('id', m.id, 'provider', i.provider, 'by', 'external-admin')
          ELSE json_object('id', m.id, 'provider', i.provider, 'by', 'external-admin', 'source', ?) END
      FROM identities i JOIN members m ON m.id = i.member_id
      WHERE i.provider = ? AND i.subject = ? AND m.status = 'active' AND m.role = 'admin'`)
      .bind(proof, now, origin?.source ?? null, origin?.source ?? null, provider, subject),
    ...resetMemberCredentials(db, proof, now),
  ]
}
