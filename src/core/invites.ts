import { groupAdminSql, manageGroupSql } from './group-access'
import { type Affiliation, auditChange, hashSecret, type Role, randomSecret } from './index'
import { activeInviteSql, allInviteGroupsManagedSql } from './invite-policy'
import { type LocalRuntime, localAdministration } from './local-authority'
import { adminCountLimit, adminPageSize, trimLookahead } from './pagination'

export const inviteKey = /^[A-Za-z0-9_-]{43}$/

export async function createInviteContext(runtime: LocalRuntime, token: string, id: string, browser: string) {
  const db = localAdministration(runtime)
  if (!inviteKey.test(token)) return false
  const [inviteHash, browserHash] = await Promise.all([hashSecret(token), hashSecret(browser)])
  const [, result] = await db.batch([
    db.prepare("DELETE FROM invite_contexts WHERE expires_at <= unixepoch('subsec') * 1000"),
    db
      .prepare(`INSERT INTO invite_contexts (id, browser_hash, invite_hash, expires_at)
        SELECT ?, ?, token_hash, MIN(expires_at, unixepoch('subsec') * 1000 + 600000) FROM invites
        WHERE token_hash = ? AND ${activeInviteSql('invites')}`)
      .bind(id, browserHash, inviteHash),
  ])
  return result.meta.changes === 1
}

export async function consumeInviteContext(db: D1Database, id: string, browser: string) {
  return db
    .prepare(`DELETE FROM invite_contexts WHERE id = ? AND browser_hash = ?
      AND expires_at > unixepoch('subsec') * 1000 RETURNING invite_hash`)
    .bind(id, await hashSecret(browser))
    .first<string>('invite_hash')
}

export async function listInvites(db: D1Database, actor: string, after = '') {
  const { results: invites } = await db
    .prepare(`SELECT i.token_hash AS id, CASE WHEN i.role = 'admin' THEN 'admin' ELSE 'member' END AS role,
      i.affiliation, i.expires_at AS expiresAt,
      i.created_at AS createdAt, creator.name AS creatorName,
      (SELECT json_group_array(g.name ORDER BY g.slug) FROM invite_groups target
        JOIN groups g ON g.id = target.group_id WHERE target.invite_hash = i.token_hash) AS groupNames
      FROM (
        SELECT token_hash, role, affiliation, expires_at, created_at, created_by FROM invites
        WHERE ${activeInviteSql('invites')}
        AND ${groupAdminSql('?')}
        AND token_hash > ? ORDER BY token_hash LIMIT ?
      ) i LEFT JOIN members creator ON creator.id = i.created_by
      ORDER BY i.token_hash`)
    .bind(actor, after, adminPageSize + 1)
    .all<{
      id: string
      role: Role
      affiliation: Affiliation
      expiresAt: number
      createdAt: number
      creatorName: string | null
      groupNames: string
    }>()
  const nextCursor = trimLookahead(invites, adminPageSize)?.id
  return {
    invites: invites.map(({ groupNames, ...invite }) => ({
      ...invite,
      groupNames: JSON.parse(groupNames) as string[],
    })),
    nextCursor,
  }
}

export async function countInvites(db: D1Database, actor: string) {
  return (
    (await db
      .prepare(`SELECT COUNT(*) AS total FROM (
      SELECT 1 FROM invites WHERE ${activeInviteSql('invites')}
      AND ${groupAdminSql('?')}
      LIMIT ?
    )`)
      .bind(actor, adminCountLimit + 1)
      .first<number>('total')) ?? 0
  )
}

export async function createInvite(
  runtime: LocalRuntime,
  actor: string,
  role: Role,
  affiliation: Affiliation,
  now: number,
  groupIds: readonly string[] = [],
): Promise<string | null> {
  const db = localAdministration(runtime)
  if (role === 'admin' && affiliation !== 'internal') return null
  const storedRole = role === 'admin' ? 'admin' : affiliation === 'internal' ? 'publisher' : 'viewer'
  const targets = JSON.stringify(groupIds)
  return issueInvite(db, actor, now, (id, expiresAt) => [
    db
      .prepare(`INSERT INTO invites (token_hash, role, affiliation, created_by, created_at, expires_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${groupAdminSql('?4')}
        AND NOT EXISTS (SELECT 1 FROM json_each(?7) target
          WHERE NOT EXISTS (SELECT 1 FROM groups g
            WHERE g.id = target.value AND g.affiliation = ?3 AND g.provider IS NULL AND g.status = 'active'))`)
      .bind(id, storedRole, affiliation, actor, now, expiresAt, targets),
    db
      .prepare(`INSERT INTO invite_groups (invite_hash, group_id)
        SELECT DISTINCT ?1, value FROM json_each(?2) WHERE changes() = 1`)
      .bind(id, targets),
  ])
}

type GroupRef = { id: string; slug: string }

