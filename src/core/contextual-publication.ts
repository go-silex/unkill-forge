import type { Runtime } from '../config'
import { inheritsRank } from './actor-projection'
import { requireArtefactAccess } from './artefact-access'
import { ArtefactError, HiddenArtefactError } from './artefact-error'
import { checkArtefactId, checkSlug, head, noDocument } from './artefact-head'
import { publish } from './artefacts'
import { createArtefact, type NewDocument, prepareCreation } from './contextual-creation'
import { refuseInternalLevel } from './contextual-opening'
import { type ContextChoice, checkStoredContext, documentContext } from './creation-context'
import type { ContextualOperation } from './operation'
import { createUploads, type UploadRequest } from './uploads'

// Writes that name their target by slug under a contextual version, where the slug may name a document or
// be free. A document the actor can read is revised, under the ordinary rules and in the context it
// already has. Anything else goes to creation, which answers alike for a free slug the actor may not use
// and for a document they may not see.

type Publication = NewDocument & { mode?: 'merge' | 'replace'; delete?: string[]; expectedRevision?: number }

const arrivedHeld = (expectedId: string | undefined) => expectedId !== undefined && expectedId !== noDocument

// The document to revise and its stored context, `null` without one, or `undefined` when the slug names
// nothing this actor can read. `expectedId` is the document the slug named on arrival (`arrivalId`).
async function revised(
  runtime: Runtime,
  operation: ContextualOperation,
  slug: string,
  named: ContextChoice | undefined,
  expectedId: string | undefined,
): Promise<{ id: string; context: string | null; rank: number } | undefined> {
  checkSlug(slug)
  const { DB: db } = runtime.env
  const artefact = await head(db, slug, operation.actor)
  if (artefact === null) {
    // Its slug was freed since the request arrived: the request meant that document, not a new one.
    if (arrivedHeld(expectedId)) throw new HiddenArtefactError()
    return undefined
  }
  if (artefact.deletedAt !== null || artefact.rank === 0) return undefined
  checkArtefactId(artefact, expectedId)
  // The audit entry names the context of a document the actor can read, also when they may not edit it.
  const stored = await documentContext(runtime, { id: artefact.id })
  if (stored !== null) operation.bindContext(stored)
  requireArtefactAccess(artefact.rank, 'editor')
  const context = await checkStoredContext(db, operation, artefact.id, named)
  return { id: artefact.id, context, rank: artefact.rank }
}

export async function publishInContext(
  runtime: Runtime,
  operation: ContextualOperation,
  input: Publication,
  ctx?: ExecutionContext,
  expectedId?: string,
) {
  const { context: named, audience, mode, ...content } = input
  const target = await revised(runtime, operation, input.slug, named, expectedId)
  if (target === undefined) {
    const { mode: _, delete: deleted, expectedRevision, ...document } = input
    if (deleted?.length) throw new ArtefactError('invalid_input', 'Cannot delete a path absent from the head')
    if (expectedRevision) throw new HiddenArtefactError()
    return createArtefact(runtime, operation, document, ctx, arrivedHeld(expectedId))
  }
  // Without a mode the caller means a new artefact, so an existing one is never revised by surprise.
  if (mode === undefined)
    throw new ArtefactError('conflict', 'The slug holds an artefact. Pass mode to publish a revision of it.')
  if (inheritsRank(operation.actor) && audience?.internalAccess !== undefined) {
    requireArtefactAccess(target.rank, 'manager')
    refuseInternalLevel(operation.actor, audience)
  }
  if (audience?.visibility !== undefined || audience?.groups !== undefined)
    throw new ArtefactError('invalid_input', 'A revision keeps the visibility and groups of its artefact')
  const internalAccess = audience?.internalAccess
  const change = { ...content, mode, ...(internalAccess && { audience: { internalAccess } }) }
  return { ...(await publish(runtime, operation.actor, change, ctx, expectedId)), context: target.context }
}

export async function prepareInContext(
  runtime: Runtime,
  operation: ContextualOperation,
  input: { slug: string; context?: ContextChoice; files: UploadRequest[] },
  expectedId?: string,
) {
  const { slug, files, context: named } = input
  const target = await revised(runtime, operation, slug, named, expectedId)
  if (target === undefined) return prepareCreation(runtime, operation, input, arrivedHeld(expectedId))
  return {
    context: target.context,
    ...(await createUploads(runtime, operation.actor, { slug, files }, target)),
  }
}
