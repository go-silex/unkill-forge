import type { Runtime } from '../config'
import { actorFacts, type DelegatedProjection, isContextual, isDelegated } from './actor-projection'
import { transferTarget } from './artefact-audience'
import { ArtefactError } from './artefact-error'
import { canTransferSql } from './artefact-head'
import { attributionReference } from './attribution'
import { auditGuarded, refusedChange } from './audit'
import { documentContext } from './creation-context'
import { usable } from './group-query'
import type { OperationContext } from './operation'
import type { RecipientQuery } from './provider-client'

// Ownership transfer in delegated mode (ADR-0002 §3, spec §9). Forge decides who may transfer, with the
// operation's facts and the document's owner. The application alone decides who may receive: a person
// chosen from a search, or named by a saved form, is confirmed again by the transfer itself. Forge
// keeps no directory and reads no local member, so it never says whether the current owner is active.
// A contextual contract asks about the document's own context, the actor included
// (docs/proposals/contextual-authority-v2 §8).

function transferring({ actor }: OperationContext) {
  if (!isDelegated(actor)) throw new Error('An application recipient requires delegated mode')
  return actor
}

// The operation's one query about the people who may own the document `id`. Its context never changes, so
// the ID guarded by the write also binds the context the recipient was confirmed in.
async function recipientsOf(
  runtime: Runtime,
  { actor, recipients, subjects, context }: OperationContext,
  id: string,
): Promise<RecipientQuery> {
  if (!isContextual(actor)) {
    if (!recipients) throw new Error('A delegated operation has its recipient query')
    return recipients
  }
  if (!subjects) throw new Error('A contextual operation has its subject query')
  const stored = await documentContext(runtime, { id })
  if (stored === null) throw new ArtefactError('forbidden', 'Nobody can own a document without a context')
  // The slug named a document of another context when the operation was opened.
  if (stored !== context) throw new ArtefactError('conflict', 'Artefact changed')
  return {
    search: (text, cursor) => subjects.search(stored, text, cursor),
    async confirm(subject) {
      const answer = await subjects.describe([{ subject, context: stored }])
      if (answer.outcome !== 'described') return answer
      const [person] = answer.subjects
      return { outcome: 'answered', eligible: person.discoverable && person.eligible_owner }
    },
  }
}

// One answer for every reason: inactive, external, hidden, unknown or a service.
export class IneligibleRecipient extends ArtefactError {
  constructor() {
    super('invalid_input', 'This person cannot receive the artefact')
  }
}

const chosenAgain = () => new ArtefactError('invalid_input', 'Choose a different owner')

// An administrator may take the document over for themselves, explicitly. The facts of this very
// operation already confirm that person: active, internal, global administrator of this instance and
// acting directly, not through an agent. A contextual contract also asks whether they may own a document in
// its context, which administration does not give.
const mayRecover = ({ delegated }: DelegatedProjection) =>
  delegated.human && delegated.admin && delegated.affiliation === 'internal'

// One page of the people the actor may transfer this document to, without its current owner.
export async function transferRecipients(
  runtime: Runtime,
  context: OperationContext,
  slug: string,
  text = '',
  cursor?: string,
) {
  const db = runtime.env.DB
  const actor = transferring(context)
  const { id, title, ownerId } = await transferTarget(db, actor, slug)
  const recipients = await recipientsOf(runtime, context, id)
  const { recipients: found, next } = usable(await recipients.search(text, cursor))
  const offered = await Promise.all(
    found.map(async (person) => {
      const reference = { kind: 'human' as const, subject: person.subject }
      const { memberId } = await attributionReference(db, actor.delegated.instance, reference)
      return memberId === ownerId ? [] : [person]
    }),
  )
  return {
    artefact: { id, title, ownerId },
    recipients: offered.flat(),
    recoverable: ownerId !== actor.id && mayRecover(actor),
    nextCursor: next ?? undefined,
  }
}

export type NewOwner = { subject: string } | 'self'

async function newOwnerReference(
  db: D1Database,
  actor: DelegatedProjection,
  recipients: RecipientQuery,
  newOwner: NewOwner,
  ownerId: string,
  self: string | null | undefined,
) {
  let subject: string
  if (newOwner === 'self') {
    if (!mayRecover(actor) || self === null)
      throw new ArtefactError('forbidden', 'Only an admin can recover ownership')
    if (actor.id === ownerId) throw chosenAgain()
    if (!isContextual(actor)) return { memberId: actor.id, ensure: actor.delegated.ensure }
    if (self === undefined) throw new Error('A contextual operation names its person')
    subject = self
  } else subject = newOwner.subject
  const reference = await attributionReference(db, actor.delegated.instance, { kind: 'human', subject })
  if (reference.memberId === ownerId) throw chosenAgain()
  if (!usable(await recipients.confirm(subject)).eligible) throw new IneligibleRecipient()
  return reference
}

// Each transfer records one entry in its own batch, so the count tells an owner who left and came back
// from one who never changed.
const transferCountSql = (id: string) =>
  `SELECT count(*) FROM audit_log WHERE artefact_id = ${id} AND action = 'artefact.transfer'`

const transferSql = `UPDATE artefacts AS a SET owner_id = ?1, updated_at = MAX(?2, a.updated_at)
  WHERE a.id = ?3 AND a.slug = ?4 AND a.owner_id = ?5 AND a.deleted_at IS NULL
    AND (?8 IS NULL OR ?8 = (${transferCountSql('a.id')})) AND `.concat(canTransferSql('a', '?6', '?7'))

// The batch compares the document, its owner and the actor's right again; a refusal writes nothing,
// not even the recipient's reference.
export async function transferToRecipient(
  runtime: Runtime,
  context: OperationContext,
  slug: string,
  change: { newOwner: NewOwner; expectedOwnerId: string; artefactId: string },
) {
  const db = runtime.env.DB
  const actor = transferring(context)
  const { newOwner, expectedOwnerId, artefactId } = change
  const ownerId = expectedOwnerId
  const sameOwner = (target: { ownerId: string }) => {
    if (target.ownerId !== ownerId) throw new ArtefactError('conflict', 'The artefact owner changed')
  }
  // Version 2 counts the transfers before it reads the owner: the write refuses any later one.
  const observed = isContextual(actor)
    ? await db.prepare(transferCountSql('?1')).bind(artefactId).first<number>('count(*)')
    : null
  const target = await transferTarget(db, actor, slug, artefactId)
  const { id } = target
  if (!isContextual(actor)) sameOwner(target)
  const recipients = await recipientsOf(runtime, context, id)
  const self = context.subjects?.self
  const recipient = await newOwnerReference(db, actor, recipients, newOwner, ownerId, self)
  // Version 2 confirms the recipient before it reports a stale owner (CTX-R17).
  sameOwner(target)
  const now = Date.now()
  const detail = { from: ownerId, to: recipient.memberId }
  try {
    await db.batch([
      actor.delegated.ensure,
      recipient.ensure,
      db
        .prepare(transferSql)
        .bind(recipient.memberId, now, id, slug, ownerId, actor.id, actorFacts(actor), observed),
      auditGuarded(db, now, actor.id, 'artefact.transfer', detail, id),
    ])
  } catch (error) {
    if (!refusedChange(error)) throw error
    sameOwner(await transferTarget(db, actor, slug, artefactId))
    throw new ArtefactError('conflict', 'Artefact changed')
  }
}
