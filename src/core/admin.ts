import { type MemberRequirement, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import {
  type Affiliation,
  activeMember,
  auditChange,
  type BrowserSession,
  hashSecret,
  type Member,
  type Role,
  randomSecret,
} from './index'
import { type LocalRuntime, localAdministration } from './local-authority'
import { applyMemberChange, type MemberChange } from './member-change'
import { effectiveHumanAdminSession } from './member-credentials'
import { adminCountLimit, adminPageSize, trimLookahead } from './pagination'

export function isAdmin(member: Member): boolean {
  return member.status === 'active' && member.role === 'admin' && member.affiliation === 'internal'
}

export async function uiActor(db: D1Database, actor: string, minimum: MemberRequirement): Promise<Member> {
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
      m.created_at AS createdAt, m.removed_at AS removedAt, NULLIF(i.last_login_at, 0) AS lastSignInAt
    FROM (
      SELECT id, kind, name, email, role, affiliation, status, created_at, removed_at FROM members
      WHERE id > ? AND kind = ? AND (? IS NULL OR status = ?) ORDER BY id LIMIT ?
    ) m LEFT JOIN identities i ON i.member_id = m.id
    ORDER BY m.id`)
    .bind(after, kind, status ?? null, status ?? null, adminPageSize + 1)
    .all<
      Member & {
        provider: string | null
        createdAt: number
        removedAt: number | null
        lastSignInAt: number | null
      }
    >()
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

export async function changeMember(
  runtime: LocalRuntime,
  actor: string,
  id: string,
  action: MemberChange,
  role: Role | undefined,
  now: number,
  expected?: 'pending' | 'active',
  affiliation?: Affiliation,
  githubProviders?: readonly string[],
): Promise<boolean> {
  const source = { kind: 'human' as const, actor }
  return applyMemberChange(
    runtime,
    source,
    id,
    action,
    now,
    'human',
    expected,
    role,
    affiliation,
    githubProviders,
  )
}

export async function createBot(
  runtime: LocalRuntime,
  actor: string,
  name: string,
  now: number,
): Promise<boolean> {
  const db = localAdministration(runtime)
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
export async function tokenPage(db: D1Database, memberId: string, after: string, limit: number) {
  const { results } = await db
    .prepare(`SELECT id, name, prefix, created_at AS createdAt, revoked_at AS revokedAt, last_used_at AS lastUsedAt
      FROM api_tokens WHERE member_id = ? AND id > ? ORDER BY id LIMIT ?`)
    .bind(memberId, after, limit)
    .all<TokenSummary>()
  return results
}

export type BotDetails = {
  bot: Pick<Member, 'id' | 'name' | 'role' | 'affiliation' | 'status'> & {
    createdAt: number
    generation: number
  }
  tokens: TokenSummary[]
  nextCursor: string | undefined
}

export async function changeBotRole(
  runtime: LocalRuntime,
  actor: BrowserSession,
  id: string,
  role: Role,
  now: number,
): Promise<boolean> {
  return applyMemberChange(runtime, { kind: 'bot', session: actor }, id, 'role', now, 'bot', 'active', role)
}

export async function changeBot(
  runtime: LocalRuntime,
  actor: BrowserSession,
  id: string,
  action: 'remove' | 'reinstate',
  now: number,
  expected?: 'active',
) {
  return applyMemberChange(runtime, { kind: 'bot', session: actor }, id, action, now, 'bot', expected)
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
      affiliation, status, created_at AS createdAt, generation FROM members WHERE id = ? AND kind = 'bot'`)
    .bind(memberId)
    .first<BotDetails['bot']>()
  if (!bot) return null
  const tokens = await tokenPage(db, memberId, after, adminPageSize + 1)
  return { bot, tokens, nextCursor: trimLookahead(tokens, adminPageSize)?.id }
}

// Fixed fragments and parameter slots only; every value is bound.
const botCredentialSql = `INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
  SELECT ?1, target.id, ?2, ?3, ?4, ?5 FROM members target JOIN members actor ON actor.id = ?6
  WHERE target.id = ?7 AND target.status = 'active' AND target.affiliation = 'internal'
  AND target.kind = 'bot' AND target.generation = ?9
  AND CASE WHEN target.role = 'admin' THEN 'admin' ELSE 'member' END = ?10 AND (`.concat(
  effectiveHumanAdminSession('?8', '?11'),
  ') RETURNING (SELECT name FROM members WHERE id = ?7) AS ownerName',
)

export async function createApiToken(
  runtime: LocalRuntime,
  { member: actor, generation, idHash }: BrowserSession,
  memberId: string,
  name: string,
  now: number,
  expected: { role: Role; generation: number },
): Promise<{ token: string; ownerName: string } | null> {
  const db = localAdministration(runtime)
  const token = `fgt_${randomSecret()}`
  const id = crypto.randomUUID()
  const [result] = await db.batch<{ ownerName: string }>([
    db
      .prepare(botCredentialSql)
      .bind(
        id,
        name,
        token.slice(0, 12),
        await hashSecret(token),
        now,
        actor.id,
        memberId,
        generation,
        expected.generation,
        expected.role,
        idHash,
      ),
    auditChange(db, now, actor.id, 'token.create', { id, memberId }),
  ])
  const issued = result.results[0]
  return issued ? { token, ownerName: issued.ownerName } : null
}

export async function revokeApiToken(
  runtime: LocalRuntime,
  actor: string,
  id: string,
  now: number,
): Promise<boolean> {
  const db = localAdministration(runtime)
  const [result] = await db.batch([
    db
      .prepare(`UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM members actor JOIN members target ON target.id = api_tokens.member_id
        WHERE actor.id = ?3 AND actor.status = 'active' AND actor.affiliation = 'internal'
        AND actor.role = 'admin' AND target.affiliation = 'internal' AND target.kind = 'bot')`)
      .bind(now, id, actor),
    auditChange(db, now, actor, 'token.revoke', { id }),
  ])
  return result.meta.changes === 1
}
const tokenUse = 'UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ? AND revoked_at IS NULL'
const tokenHolder =
  " AND member_id IN (SELECT id FROM members WHERE status = 'active' AND affiliation = 'internal')"
const tokenCredential = ` RETURNING id AS tokenId, member_id AS memberId,
      (SELECT generation FROM members WHERE id = member_id) AS generation`

// Delegated, only the token's validity counts: its holder's local status and affiliation decide
// nothing, and the operation binds the holder's identity (`bindIdentity`).
export async function useApiToken(db: D1Database, token: string, now: number, delegated = false) {
  if (!/^fgt_[A-Za-z0-9_-]{43}$/.test(token)) return null
  return db
    .prepare(delegated ? tokenUse + tokenCredential : tokenUse + tokenHolder + tokenCredential)
    .bind(now, await hashSecret(token))
    .first<{ tokenId: string; memberId: string; generation: number }>()
}
