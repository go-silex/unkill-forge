import type { Affiliation, BrowserSession, Member, Role } from './index'
import { type LocalRuntime, localAdministration } from './local-authority'
import {
  activeInternalHumanAdmin,
  effectiveHumanAdminSession,
  resetMemberCredentials,
} from './member-credentials'

export type MemberChange = 'admit' | 'role' | 'affiliation' | 'remove' | 'reinstate'

export async function applyMemberChange(
  runtime: LocalRuntime,
  source: { kind: 'human'; actor: string } | { kind: 'bot'; session: BrowserSession },
  id: string,
  action: MemberChange,
  now: number,
  kind: Member['kind'],
  expected?: 'pending' | 'active',
  role?: Role,
  affiliation?: Affiliation,
  githubProviders: readonly string[] = [],
): Promise<boolean> {
  const db = localAdministration(runtime)
  const actor = source.kind === 'human' ? source.actor : source.session.member.id
  const session = source.kind === 'bot' ? source.session : undefined
  const auditId = crypto.randomUUID()
  const [result] = await db.batch([
    // Bots cannot access Manage, so they cannot replace the last active human administrator.
    db
      .prepare(`UPDATE members SET
      status = CASE ?1 WHEN 'remove' THEN 'removed' WHEN 'admit' THEN 'active' WHEN 'reinstate' THEN 'active' ELSE status END,
      role = CASE WHEN ?1 = 'remove' AND kind = 'bot' THEN 'publisher' WHEN ?1 = 'remove' THEN role
        WHEN ?2 = 'admin' OR (?2 IS NULL AND role = 'admin') THEN 'admin'
        WHEN COALESCE(?7, affiliation) = 'external' THEN 'viewer' ELSE 'publisher' END,
      affiliation = COALESCE(?7, affiliation), removed_at = CASE WHEN ?1 = 'remove' THEN ?3 ELSE removed_at END
      WHERE id = ?4 AND kind = ?8 AND EXISTS (SELECT 1 FROM members actor WHERE actor.id = ?5
        AND actor.status = 'active' AND actor.role = 'admin' AND actor.affiliation = 'internal'
        AND (?8 <> 'bot' OR ?1 NOT IN ('role', 'remove') OR (${effectiveHumanAdminSession('?9', '?10')})))
      AND (?8 <> 'bot' OR ?1 <> 'role' OR affiliation = 'internal')
      AND (?1 = 'role' AND status = 'active' AND ?2 IS NOT NULL
        AND (?8 <> 'bot' AND (?2 <> 'admin' OR role <> 'admin')
          OR ?8 = 'bot' AND ((?2 = 'admin' AND role <> 'admin') OR (?2 = 'member' AND role = 'admin')))
        OR ?1 = 'affiliation' AND status = 'active' AND ?7 <> affiliation
        OR ?1 = 'admit' AND status = 'pending' AND ?2 IS NOT NULL AND ?7 IS NOT NULL
        OR ?1 = 'remove' AND status <> 'removed' OR ?1 = 'reinstate' AND status = 'removed')
      AND NOT (COALESCE(?2, role) = 'admin' AND COALESCE(?7, affiliation) = 'external')
      AND (?6 IS NULL OR status = ?6)
      AND NOT (${activeInternalHumanAdmin('members')} AND (?1 = 'remove' OR ?2 IS 'member')
        AND NOT EXISTS (SELECT 1 FROM members other WHERE other.id <> ?4 AND ${activeInternalHumanAdmin('other')}))
      RETURNING id`)
      .bind(
        action,
        role ?? null,
        now,
        id,
        actor,
        expected ?? null,
        affiliation ?? null,
        kind,
        session?.generation ?? null,
        session?.idHash ?? null,
      ),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?, ?, ?, ?, ? WHERE changes() = 1`)
      .bind(auditId, now, actor, `member.${action}`, JSON.stringify({ id, role, affiliation })),
    // Administrator-issued invites stop working when the creator is no longer an active administrator.
    // Attribute their automatic revocations to the administrator who changed the member.
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2),
        substr('89ab', 1 + (random() & 3), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6)))),
        ?, ?, 'invite.revoke', json_object('id', token_hash)
      FROM invites WHERE created_by = ? AND group_manager = 0 AND used_at IS NULL AND changes() = 1
      AND NOT EXISTS (SELECT 1 FROM members creator
        WHERE creator.id = invites.created_by AND creator.status = 'active' AND creator.role = 'admin')`)
      .bind(now, actor, id),
    db
      .prepare(`DELETE FROM invites WHERE created_by = ? AND group_manager = 0 AND used_at IS NULL AND changes() > 0
      AND NOT EXISTS (SELECT 1 FROM members creator
        WHERE creator.id = invites.created_by AND creator.status = 'active' AND creator.role = 'admin')`)
      .bind(id),
    ...((kind === 'bot' && action === 'role') ||
    (role === 'admin' && (action === 'admit' || action === 'role'))
      ? resetMemberCredentials(db, auditId, now, kind === 'bot' ? undefined : githubProviders)
      : []),
  ])
  // D1's change count also includes credential revocations from member triggers.
  return result.results.length === 1
}
