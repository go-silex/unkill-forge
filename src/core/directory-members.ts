import { denyExternalAdmin } from './external-admin'
import type { Affiliation } from './index'
import { type LocalRuntime, localAdministration } from './local-authority'
import { activeInternalHumanAdmin } from './member-credentials'

export type DirectoryMemberInput = {
  name: string
  email?: string | null
  affiliation: Affiliation
  status: 'active' | 'removed'
  role?: 'member' | 'admin'
}

export type DirectoryMemberResult =
  | { error: 'identity_retired' | 'admin_cannot_be_external' | 'last_admin_protected' | 'admin_not_allowed' }
  | {
      memberId: string
      subject: string
      name: string
      affiliation: Affiliation
      status: 'active' | 'removed'
      role: 'admin' | 'member'
      created: boolean
    }
  | { memberId: null; subject: string; status: 'removed'; created: false }

export async function upsertDirectoryMember(
  runtime: LocalRuntime,
  provider: string,
  subject: string,
  input: DirectoryMemberInput,
  now: number,
): Promise<DirectoryMemberResult> {
  const db = localAdministration(runtime)
  if (input.role === 'admin') return { error: 'admin_not_allowed' }
  const id = crypto.randomUUID()
  const createdProof = crypto.randomUUID()
  const changedProof = crypto.randomUUID()
  const results = await db.batch([
    ...(input.affiliation === 'external'
      ? denyExternalAdmin(db, provider, subject, now, { source: provider })
      : []),
    db
      .prepare(`INSERT INTO members (id, kind, name, email, role, status, created_at, created_by, affiliation)
      SELECT ?3, 'human', ?4, ?5, CASE ?6 WHEN 'internal' THEN 'publisher' ELSE 'viewer' END, 'active', ?7, NULL, ?6
      WHERE ?8 = 'active' AND NOT EXISTS (SELECT 1 FROM identities WHERE provider = ?1 AND subject = ?2)
      AND NOT EXISTS (SELECT 1 FROM identity_cutovers WHERE source_provider = ?1 AND source_subject = ?2)`)
      .bind(provider, subject, id, input.name, input.email ?? null, input.affiliation, now, input.status),
    db
      .prepare(`INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
      SELECT ?1, ?2, ?3, ?4, 0, 0 WHERE EXISTS (SELECT 1 FROM members WHERE id = ?3)`)
      .bind(provider, subject, id, input.email ?? null),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?1, ?2, NULL, 'member.directory.create', json_object('id', ?3, 'source', ?4, 'subject', ?5)
      WHERE changes() = 1`)
      .bind(createdProof, now, id, provider, subject),
    db
      .prepare(`INSERT INTO directory_member_mutation (member_id, provider)
      SELECT m.id, ?1 FROM identities i JOIN members m ON m.id = i.member_id
      WHERE i.provider = ?1 AND i.subject = ?2 AND m.kind = 'human' AND m.id <> ?3`)
      .bind(provider, subject, id),
    // A pending browser session must not gain access when the directory activates its member.
    db
      .prepare(`UPDATE members SET name = ?3, email = ?4, affiliation = ?5, status = ?6,
      generation = CASE WHEN status = 'pending' AND ?6 = 'active'
        THEN (SELECT MAX(generation) + 1 FROM members) ELSE generation END,
      role = CASE WHEN role = 'admin' AND (status = 'active' OR ?6 = 'removed') THEN 'admin'
        WHEN ?5 = 'internal' THEN 'publisher' ELSE 'viewer' END,
      removed_at = CASE WHEN ?6 = 'removed' THEN COALESCE(removed_at, ?7) ELSE NULL END
      WHERE EXISTS (SELECT 1 FROM identities i WHERE i.member_id = members.id AND i.provider = ?1 AND i.subject = ?2)
      AND NOT EXISTS (SELECT 1 FROM identity_cutovers c WHERE c.source_provider = ?1 AND c.source_subject = ?2)
      AND kind = 'human' AND id <> ?8
      AND NOT (role = 'admin' AND ?5 = 'external')
      AND NOT (${activeInternalHumanAdmin('members')} AND ?6 = 'removed'
        AND NOT EXISTS (SELECT 1 FROM members other WHERE other.id <> members.id
          AND ${activeInternalHumanAdmin('other')}))
      AND (name IS NOT ?3 OR email IS NOT ?4 OR affiliation IS NOT ?5 OR status IS NOT ?6
        OR (?6 = 'active' AND role <> 'admin'
          AND role <> CASE ?5 WHEN 'internal' THEN 'publisher' ELSE 'viewer' END))
      RETURNING id`)
      .bind(provider, subject, input.name, input.email ?? null, input.affiliation, input.status, now, id),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT ?1, ?2, NULL, CASE ?3 WHEN 'removed' THEN 'member.remove' ELSE 'member.directory' END,
        json_object('id', (SELECT member_id FROM identities WHERE provider = ?4 AND subject = ?5),
          'source', ?4, 'subject', ?5)
      WHERE changes() = 1`)
      .bind(changedProof, now, input.status, provider, subject),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
      SELECT lower(hex(randomblob(16))), ?1, NULL, 'invite.revoke', json_object('id', token_hash, 'source', ?4)
      FROM invites WHERE created_by = (SELECT json_extract(detail_json, '$.id') FROM audit_log WHERE id = ?2)
        AND used_at IS NULL AND ?3 = 'removed'`)
      .bind(now, changedProof, input.status, provider),
    db
      .prepare(`DELETE FROM invites WHERE created_by = (SELECT json_extract(detail_json, '$.id') FROM audit_log WHERE id = ?1)
      AND used_at IS NULL AND ?2 = 'removed'`)
      .bind(changedProof, input.status),
    db
      .prepare(`DELETE FROM directory_member_mutation WHERE member_id IN
      (SELECT member_id FROM identities WHERE provider = ?1 AND subject = ?2)`)
      .bind(provider, subject),
    db
      .prepare(`SELECT m.id, m.name, m.affiliation, m.status, m.role,
      EXISTS (SELECT 1 FROM audit_log WHERE id = ?3) AS created,
      (m.role = 'admin' AND ?4 = 'external') AS denied,
      EXISTS (SELECT 1 FROM identity_cutovers WHERE source_provider = ?1 AND source_subject = ?2) AS retired
      FROM (SELECT 1) LEFT JOIN identities i ON i.provider = ?1 AND i.subject = ?2
      LEFT JOIN members m ON m.id = i.member_id AND m.kind = 'human'`)
      .bind(provider, subject, createdProof, input.affiliation),
  ])
  const row = results[results.length - 1].results[0] as {
    id: string | null
    name: string
    affiliation: Affiliation
    status: 'active' | 'removed'
    role: string
    created: number
    denied: number
    retired: number
  }
  if (row.retired) return { error: 'identity_retired' }
  if (row.denied) return { error: 'admin_cannot_be_external' }
  if (!row.id) return { memberId: null, subject, status: 'removed', created: false }
  if (input.status === 'removed' && row.status === 'active' && row.role === 'admin')
    return { error: 'last_admin_protected' }
  return {
    memberId: row.id,
    subject,
    name: row.name,
    affiliation: row.affiliation,
    status: row.status,
    role: row.role === 'admin' ? 'admin' : 'member',
    created: !!row.created,
  }
}
