import type { Affiliation } from './index'

export type ProviderMembership = {
  affiliation: Affiliation | null
  groups: string[] | null
}

// The unique audit ID is written only if this batch started or revalidated the session.
export function applyProviderMembership(
  db: D1Database,
  proof: string,
  provider: string,
  { affiliation, groups }: ProviderMembership,
  now: number,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []
  if (affiliation !== null) {
    statements.push(
      db
        .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT ?, ?, NULL, 'member.affiliation', json_object('id', m.id, 'affiliation', ?, 'provider', ?)
        FROM audit_log proof JOIN members m ON m.id = proof.member_id
        WHERE proof.id = ? AND m.affiliation <> ? AND m.role <> 'admin'`)
        .bind(crypto.randomUUID(), now, affiliation, provider, proof, affiliation),
      // The member triggers clean up incompatible groups, managers and API tokens.
      db
        .prepare(`UPDATE members SET affiliation = ?, role = CASE ? WHEN 'external' THEN 'viewer' ELSE 'publisher' END
        WHERE id = (SELECT member_id FROM audit_log WHERE id = ?) AND affiliation <> ? AND role <> 'admin'`)
        .bind(affiliation, affiliation, proof, affiliation),
    )
  }
  if (groups !== null) {
    const claims = JSON.stringify(groups)
    statements.push(
      db
        .prepare(`WITH member AS (
          SELECT m.id, m.affiliation FROM audit_log proof JOIN members m ON m.id = proof.member_id
          WHERE proof.id = ?1 AND m.status = 'active'
        ), desired AS (
          SELECT g.id FROM groups g JOIN member m ON m.affiliation = g.affiliation
          WHERE g.provider = ?2 AND g.slug IN (SELECT value FROM json_each(?3))
        ), assigned AS (
          SELECT g.id FROM groups g JOIN group_members gm ON gm.group_id = g.id
          JOIN member m ON m.id = gm.member_id WHERE g.provider = ?2
        ), added AS (SELECT id FROM desired EXCEPT SELECT id FROM assigned),
        removed AS (SELECT id FROM assigned EXCEPT SELECT id FROM desired)
        INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT ?4, ?5, m.id, 'group.sync', json_object('provider', ?2,
          'added', (SELECT json_group_array(id ORDER BY id) FROM added),
          'removed', (SELECT json_group_array(id ORDER BY id) FROM removed))
        FROM member m WHERE EXISTS (SELECT 1 FROM added) OR EXISTS (SELECT 1 FROM removed)`)
        .bind(proof, provider, claims, crypto.randomUUID(), now),
      db
        .prepare(`DELETE FROM group_members WHERE member_id = (SELECT member_id FROM audit_log WHERE id = ?1)
        AND EXISTS (SELECT 1 FROM members m JOIN groups g ON g.id = group_members.group_id
          WHERE m.id = group_members.member_id AND m.status = 'active' AND g.provider = ?2
          AND (g.affiliation <> m.affiliation OR g.slug NOT IN (SELECT value FROM json_each(?3))))`)
        .bind(proof, provider, claims),
      db
        .prepare(`INSERT INTO group_members (group_id, member_id, added_by, added_at)
        SELECT g.id, m.id, NULL, ? FROM audit_log proof
        JOIN members m ON m.id = proof.member_id JOIN groups g ON g.affiliation = m.affiliation
        WHERE proof.id = ? AND m.status = 'active' AND g.provider = ?
          AND g.slug IN (SELECT value FROM json_each(?)) ON CONFLICT (group_id, member_id) DO NOTHING`)
        .bind(now, proof, provider, claims),
    )
  }
  return statements
}
