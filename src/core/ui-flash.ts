import { CompactEncrypt, compactDecrypt } from 'jose'
import type { Config, Runtime } from '../config'
import { type Actor, isDelegated } from './actor-projection'
import { accessRankSql } from './artefact-access'
import { manageGroupSql } from './group-access'
import type { BrowserSession } from './index'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const keys = new WeakMap<Config, Promise<Uint8Array<ArrayBuffer>>>()
const flashArtefactRank = accessRankSql('a', 's.member_id')
const takeFlashSql = `DELETE FROM ui_flashes
  WHERE session_hash = ?1 AND path = ?2 AND affiliation = ?3 AND expires_at > ?4 AND id = ?5
  AND EXISTS (SELECT 1 FROM sessions s JOIN members m ON m.id = s.member_id
    WHERE s.id_hash = ?1 AND s.expires_at > ?4 AND s.revoked_at IS NULL AND s.generation = m.generation
    AND m.status = 'active' AND m.role = ui_flashes.role AND m.affiliation = ?3
    AND CASE WHEN m.role = 'admin' THEN 'admin' ELSE 'member' END = ?6
    AND (secret_sealed IS NULL OR (artefact_id IS ?7 AND group_id IS ?8
      AND (?7 IS NULL OR EXISTS (
        SELECT 1 FROM artefacts a WHERE a.id = ?7 AND a.deleted_at IS NULL AND ${flashArtefactRank} = 3
      ))
      AND (?8 IS NULL OR EXISTS (
        SELECT 1 FROM groups g WHERE g.id = ?8 AND ${manageGroupSql('g', 's.member_id')}
      )))))
  RETURNING message, secret_sealed AS sealed, role`

// Delegated, a notice binds only the live session: no local status, role or affiliation decides it.
// Its role 'delegated' is never taken in standalone, whose notices name a local role. One with a secret
// is also bound to its artefact and acting identity, and only a page whose own operation finds that
// identity a Manager of the artefact takes it: the facts that created the secret never deliver it.
const putDelegatedSql = `INSERT INTO ui_flashes (id, session_hash, path, role, message, expires_at,
    secret_sealed, artefact_id)
  SELECT ?3, ?1, ?4, 'delegated', ?5, ?2 + 120000, ?6, ?7 WHERE EXISTS (SELECT 1 FROM sessions s
    JOIN members m ON m.id = s.member_id WHERE s.id_hash = ?1 AND s.expires_at > ?2
    AND s.revoked_at IS NULL AND s.generation = m.generation)`
const delegatedRank = accessRankSql('a', '?6', '?7')
const takeDelegatedSql = `DELETE FROM ui_flashes WHERE session_hash = ?1 AND expires_at > ?2 AND id = ?3
  AND path = ?4 AND role = 'delegated' AND (secret_sealed IS NULL OR (artefact_id = ?5 AND EXISTS (
    SELECT 1 FROM artefacts a WHERE a.id = ?5 AND a.deleted_at IS NULL AND ${delegatedRank} = 3)))
  AND EXISTS (SELECT 1 FROM sessions s
    JOIN members m ON m.id = s.member_id WHERE s.id_hash = ?1 AND s.expires_at > ?2
    AND s.revoked_at IS NULL AND s.generation = m.generation)
  RETURNING message, secret_sealed AS sealed`

function flashKey(config: Config) {
  let key = keys.get(config)
  if (!key) {
    key = crypto.subtle
      .digest('SHA-256', encoder.encode(`forge:ui-flash:v1:${config.cookieKey}`))
      .then((bits) => new Uint8Array(bits))
    keys.set(config, key)
  }
  return key
}

async function sealFlash(config: Config, bindings: unknown[]) {
  return new CompactEncrypt(encoder.encode(JSON.stringify(bindings)))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(await flashKey(config))
}

