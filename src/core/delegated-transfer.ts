import type { Runtime } from '../config'
import { actorFacts, type DelegatedProjection, isContextual, isDelegated } from './actor-projection'
import { transferTarget } from './artefact-audience'
import { ArtefactError } from './artefact-error'
import { canTransferSql } from './artefact-head'
import { attributionReference } from './attribution'
import { auditGuarded, refusedChange } from './audit'
import { usable } from './group-query'
import type { OperationContext } from './operation'
import type { RecipientQuery } from './provider-client'

// Ownership transfer in delegated mode (ADR-0002 §3, spec §9). Forge decides who may transfer, with the
// operation's facts and the document's owner. The application alone decides who may receive: a person
// chosen from a search, or named by a saved form, is confirmed again by the transfer itself. Forge
// keeps no directory and reads no local member, so it never says whether the current owner is active.

function transferring({ actor, recipients }: OperationContext) {
  // Contract version 2 confirms a recipient in the document's context (go-silex/unkill-forge#347).
  if (isContextual(actor)) throw new ArtefactError('forbidden', 'Ownership transfer is not available')
  if (!isDelegated(actor) || !recipients) throw new Error('An application recipient requires delegated mode')
  return { actor, recipients }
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
// acting directly, not through an agent.
const mayRecover = ({ delegated }: DelegatedProjection) =>
  delegated.human && delegated.admin && delegated.affiliation === 'internal'

// One page of the people the actor may transfer this document to, without its current owner.
export async function transferRecipients(
  { env: { DB: db } }: Runtime,
  context: OperationContext,
  slug: string,
  text = '',
  cursor?: string,
) {
  const { actor, recipients } = transferring(context)
  const { id, title, ownerId } = await transferTarget(db, actor, slug)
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
) {
  if (newOwner === 'self') {
    if (!mayRecover(actor)) throw new ArtefactError('forbidden', 'Only an admin can recover ownership')
    if (actor.id === ownerId) throw chosenAgain()
    return { memberId: actor.id, ensure: actor.delegated.ensure }
  }
  const { subject } = newOwner
  const reference = await attributionReference(db, actor.delegated.instance, { kind: 'human', subject })
  if (reference.memberId === ownerId) throw chosenAgain()
  if (!usable(await recipients.confirm(subject)).eligible) throw new IneligibleRecipient()
  return reference
}

const transferSql = `UPDATE artefacts AS a SET owner_id = ?1, updated_at = MAX(?2, a.updated_at)
  WHERE a.id = ?3 AND a.slug = ?4 AND a.owner_id = ?5 AND a.deleted_at IS NULL AND `.concat(
  canTransferSql('a', '?6', '?7'),
)

// The batch compares the document, its owner and the actor's right again; a refusal writes nothing,
// not even the recipient's reference.
export async function transferToRecipient(
  { env: { DB: db } }: Runtime,
  context: OperationContext,
  slug: string,
  change: { newOwner: NewOwner; expectedOwnerId: string; artefactId: string },
) {
  const { actor, recipients } = transferring(context)
  const { newOwner, expectedOwnerId, artefactId } = change
  const checkedTarget = async () => {
    const { id, ownerId } = await transferTarget(db, actor, slug, artefactId)
    if (ownerId !== expectedOwnerId) throw new ArtefactError('conflict', 'The artefact owner changed')
    return { id, ownerId }
  }
  const { id, ownerId } = await checkedTarget()
  const recipient = await newOwnerReference(db, actor, recipients, newOwner, ownerId)
  const now = Date.now()
  const detail = { from: ownerId, to: recipient.memberId }
  try {
    await db.batch([
      actor.delegated.ensure,
      recipient.ensure,
      db.prepare(transferSql).bind(recipient.memberId, now, id, slug, ownerId, actor.id, actorFacts(actor)),
      auditGuarded(db, now, actor.id, 'artefact.transfer', detail, id),
    ])
  } catch (error) {
    if (!refusedChange(error)) throw error
    await checkedTarget()
    throw new ArtefactError('conflict', 'Artefact changed')
  }
}
