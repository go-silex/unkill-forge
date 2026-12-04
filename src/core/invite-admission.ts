import { activeInviteSql, inviteHasGroupsSql } from './invite-policy'

export function claimInvite(
  db: D1Database,
  inviteHash: string,
  provider: string,
  subject: string,
  flowGeneration: number,
) {
  const claimId = crypto.randomUUID()
  // Only the claim in this batch writes this audit marker; a consumed invite can never be reused.
  const claimed = 'EXISTS (SELECT 1 FROM audit_log WHERE id = ?2)'
  return [
    db
      .prepare(`UPDATE invites SET used_by = m.id, used_at = unixepoch('subsec') * 1000
        FROM identities i JOIN members m ON m.id = i.member_id
        WHERE token_hash = ? AND ${activeInviteSql('invites')}
          AND i.provider = ? AND i.subject = ? AND m.generation <= ?
          AND (m.status = 'pending' OR (m.status = 'active' AND m.affiliation = invites.affiliation
            AND ${inviteHasGroupsSql('invites')}))`)
      .bind(inviteHash, provider, subject, flowGeneration),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT ?2, used_at, used_by, 'invite.consume',
          json_object('id', token_hash, 'role', CASE WHEN role = 'admin' THEN 'admin' ELSE 'member' END,
            'affiliation', affiliation, 'groupIds',
            (SELECT json_group_array(group_id ORDER BY group_id) FROM invite_groups WHERE invite_hash = ?1))
        FROM invites WHERE token_hash = ?1 AND changes() = 1`)
      .bind(inviteHash, claimId),
    db
      .prepare(`UPDATE members SET (status, role, affiliation) = (
          SELECT 'active', CASE WHEN role = 'admin' THEN 'admin'
            WHEN affiliation = 'external' THEN 'viewer' ELSE 'publisher' END, affiliation
          FROM invites WHERE token_hash = ?1)
        WHERE id = (SELECT used_by FROM invites WHERE token_hash = ?1) AND status = 'pending' AND ${claimed}`)
      .bind(inviteHash, claimId),
    db
      .prepare(`INSERT INTO group_members (group_id, member_id, added_by, added_at)
        SELECT target.group_id, i.used_by, i.created_by, i.used_at
        FROM invite_groups target JOIN invites i ON i.token_hash = target.invite_hash
        WHERE i.token_hash = ?1 AND ${claimed} ON CONFLICT (group_id, member_id) DO NOTHING`)
      .bind(inviteHash, claimId),
  ]
}
