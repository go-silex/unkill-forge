import type { DirectoryGroupKey } from './directory-groups'

type MemberRow = {
  memberId: string
  subject: string
  name: string
  email: string | null
  affiliation: string
  status: string
  role: 'admin' | 'member'
}
type GroupRow = {
  groupId: string
  slug: string
  name: string
  kind: string | null
  affiliation: string
  status: string
  source: string
  externalType: string
  externalId: string
  lastSyncedAt: number
  memberCount: number
}

export async function readDirectoryMembers(
  db: D1Database,
  source: string,
  status: string,
  after: string | null,
  limit: number,
): Promise<MemberRow[]> {
  const result = await db
    .prepare(`SELECT m.id AS memberId, i.subject, m.name, m.email, m.affiliation, m.status,
    CASE WHEN m.role = 'admin' THEN 'admin' ELSE 'member' END AS role
    FROM identities i JOIN members m ON m.id = i.member_id
    WHERE i.provider = ?1 AND m.kind = 'human' AND (?2 = 'all' OR m.status = ?2)
      AND i.subject > ?3
    ORDER BY i.subject LIMIT ?4`)
    .bind(source, status, after ?? '', limit + 1)
    .all<MemberRow>()
  return result.results
}

export async function readDirectoryGroups(
  db: D1Database,
  source: string,
  status: string,
  externalType: string | null,
  after: [string, string] | null,
  limit: number,
): Promise<GroupRow[]> {
  const result = await db
    .prepare(`WITH page AS MATERIALIZED (
    SELECT g.id AS groupId, g.slug, g.name, g.kind, g.affiliation, g.status,
      b.source_id AS source, b.external_type AS externalType, b.external_id AS externalId,
      b.last_synced_at AS lastSyncedAt
    FROM group_bindings b JOIN groups g ON g.id = b.group_id
    WHERE b.source_id = ?1 AND g.provider = ?1 AND (?2 = 'all' OR g.status = ?2)
      AND (?3 IS NULL OR b.external_type = ?3)
      AND (b.external_type, b.external_id) > (?4, ?5)
    ORDER BY b.external_type, b.external_id LIMIT ?6
  ) SELECT page.*, (SELECT COUNT(*) FROM group_members gm
    JOIN members m ON m.id = gm.member_id
    JOIN identities i ON i.member_id = m.id AND i.provider = ?1
    WHERE gm.group_id = page.groupId AND page.status = 'active'
      AND m.kind = 'human' AND m.status = 'active' AND m.affiliation = page.affiliation
  ) AS memberCount FROM page ORDER BY externalType, externalId`)
    .bind(source, status, externalType, after?.[0] ?? '', after?.[1] ?? '', limit + 1)
    .all<GroupRow>()
  return result.results
}

export async function readDirectoryGroupMembers(
  db: D1Database,
  key: DirectoryGroupKey,
  after: string | null,
  limit: number,
): Promise<{ found: boolean; subjects: string[] }> {
  const result = await db
    .prepare(`WITH target AS (
    SELECT g.id, g.status, g.affiliation FROM group_bindings b
    JOIN groups g ON g.id = b.group_id
    WHERE b.source_id = ?1 AND g.provider = ?1 AND b.external_type = ?2 AND b.external_id = ?3
  ), page AS (
    SELECT i.subject FROM target g JOIN group_members gm ON gm.group_id = g.id
    JOIN members m ON m.id = gm.member_id
    JOIN identities i ON i.member_id = m.id AND i.provider = ?1
    WHERE g.status = 'active' AND m.kind = 'human' AND m.status = 'active'
      AND m.affiliation = g.affiliation AND i.subject > ?4
    ORDER BY i.subject LIMIT ?5
  ) SELECT target.id, page.subject FROM target LEFT JOIN page ON 1 = 1 ORDER BY page.subject`)
    .bind(key.source, key.externalType, key.externalId, after ?? '', limit + 1)
    .all<{ id: string; subject: string | null }>()
  return {
    found: result.results.length > 0,
    subjects: result.results.flatMap((row) => (row.subject === null ? [] : [row.subject])),
  }
}