export type GroupInviteRow = {
  id: string
  affiliation: Affiliation
  expiresAt: number
  createdAt: number
  creatorName: string
  canRevoke: boolean
}

export async function createGroupInvite(runtime: LocalRuntime, actor: string, group: GroupRef, now: number) {
  const db = localAdministration(runtime)
  return issueInvite(db, actor, now, (id, expiresAt) => [
    db
      .prepare(`INSERT INTO invites (token_hash, role, affiliation, created_by, created_at, expires_at, group_manager)
        SELECT ?1, CASE g.affiliation WHEN 'internal' THEN 'publisher' ELSE 'viewer' END, g.affiliation,
          ?2, ?3, ?4, CASE WHEN ${groupAdminSql('?2')} THEN 0 ELSE 1 END
        FROM groups g WHERE g.id = ?5 AND g.slug = ?6 AND g.provider IS NULL AND g.status = 'active'
          AND ${manageGroupSql('g', '?2')}`)
      .bind(id, actor, now, expiresAt, group.id, group.slug),
    db
      .prepare('INSERT INTO invite_groups (invite_hash, group_id) SELECT ?, ? WHERE changes() = 1')
      .bind(id, group.id),
  ])
}

async function issueInvite(
  db: D1Database,
  actor: string,
  now: number,
  statements: (id: string, expiresAt: number) => D1PreparedStatement[],
) {
  const token = randomSecret()
  const id = await hashSecret(token)
  const [result] = await db.batch([
    ...statements(id, now + 7 * 86_400_000),
    db
      .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
        SELECT ?, created_at, ?, 'invite.create', json_object('id', token_hash,
          'role', CASE WHEN role = 'admin' THEN 'admin' ELSE 'member' END, 'affiliation', affiliation,
          'groupIds', (SELECT json_group_array(group_id ORDER BY group_id) FROM invite_groups WHERE invite_hash = token_hash))
        FROM invites WHERE token_hash = ?`)
      .bind(crypto.randomUUID(), actor, id),
  ])
  return result.meta.changes === 1 ? token : null
}

const targetGroupSql = `g.id = ?2 AND g.slug = ?3 AND ${manageGroupSql('g', '?1')}`

const groupRevokeSql = (invite: string) =>
  `(${groupAdminSql('?1')} OR (${allInviteGroupsManagedSql(invite, '?1')}))`

export async function listGroupInvites(
  db: D1Database,
  actor: string,
  group: GroupRef,
  after = '',
): Promise<{ invites: GroupInviteRow[]; nextCursor: string | undefined }> {
  const { results } = await db
    .prepare(`SELECT i.token_hash AS id, i.affiliation, i.created_at AS createdAt, i.expires_at AS expiresAt,
      creator.name AS creatorName, ${groupRevokeSql('i')} AS canRevoke
      FROM groups g JOIN invite_groups target ON target.group_id = g.id
      JOIN invites i ON i.token_hash = target.invite_hash JOIN members creator ON creator.id = i.created_by
      WHERE ${targetGroupSql} AND ${activeInviteSql('i')}
        AND target.invite_hash > ?4 ORDER BY target.invite_hash LIMIT ?5`)
    .bind(actor, group.id, group.slug, after, adminPageSize + 1)
    .all<Omit<GroupInviteRow, 'canRevoke'> & { canRevoke: number }>()
  const nextCursor = trimLookahead(results, adminPageSize)?.id
  return { invites: results.map((invite) => ({ ...invite, canRevoke: invite.canRevoke === 1 })), nextCursor }
}

export async function revokeGroupInvite(
  runtime: LocalRuntime,
  actor: string,
  group: GroupRef,
  id: string,
  now: number,
) {
  const db = localAdministration(runtime)
  return revoke(
    db,
    actor,
    id,
    now,
    db
      .prepare(`DELETE FROM invites WHERE used_at IS NULL AND token_hash = ?4
      AND EXISTS (SELECT 1 FROM invite_groups target JOIN groups g ON g.id = target.group_id
        WHERE target.invite_hash = invites.token_hash AND ${targetGroupSql})
      AND ${groupRevokeSql('invites')} RETURNING token_hash`)
      .bind(actor, group.id, group.slug, id),
  )
}

export async function revokeInvite(
  runtime: LocalRuntime,
  actor: string,
  id: string,
  now: number,
): Promise<boolean> {
  const db = localAdministration(runtime)
  return revoke(
    db,
    actor,
    id,
    now,
    db
      .prepare(`DELETE FROM invites WHERE token_hash = ? AND used_at IS NULL
      AND ${groupAdminSql('?')} RETURNING token_hash`)
      .bind(id, actor),
  )
}

async function revoke(db: D1Database, actor: string, id: string, now: number, deletion: D1PreparedStatement) {
  const [result] = await db.batch([deletion, auditChange(db, now, actor, 'invite.revoke', { id })])
  return result.results.length === 1
}
