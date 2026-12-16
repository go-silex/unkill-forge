import { activeInviteSql, inviteHasGroupsSql } from './invite-policy'

type InviteAttempt = {
  inviteHash: string
  provider: string
  subject: string
  sid: string | null
  flowGeneration: number
  flowCreatedAt: number
  checkedAt: number
  affiliation: 'internal' | 'external' | null
  directorySync?: boolean
  newMemberId: string
}

export function claimInvite(db: D1Database, attempt: InviteAttempt) {
  const {
    inviteHash,
    provider,
    subject,
    sid,
    flowGeneration,
    flowCreatedAt,
    checkedAt,
    affiliation,
    directorySync,
    newMemberId,
  } = attempt
  const claimId = crypto.randomUUID()
  // Only the claim in this batch writes this audit marker; a consumed invite can never be reused.
  const claimed = 'EXISTS (SELECT 1 FROM audit_log WHERE id = ?2)'
  return [
    db
      .prepare(`UPDATE invites SET used_by = m.id, used_at = unixepoch('subsec') * 1000
        FROM identities i JOIN members m ON m.id = i.member_id
        WHERE token_hash = ?1 AND ${activeInviteSql('invites')}
          AND i.provider = ?2 AND i.subject = ?3 AND m.generation <= ?4 AND i.last_login_at <= ?9
          AND (m.role <> 'admin' OR (m.id <> ?6 AND ?7 IS NOT 'external'))
          AND NOT EXISTS (SELECT 1 FROM identity_revocations r WHERE r.provider = ?2 AND r.received_at >= ?5
            AND ((r.sid IS NULL AND r.subject = ?3) OR (r.sid = ?8 AND (r.subject IS NULL OR r.subject = ?3))))
          AND (m.status = 'pending'
            AND (invites.role <> 'admin' OR ?7 IS NOT 'external')
            AND (invites.group_manager = 0 OR COALESCE(?7, invites.affiliation) = invites.affiliation)
            OR (m.status = 'active' AND (CASE WHEN ?10 THEN m.affiliation ELSE COALESCE(?7, m.affiliation) END) = invites.affiliation
              AND NOT (i.last_login_at = 0 AND NOT EXISTS (
                SELECT 1 FROM identity_cutovers c WHERE c.member_id = m.id))
              AND ${inviteHasGroupsSql('invites')}))`)
      .bind(
        inviteHash,
        provider,
        subject,
        flowGeneration,
        flowCreatedAt,
        newMemberId,
        affiliation,
        sid,
        checkedAt,
        +!!directorySync,
      ),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT ?2, used_at, used_by, 'invite.consume',
          json_object('id', token_hash, 'role', CASE WHEN invites.role = 'admin' THEN 'admin' ELSE 'member' END,
            'affiliation', CASE WHEN ?4 AND m.status = 'active' THEN m.affiliation ELSE COALESCE(?3, invites.affiliation) END, 'groupIds',
            (SELECT json_group_array(g.id ORDER BY g.id) FROM invite_groups target JOIN groups g ON g.id = target.group_id
              WHERE target.invite_hash = ?1 AND g.affiliation =
                CASE WHEN ?4 AND m.status = 'active' THEN m.affiliation ELSE COALESCE(?3, invites.affiliation) END))
        FROM invites JOIN members m ON m.id = invites.used_by WHERE token_hash = ?1 AND changes() = 1`)
      .bind(inviteHash, claimId, affiliation, +!!directorySync),
    db
      .prepare(`UPDATE members SET (status, role, affiliation) = (
          SELECT 'active', CASE WHEN role = 'admin' THEN 'admin'
            WHEN COALESCE(?3, affiliation) = 'external' THEN 'viewer' ELSE 'publisher' END, COALESCE(?3, affiliation)
          FROM invites WHERE token_hash = ?1)
        WHERE id = (SELECT used_by FROM invites WHERE token_hash = ?1) AND status = 'pending' AND ${claimed}`)
      .bind(inviteHash, claimId, affiliation),
    db
      .prepare(`INSERT INTO group_members (group_id, member_id, added_by, added_at)
        SELECT target.group_id, i.used_by, i.created_by, i.used_at
        FROM invite_groups target JOIN invites i ON i.token_hash = target.invite_hash
        JOIN groups g ON g.id = target.group_id JOIN members m ON m.id = i.used_by
        WHERE i.token_hash = ?1 AND ${claimed} AND g.affiliation =
          CASE WHEN ?4 AND m.status = 'active' THEN m.affiliation ELSE COALESCE(?3, i.affiliation) END
          AND g.provider IS NULL AND g.status = 'active'
        ON CONFLICT (group_id, member_id) DO NOTHING`)
      .bind(inviteHash, claimId, affiliation, +!!directorySync),
  ]
}
