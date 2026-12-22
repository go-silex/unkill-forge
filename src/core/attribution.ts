import type { Confirmation, ContextualConfirmation } from './actor-confirmation'
import type { BoundActor } from './delegated-identity'
import { hashSecret } from './index'

// The member reference that creator, owner, revision and grant columns record for a delegated
// identity (ADR-0002 §1). It is a `delegated` members row keyed by instance, kind and subject, with
// no role, status, affiliation, email, identity or credential: it names who acted and never what
// they may do. An agent acts for its human, so the human owns what the agent creates; the agent's
// own subject stays in the operation audit (`auditAttribution`).
//
// Only a confirmed identity gets a reference. `ensure` creates it on first use and changes nothing
// afterwards; run it first in the batch that writes `memberId`, so a failed write leaves no
// reference behind and concurrent first uses converge on the same row.
export async function attribution(
  db: D1Database,
  { instance, actor }: BoundActor,
  confirmation: Confirmation | ContextualConfirmation,
): Promise<{ memberId: string; ensure: D1PreparedStatement } | null> {
  if (confirmation.outcome !== 'confirmed') return null
  return attributionReference(db, instance, actor.kind === 'agent' ? actor.represents : actor)
}

// The reference of a human or service that the application confirmed in this operation: the acting
// identity, or the recipient of an ownership transfer.
export async function attributionReference(
  db: D1Database,
  instance: string,
  { kind, subject }: { kind: 'human' | 'service'; subject: string },
): Promise<{ memberId: string; ensure: D1PreparedStatement }> {
  const memberId = `delegated:${await hashSecret(JSON.stringify(['forge-attribution', instance, kind, subject]))}`
  // The conflict target is the reference key alone: an ID already taken by any other row aborts
  // the batch instead of attributing the write to that row.
  const ensure = db
    .prepare(`INSERT INTO members
        (id, kind, name, affiliation, created_at, delegated_instance, delegated_kind, delegated_subject)
      VALUES (?1, 'delegated', ?4, NULL, ?5, ?2, ?3, ?4)
      ON CONFLICT (delegated_instance, delegated_kind, delegated_subject) WHERE kind = 'delegated' DO NOTHING`)
    .bind(memberId, instance, kind, subject, Date.now())
  return { memberId, ensure }
}
