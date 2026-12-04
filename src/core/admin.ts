import { type MemberRequirement, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import {
  type Affiliation,
  activeMember,
  auditChange,
  hashSecret,
  type Member,
  type Role,
  randomSecret,
} from './index'
import { adminCountLimit, adminPageSize, trimLookahead } from './pagination'

export function isAdmin(member: Member): boolean {
  return member.status === 'active' && member.role === 'admin' && member.affiliation === 'internal'
}

async function uiActor(db: D1Database, actor: string, minimum: MemberRequirement): Promise<Member> {
  const member = await activeMember(db, actor)
  if (!member) throw new ArtefactError('forbidden', 'An active member is required')
  requireMember(member, minimum)
  return member
}

export async function listMembers(
  db: D1Database,
  actor: string,
  { after = '', kind, status }: { after?: string; kind: Member['kind']; status?: Member['status'] },
) {
  await uiActor(db, actor, 'admin')
  const { results: members } = await db
    .prepare(`SELECT m.id, m.kind, m.name, COALESCE(i.email, m.email) AS email,
      CASE WHEN m.role = 'admin' THEN 'admin' ELSE 'member' END AS role, m.affiliation, m.status, i.provider,
      m.created_at AS createdAt, m.removed_at AS removedAt
    FROM (
      SELECT id, kind, name, email, role, affiliation, status, created_at, removed_at FROM members
      WHERE id > ? AND kind = ? AND (? IS NULL OR status = ?) ORDER BY id LIMIT ?
    ) m LEFT JOIN identities i ON i.member_id = m.id
    ORDER BY m.id`)
    .bind(after, kind, status ?? null, status ?? null, adminPageSize + 1)
    .all<Member & { provider: string | null; createdAt: number; removedAt: number | null }>()
  return { members, nextCursor: trimLookahead(members, adminPageSize)?.id }
}

export async function countHumanMembers(db: D1Database, actor: string) {
  await uiActor(db, actor, 'admin')
  const { results } = await db
    .prepare(`WITH sections(status) AS (VALUES ('pending'), ('active'), ('removed'))
    SELECT status, (SELECT COUNT(*) FROM (
      SELECT 1 FROM members WHERE kind = 'human' AND members.status = sections.status LIMIT ?
    )) AS total FROM sections`)
    .bind(adminCountLimit + 1)
    .all<{ status: Member['status']; total: number }>()
  return Object.fromEntries(results.map(({ status, total }) => [status, total]))
}

// The Manage shell shows this to admins only; the caller checks the role.
export async function hasPendingMembers(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare("SELECT EXISTS (SELECT 1 FROM members WHERE kind = 'human' AND status = 'pending') AS pending")
    .first<{ pending: number }>()
  return row?.pending === 1
}

type MemberChange = 'admit' | 'role' | 'affiliation' | 'remove' | 'reinstate'

export async function changeMember(
  db: D1Database,
  actor: string,
  id: string,
  action: MemberChange,
  role: Role | undefined,
  now: number,
  expected?: 'pending' | 'active',
  affiliation?: Affiliation,
): Promise<boolean> {
  return applyMemberChange(db, actor, id, action, now, 'human', expected, role, affiliation)
}

async function applyMemberChange(
  db: D1Database,
  actor: string,
  id: string,
  action: MemberChange,
  now: number,
  kind: Member['kind'],
  expected?: 'pending' | 'active',
  role?: Role,
  affiliation?: Affiliation,
): Promise<boolean> {
  // Bootstrap runs once per instance, so the same statement refuses to remove or demote the last active admin.
  const [result] = await db.batch([
    db
      .prepare(`UPDATE members SET
      status = CASE ?1 WHEN 'remove' THEN 'removed' WHEN 'admit' THEN 'active' WHEN 'reinstate' THEN 'active' ELSE status END,
      role = CASE WHEN ?1 = 'remove' THEN role WHEN ?2 = 'admin' OR (?2 IS NULL AND role = 'admin') THEN 'admin'
        WHEN COALESCE(?7, affiliation) = 'external' THEN 'viewer' ELSE 'publisher' END,
      affiliation = COALESCE(?7, affiliation), removed_at = CASE WHEN ?1 = 'remove' THEN ?3 ELSE removed_at END
      WHERE id = ?4 AND kind = ?8 AND EXISTS (SELECT 1 FROM members actor WHERE actor.id = ?5
        AND actor.status = 'active' AND actor.role = 'admin' AND actor.affiliation = 'internal')
      AND (?1 = 'role' AND status = 'active' AND ?2 IS NOT NULL
        OR ?1 = 'affiliation' AND status = 'active' AND ?7 <> affiliation
        OR ?1 = 'admit' AND status = 'pending' AND ?2 IS NOT NULL AND ?7 IS NOT NULL
        OR ?1 = 'remove' AND status <> 'removed' OR ?1 = 'reinstate' AND status = 'removed')
      AND NOT (COALESCE(?2, role) = 'admin' AND COALESCE(?7, affiliation) = 'external')
      AND (?6 IS NULL OR status = ?6)
      AND NOT (status = 'active' AND role = 'admin' AND (?1 = 'remove' OR ?2 IS 'member')
        AND NOT EXISTS (SELECT 1 FROM members other WHERE other.id <> ?4 AND other.status = 'active'
          AND other.role = 'admin'))
      RETURNING id`)
      .bind(action, role ?? null, now, id, actor, expected ?? null, affiliation ?? null, kind),
    auditChange(db, now, actor, `member.${action}`, { id, role, affiliation }),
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
  ])
  // D1's change count also includes credential revocations from member triggers.
  return result.results.length === 1
}

export async function createBot(db: D1Database, actor: string, name: string, now: number): Promise<boolean> {
  const id = crypto.randomUUID()
  const [result] = await db.batch([
    db
      .prepare(`INSERT INTO members (id, kind, name, role, affiliation, status, created_at, created_by)
      SELECT ?, 'bot', ?, 'publisher', 'internal', 'active', ?, ? FROM members actor
      WHERE actor.id = ? AND actor.status = 'active' AND actor.role = 'admin' AND actor.affiliation = 'internal'`)
      .bind(id, name, now, actor, actor),
    auditChange(db, now, actor, 'bot.create', { id, role: 'member', affiliation: 'internal' }),
  ])
  return result.meta.changes === 1
}

export const botCredentialSummaryLimit = adminCountLimit + 1

export async function summarizeBotCredentials(db: D1Database, botIds: string[]) {
  if (botIds.length === 0)
    return new Map<string, [active: number, lastUsedAt: number | null, sampled: number]>()
  // The member_id index bounds the work even when a bot has a long history of revoked credentials.
  const { results } = await db
    .prepare(`SELECT bot.value AS id, (SELECT json_array(
      COUNT(*) FILTER (WHERE revoked_at IS NULL), MAX(last_used_at), COUNT(*)
    ) FROM (
      SELECT revoked_at, last_used_at FROM api_tokens INDEXED BY api_tokens_member
      WHERE member_id = bot.value LIMIT ?
    )) AS summary FROM json_each(?) bot`)
    .bind(botCredentialSummaryLimit, JSON.stringify(botIds))
    .all<{ id: string; summary: string }>()
  return new Map(
    results.map(({ id, summary }) => [id, JSON.parse(summary) as [number, number | null, number]]),
  )
}

type TokenSummary = {
  id: string
  name: string
  prefix: string
  createdAt: number
  revokedAt: number | null
  lastUsedAt: number | null
}
async function tokenPage(db: D1Database, memberId: string, after: string, limit: number) {
  const { results } = await db
    .prepare(`SELECT id, name, prefix, created_at AS createdAt, revoked_at AS revokedAt, last_used_at AS lastUsedAt
      FROM api_tokens WHERE member_id = ? AND id > ? ORDER BY id LIMIT ?`)
    .bind(memberId, after, limit)
    .all<TokenSummary>()
  return results
}

export type BotDetails = {
  bot: Pick<Member, 'id' | 'name' | 'role' | 'affiliation' | 'status'> & { createdAt: number }
  tokens: TokenSummary[]
  nextCursor: string | undefined
}

export async function changeBot(
  db: D1Database,
  actor: string,
  id: string,
  action: 'remove' | 'reinstate',
  now: number,
  expected?: 'active',
) {
  return applyMemberChange(db, actor, id, action, now, 'bot', expected)
}

export async function getBotDetails(
  db: D1Database,
  actor: string,
  memberId: string,
  after = '',
): Promise<BotDetails | null> {
  await uiActor(db, actor, 'admin')
  const bot = await db
    .prepare(`SELECT id, name, CASE WHEN role = 'admin' THEN 'admin' ELSE 'member' END AS role,
      affiliation, status, created_at AS createdAt FROM members WHERE id = ? AND kind = 'bot'`)
    .bind(memberId)
    .first<BotDetails['bot']>()
  if (!bot) return null
  const tokens = await tokenPage(db, memberId, after, adminPageSize + 1)
  return { bot, tokens, nextCursor: trimLookahead(tokens, adminPageSize)?.id }
}

export async function listOwnTokens(db: D1Database, actor: string, after = '') {
  await uiActor(db, actor, 'internal')
  const tokens = await tokenPage(db, actor, after, 51)
  return { tokens, nextCursor: trimLookahead(tokens, 50)?.id }
}

export async function createApiToken(
  db: D1Database,
  actor: string,
  memberId: string,
  name: string,
  now: number,
): Promise<{ token: string; ownerName: string } | null> {
  const issued = await createToken(db, actor, memberId, name, now, false)
  return issued?.ownerName != null ? { token: issued.token, ownerName: issued.ownerName } : null
}

export async function createOwnToken(db: D1Database, actor: string, name: string, now: number) {
  return (await createToken(db, actor, actor, name, now, true))?.token ?? null
}

async function createToken(
  db: D1Database,
  actor: string,
  memberId: string,
  name: string,
  now: number,
  own: boolean,
) {
  const token = `fgt_${randomSecret()}`
  const id = crypto.randomUUID()
  const [result] = await db.batch<{ ownerName: string | null }>([
    db
      .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
      SELECT ?1, target.id, ?2, ?3, ?4, ?5 FROM members target JOIN members actor ON actor.id = ?6
      WHERE target.id = ?7 AND target.status = 'active' AND actor.status = 'active'
      AND target.affiliation = 'internal' AND actor.affiliation = 'internal'
      AND (?8 = 1 AND target.id = actor.id OR ?8 = 0 AND target.kind = 'bot' AND actor.role = 'admin')
      RETURNING CASE WHEN ?8 = 0 THEN (SELECT name FROM members WHERE id = ?7) END AS ownerName`)
      .bind(id, name, token.slice(0, 12), await hashSecret(token), now, actor, memberId, Number(own)),
    auditChange(db, now, actor, 'token.create', { id, memberId }),
  ])
  const issued = result.results[0]
  return issued ? { token, ownerName: issued.ownerName } : null
}

export async function revokeApiToken(
  db: D1Database,
  actor: string,
  id: string,
  now: number,
): Promise<boolean> {
  return revokeToken(db, actor, id, now, false)
}

export async function revokeOwnToken(db: D1Database, actor: string, id: string, now: number) {
  return revokeToken(db, actor, id, now, true)
}

async function revokeToken(db: D1Database, actor: string, id: string, now: number, own: boolean) {
  const [result] = await db.batch([
    db
      .prepare(`UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM members actor JOIN members target ON target.id = api_tokens.member_id
        WHERE actor.id = ?3 AND actor.status = 'active' AND actor.affiliation = 'internal'
        AND target.affiliation = 'internal'
        AND (?4 = 1 AND target.id = actor.id OR ?4 = 0 AND target.kind = 'bot' AND actor.role = 'admin'))`)
      .bind(now, id, actor, Number(own)),
    auditChange(db, now, actor, 'token.revoke', { id }),
  ])
  return result.meta.changes === 1
}

export async function useApiToken(db: D1Database, token: string, now: number) {
  if (!/^fgt_[A-Za-z0-9_-]{43}$/.test(token)) return null
  return db
    .prepare(`UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ? AND revoked_at IS NULL
    AND member_id IN (SELECT id FROM members WHERE status = 'active' AND affiliation = 'internal')
    RETURNING member_id AS memberId, (SELECT generation FROM members WHERE id = member_id) AS generation`)
    .bind(now, await hashSecret(token))
    .first<{ memberId: string; generation: number }>()
}
