import { tokenPage, uiActor } from './admin'
import { auditChange, hashSecret, randomSecret } from './index'
import { trimLookahead } from './pagination'

// A person's own API tokens. They are their credentials, not local administration, so both modes serve
// them. Delegated, no local status or affiliation decides: the operation's facts allow a new token, and
// the holder's session alone ends one, even for a person the application no longer admits.
const activeHolder = " AND holder.status = 'active' AND holder.affiliation = 'internal'"
const issueSql = `INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
  SELECT ?1, holder.id, ?2, ?3, ?4, ?5 FROM members holder WHERE holder.id = ?6 AND holder.generation = ?7`
const revokeSql =
  'UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND member_id = ?3 AND revoked_at IS NULL'

export async function listOwnTokens(db: D1Database, holder: string, after = '', delegated = false) {
  if (!delegated) await uiActor(db, holder, 'internal')
  const tokens = await tokenPage(db, holder, after, 51)
  return { tokens, nextCursor: trimLookahead(tokens, 50)?.id }
}

export async function createOwnToken(
  db: D1Database,
  holder: { id: string; generation: number },
  name: string,
  now: number,
  delegated = false,
): Promise<string | null> {
  const token = `fgt_${randomSecret()}`
  const id = crypto.randomUUID()
  const [result] = await db.batch([
    db
      .prepare(issueSql.concat(delegated ? " AND holder.kind = 'human'" : activeHolder))
      .bind(id, name, token.slice(0, 12), await hashSecret(token), now, holder.id, holder.generation),
    auditChange(db, now, holder.id, 'token.create', { id, memberId: holder.id }),
  ])
  return result.meta.changes === 1 ? token : null
}

export async function revokeOwnToken(
  db: D1Database,
  holder: string,
  id: string,
  now: number,
  delegated = false,
): Promise<boolean> {
  const [result] = await db.batch([
    db
      .prepare(
        delegated
          ? revokeSql
          : revokeSql.concat(
              ' AND EXISTS (SELECT 1 FROM members holder WHERE holder.id = ?3',
              activeHolder,
              ')',
            ),
      )
      .bind(now, id, holder),
    auditChange(db, now, holder, 'token.revoke', { id }),
  ])
  return result.meta.changes === 1
}
