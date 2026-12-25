import type { Runtime } from '../config'
import { isDelegated } from './actor-projection'
import { requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { attributionReference } from './attribution'
import { refusedChange } from './audit'
import { resetMemberCredentials } from './member-credentials'
import type { OperationContext } from './operation'

// Ends every credential Forge issued to one person (ADR-0002 §8): the application owns the person and
// their rights, Forge the lifetime of its sessions, connections, tokens and prepared uploads. It is not a
// ban, and reads or changes no local status, role or affiliation.

export type ResetTarget = {
  memberId: string
  subject: string
  name: string
  email: string | null
  lastSignIn: number
}

// A person in their own browser session whom this very operation confirmed as a global administrator, and
// the one identity source whose subjects they may name.
function administration({ config: { authority } }: Runtime, { actor }: OperationContext) {
  requireMember(actor, 'admin')
  if (authority.mode !== 'delegated' || !isDelegated(actor) || !actor.delegated.human)
    throw new ArtefactError('forbidden', 'A signed-in global administrator is required')
  return { actor, source: authority.identitySource }
}

// The one person who signed in here with exactly this subject, whatever the application says of them now.
export async function findResetTarget(runtime: Runtime, context: OperationContext, subject: string) {
  const { source } = administration(runtime, context)
  return runtime.env.DB.prepare(
    `SELECT m.id AS memberId, i.subject, m.name, i.email, i.last_login_at AS lastSignIn
      FROM identities i JOIN members m ON m.id = i.member_id
      WHERE i.provider = ? AND i.subject = ? AND m.kind = 'human'`,
  )
    .bind(source, subject)
    .first<ResetTarget>()
}

// The entry is also the proof that the reset reads its target from. When the person shown is no longer the
// one this subject names, its missing detail aborts the whole batch, the actor's reference included.
const proofSql = `INSERT INTO audit_log (id, at, member_id, action, detail_json)
  VALUES (?1, ?2, ?3, 'identity.revoke', (
    SELECT json_object('id', m.id, 'provider', i.provider, 'subject', i.subject,
      'by', 'administrator', 'operation_id', ?7)
    FROM identities i JOIN members m ON m.id = i.member_id
    WHERE i.provider = ?4 AND i.subject = ?5 AND m.id = ?6 AND m.kind = 'human'))`

// Delegated uploads belong to the person's attribution reference, whose generation never changes: the
// credential reset does not reach them. One being received is refused when it completes.
const endUploadsSql = `UPDATE uploads SET state = 'failed'
  WHERE member_id = ? AND state IN ('pending', 'receiving', 'stored')`

export async function resetAccess(
  runtime: Runtime,
  context: OperationContext,
  { memberId, subject }: Pick<ResetTarget, 'memberId' | 'subject'>,
) {
  const { actor, source } = administration(runtime, context)
  const db = runtime.env.DB
  const { memberId: reference } = await attributionReference(db, actor.delegated.instance, {
    kind: 'human',
    subject,
  })
  const proof = crypto.randomUUID()
  const now = Date.now()
  try {
    await db.batch([
      actor.delegated.ensure,
      db.prepare(proofSql).bind(proof, now, actor.id, source, subject, memberId, context.operationId ?? null),
      ...resetMemberCredentials(db, proof, now),
      db.prepare(endUploadsSql).bind(reference),
    ])
  } catch (error) {
    if (!refusedChange(error)) throw error
    throw new ArtefactError('not_found', 'No such person signed in here')
  }
}