async function openFlash(config: Config, sealed: string) {
  const { plaintext } = await compactDecrypt(sealed, await flashKey(config), {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  return JSON.parse(decoder.decode(plaintext))
}

export async function putUiFlash(
  { config, env: { DB: db } }: Runtime,
  session: BrowserSession,
  path: string,
  message: string,
  secret?: string,
  artefactId?: string,
  groupId?: string,
  actor?: Actor,
) {
  const id = crypto.randomUUID()
  const { affiliation } = session.member
  const now = Date.now()
  if (config.authority.mode === 'delegated') {
    let sealed: string | null = null
    if (secret !== undefined) {
      if (!actor || !isDelegated(actor) || !artefactId)
        throw new Error('A delegated secret needs its actor and artefact')
      const { identity } = actor.delegated
      sealed = await sealFlash(config, [id, session.idHash, path, identity, artefactId, secret])
    }
    const stored = await db
      .prepare(putDelegatedSql)
      .bind(session.idHash, now, id, path, message, sealed, sealed && artefactId)
      .run()
    if (stored.meta.changes !== 1) throw new Error('Flash session is no longer active')
    return id
  }
  // Keep the live stored role for old Workers, including unmodified legacy internal viewers.
  const role = await db
    .prepare(`SELECT m.role FROM sessions s JOIN members m ON m.id = s.member_id
      WHERE s.id_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL AND s.generation = m.generation
      AND m.status = 'active' AND m.affiliation = ?
      AND CASE WHEN m.role = 'admin' THEN 'admin' ELSE 'member' END = ?`)
    .bind(session.idHash, now, affiliation, session.member.role)
    .first<string>('role')
  if (!role) throw new Error('Flash session is no longer active')
  const scope = artefactId ?? null
  const groupScope = groupId ?? null
  const sealed =
    secret === undefined
      ? null
      : await sealFlash(config, [id, session.idHash, path, role, secret, affiliation, scope, groupScope])
  const [, stored] = await db.batch([
    db
      .prepare(`DELETE FROM ui_flashes WHERE id IN
      (SELECT id FROM ui_flashes WHERE expires_at <= ? ORDER BY expires_at LIMIT 32)`)
      .bind(now),
    db
      .prepare(`INSERT INTO ui_flashes (id, session_hash, path, role, message, secret_sealed, expires_at, affiliation, artefact_id, group_id)
      SELECT ?1, s.id_hash, ?2, m.role, ?3, ?4, ?5 + 120000, m.affiliation, ?6, ?10
      FROM sessions s JOIN members m ON m.id = s.member_id
      WHERE s.id_hash = ?7 AND s.expires_at > ?5 AND s.revoked_at IS NULL AND s.generation = m.generation
      AND m.status = 'active' AND m.role = ?8 AND m.affiliation = ?9`)
      .bind(id, path, message, sealed, now, scope, session.idHash, role, affiliation, groupScope),
  ])
  if (stored.meta.changes !== 1) throw new Error('Flash session is no longer active')
  return id
}

export async function takeUiFlash(
  { config, env: { DB: db } }: Runtime,
  session: BrowserSession,
  id: string,
  path: string,
  artefactId?: string,
  groupId?: string,
  actor?: Actor,
) {
  if (config.authority.mode === 'delegated') {
    const delegated = actor && isDelegated(actor) ? actor : undefined
    const notice = await db
      .prepare(takeDelegatedSql)
      .bind(
        session.idHash,
        Date.now(),
        id,
        path,
        artefactId ?? null,
        delegated?.id ?? null,
        delegated?.delegated.facts ?? null,
      )
      .first<{ message: string; sealed: string | null }>()
    if (!notice) return null
    const { message, sealed } = notice
    if (sealed === null || !delegated) return { message, secret: undefined }
    const [flashId, sessionHash, destination, identity, scope, value] = await openFlash(config, sealed)
    const bound =
      flashId === id &&
      sessionHash === session.idHash &&
      destination === path &&
      identity === delegated.delegated.identity &&
      scope === artefactId
    return { message, secret: bound ? (value as string) : undefined }
  }
  if (session.member.status !== 'active') return null
  const { role, affiliation } = session.member
  const scope = artefactId ?? null
  const groupScope = groupId ?? null
  const notice = await db
    .prepare(takeFlashSql)
    .bind(session.idHash, path, affiliation, Date.now(), id, role, scope, groupScope)
    .first<{ message: string; sealed: string | null; role: string }>()
  if (!notice) return null
  let secret: string | undefined
  if (notice.sealed !== null) {
    const [
      flashId,
      sessionHash,
      destination,
      storedRole,
      value,
      sealedAffiliation = 'internal',
      sealedScope = null,
      sealedGroup = null,
    ] = await openFlash(config, notice.sealed)
    if (
      flashId === id &&
      sessionHash === session.idHash &&
      destination === path &&
      storedRole === notice.role &&
      sealedAffiliation === affiliation &&
      sealedScope === scope &&
      sealedGroup === groupScope
    )
      secret = value
  }
  return { message: notice.message, secret }
}
