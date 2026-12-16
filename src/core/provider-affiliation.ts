import type { Affiliation } from './index'

export type ProviderAffiliation = {
  affiliation: Affiliation | null
  directorySync?: boolean
}

// The unique audit ID is written only if this batch started or revalidated the session.
export function applyProviderAffiliation(
  db: D1Database,
  proof: string,
  provider: string,
  { affiliation, directorySync }: ProviderAffiliation,
  now: number,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []
  if (affiliation !== null) {
    statements.push(
      db
        .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT ?, ?, NULL, 'member.affiliation', json_object('id', m.id, 'affiliation', ?, 'provider', ?)
        FROM audit_log proof JOIN members m ON m.id = proof.member_id
        WHERE proof.id = ? AND m.affiliation <> ? AND m.role <> 'admin'
          AND (? = 0 OR m.status <> 'active')`)
        .bind(crypto.randomUUID(), now, affiliation, provider, proof, affiliation, +!!directorySync),
      // The member triggers clean up incompatible groups, managers and API tokens.
      db
        .prepare(`UPDATE members SET affiliation = ?, role = CASE ? WHEN 'external' THEN 'viewer' ELSE 'publisher' END
        WHERE id = (SELECT member_id FROM audit_log WHERE id = ?) AND affiliation <> ? AND role <> 'admin'
          AND (? = 0 OR status <> 'active')`)
        .bind(affiliation, affiliation, proof, affiliation, +!!directorySync),
    )
  }
  return statements
}
