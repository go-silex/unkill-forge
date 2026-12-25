import { type DirectoryGroupKey, validDirectoryPathKey } from './directory-groups'
import { validDirectorySubject } from './directory-keys'
import { type LocalRuntime, localAdministration } from './local-authority'

type DirectoryMembershipError =
  | 'invalid_input'
  | 'not_found'
  | 'unprocessable'
  | 'group_archived'
  | 'affiliation_mismatch'
export type DirectoryMembershipResult =
  | { ok: false; error: DirectoryMembershipError; invalid?: string[] }
  | { ok: true; groupId: string; slug: string; added: number; removed: number; total: number }
  | { ok: true; memberId: string; subject: string; added: number; removed: number; total: number }

type Binding = { externalType: string; externalId: string }
type State = {
  targetId: string | null
  slug: string | null
  targetStatus: string | null
  invalid: string
  archived: string
  mismatch: string
}

// Resolution and every gated mutation run together in one D1 batch transaction.
const groupCte = `WITH target AS (
  SELECT g.id, g.slug, g.status, g.affiliation FROM group_bindings b JOIN groups g ON g.id = b.group_id
  WHERE b.source_id = ?1 AND b.external_type = ?2 AND b.external_id = ?3
), requested AS (SELECT value AS key FROM json_each(?4)), resolved AS (
  SELECT r.key, m.id, m.status, m.affiliation FROM requested r
  LEFT JOIN identities i ON i.provider = ?1 AND i.subject = r.key
  LEFT JOIN members m ON m.id = i.member_id AND m.kind = 'human'
), state AS (SELECT (SELECT id FROM target) AS targetId, (SELECT slug FROM target) AS slug,
  (SELECT status FROM target) AS targetStatus,
  (SELECT json_group_array(key) FROM resolved WHERE id IS NULL OR status <> 'active') AS invalid,
  '[]' AS archived,
  (SELECT json_group_array(key) FROM resolved WHERE id IS NOT NULL AND status = 'active'
    AND affiliation <> (SELECT affiliation FROM target)) AS mismatch
)`
const memberCte = `WITH target AS (
  SELECT m.id, m.status, m.affiliation FROM identities i JOIN members m ON m.id = i.member_id
  WHERE i.provider = ?1 AND i.subject = ?2 AND m.kind = 'human'
), requested AS (SELECT value AS key FROM json_each(?3)), resolved AS (
  SELECT r.key, g.id, g.status, g.affiliation FROM requested r
  LEFT JOIN group_bindings b ON b.source_id = ?1 AND b.external_type = json_extract(r.key, '$.externalType')
    AND b.external_id = json_extract(r.key, '$.externalId')
  LEFT JOIN groups g ON g.id = b.group_id
), state AS (SELECT (SELECT id FROM target) AS targetId, NULL AS slug,
  (SELECT status FROM target) AS targetStatus,
  (SELECT json_group_array(key) FROM resolved WHERE id IS NULL) AS invalid,
  (SELECT json_group_array(key) FROM resolved WHERE status = 'archived') AS archived,
  (SELECT json_group_array(key) FROM resolved WHERE id IS NOT NULL AND status = 'active'
    AND affiliation <> (SELECT affiliation FROM target)) AS mismatch
)`
const allowed = `EXISTS (SELECT 1 FROM state WHERE targetId IS NOT NULL AND targetStatus = 'active'
  AND invalid = '[]' AND archived = '[]' AND mismatch = '[]')`
const groupDelete = `DELETE FROM group_members WHERE group_id = (SELECT targetId FROM state)
  AND member_id NOT IN (SELECT id FROM resolved WHERE id IS NOT NULL) AND `.concat(allowed)
const memberDelete = `DELETE FROM group_members WHERE member_id = (SELECT targetId FROM state)
  AND EXISTS (SELECT 1 FROM group_bindings b WHERE b.group_id = group_members.group_id AND b.source_id = ?1)
  AND group_id NOT IN (SELECT id FROM resolved WHERE id IS NOT NULL) AND `.concat(allowed)
