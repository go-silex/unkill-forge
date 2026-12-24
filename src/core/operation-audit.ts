import type { ContractVersion } from './actor-confirmation'
import { ArtefactError, HiddenArtefactError } from './artefact-error'
import { unguarded } from './mcp-authority'
import { AuthorityUnavailable } from './operation'

// `failed`: the operation ended after its decision for another reason, such as invalid input.
export type Outcome = 'allowed' | 'denied' | 'unavailable' | 'failed'
// What the application said about the identity, whatever the facts then decide.
export type Confirmation = 'unbound' | 'confirmed' | 'refused' | 'unavailable'

export const lookupAuditAction = 'authority.lookup'

// One entry per lookup (ADR-0002 §7): identities, the operation and its outcome only. Never a
// credential, grant or token ID, group, scope, label or other fact. It records what happened, so a
// credential revoked after the operation's writes neither loses the entry nor turns a committed
// write into a refusal.
export function record(
  db: D1Database,
  at: number,
  entry: { operation_id: string; subject: object; kind?: string; contract_version: ContractVersion },
  operation: string,
  confirmation: Confirmation,
  outcome: Outcome,
) {
  const detail = { ...entry, operation, confirmation, outcome }
  return unguarded(db)
    .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
      VALUES (?1, ?2, NULL, ?3, NULL, ?4)`)
    .bind(crypto.randomUUID(), at, lookupAuditAction, JSON.stringify(detail))
    .run()
}

// The operation's outcome, distinct from the confirmation: confirmed facts can still be refused by
// the document policy, which answers forbidden or, for an artefact without access, not found. Contextual
// versions also count invalid input and a stale audience as denied (contextual-authority-v2 §7).
export function outcomeOf(error: unknown, version: ContractVersion): Outcome {
  if (error instanceof AuthorityUnavailable) return 'unavailable'
  if (version !== '1' && error instanceof ArtefactError) return 'denied'
  if (
    error instanceof HiddenArtefactError ||
    (error instanceof ArtefactError && (error.code === 'forbidden' || error.code === 'not_found'))
  )
    return 'denied'
  return 'failed'
}