const groupInsert = `INSERT INTO group_members (group_id, member_id, added_by, added_at)
  SELECT (SELECT targetId FROM state), id, NULL, ?5 FROM resolved WHERE `.concat(
  allowed,
  ` AND NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = (SELECT targetId FROM state)
    AND member_id = resolved.id)`,
)
const memberInsert = `INSERT INTO group_members (member_id, group_id, added_by, added_at)
  SELECT (SELECT targetId FROM state), id, NULL, ?4 FROM resolved WHERE `.concat(
  allowed,
  ` AND NOT EXISTS (SELECT 1 FROM group_members WHERE member_id = (SELECT targetId FROM state)
    AND group_id = resolved.id)`,
)
const groupUpdate = `UPDATE group_bindings SET last_synced_at = ?5
  WHERE group_id = (SELECT targetId FROM state) AND `.concat(allowed)
const memberUpdate = `UPDATE group_bindings SET last_synced_at = ?4
  WHERE source_id = ?1 AND group_id IN (SELECT id FROM resolved) AND `.concat(allowed)
const groupAudit = `INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT ?5, ?6, NULL, 'group.sync', json_object('source', ?1, 'target', targetId, 'direction', 'group')
  FROM state WHERE `.concat(allowed)
const memberAudit = `INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT ?4, ?5, NULL, 'group.sync', json_object('source', ?1, 'target', targetId, 'direction', 'member')
  FROM state WHERE `.concat(allowed)

async function replace(
  db: D1Database,
  mode: 'group' | 'member',
  params: string[],
  total: number,
  now: number,
): Promise<DirectoryMembershipResult> {
  const cte = mode === 'group' ? groupCte : memberCte
  const bind = (sql: string, extra: (string | number)[] = []) =>
    db.prepare(cte.concat(' ', sql)).bind(...params, ...extra)
  const results = await db.batch([
    bind('SELECT * FROM state'),
    bind(mode === 'group' ? groupDelete : memberDelete),
    bind(mode === 'group' ? groupInsert : memberInsert, [now]),
    bind(mode === 'group' ? groupUpdate : memberUpdate, [now]),
    bind(mode === 'group' ? groupAudit : memberAudit, [crypto.randomUUID(), now]),
  ])
  const state = results[0].results[0] as State
  if (!state.targetId) return { ok: false, error: 'not_found' }
  if (state.targetStatus !== 'active')
    return { ok: false, error: mode === 'group' ? 'group_archived' : 'unprocessable' }
  const invalid = JSON.parse(state.invalid) as string[]
  if (invalid.length) return { ok: false, error: 'unprocessable', invalid }
  const archived = JSON.parse(state.archived) as string[]
  if (archived.length) return { ok: false, error: 'group_archived', invalid: archived }
  const mismatch = JSON.parse(state.mismatch) as string[]
  if (mismatch.length) return { ok: false, error: 'affiliation_mismatch', invalid: mismatch }
  const counts = { added: results[2].meta.changes, removed: results[1].meta.changes, total }
  return mode === 'group'
    ? { ok: true, groupId: state.targetId, slug: state.slug as string, ...counts }
    : { ok: true, memberId: state.targetId, subject: params[1], ...counts }
}

export async function replaceDirectoryGroupMembers(
  runtime: LocalRuntime,
  key: DirectoryGroupKey,
  subjects: string[],
  now: number,
): Promise<DirectoryMembershipResult> {
  const db = localAdministration(runtime)
  if (
    !validDirectoryPathKey(key) ||
    subjects.length > 5000 ||
    subjects.some((subject) => !validDirectorySubject(subject))
  )
    return { ok: false, error: 'invalid_input' }
  const unique = [...new Set(subjects)]
  return replace(
    db,
    'group',
    [key.source, key.externalType, key.externalId, JSON.stringify(unique)],
    unique.length,
    now,
  )
}

export async function replaceDirectoryMemberGroups(
  runtime: LocalRuntime,
  source: string,
  subject: string,
  groups: Binding[],
  now: number,
): Promise<DirectoryMembershipResult> {
  const db = localAdministration(runtime)
  if (
    !source ||
    source.length > 64 ||
    !validDirectorySubject(subject) ||
    groups.length > 5000 ||
    groups.some((group) => !validDirectoryPathKey({ source, ...group }))
  )
    return { ok: false, error: 'invalid_input' }
  const unique = [
    ...new Map(
      groups.map(({ externalType, externalId }) => [
        JSON.stringify([externalType, externalId]),
        { externalType, externalId },
      ]),
    ).values(),
  ]
  return replace(db, 'member', [source, subject, JSON.stringify(unique)], unique.length, now)
}
