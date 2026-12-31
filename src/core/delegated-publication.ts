import type { Runtime } from '../config'
import { requireArtefactAccess } from './artefact-access'
import { ArtefactError, HiddenArtefactError } from './artefact-error'
import { checkArtefactId, checkSlug, head, noDocument } from './artefact-head'
import { publish } from './artefacts'
import { refuseInternalLevel } from './context-powers'
import { type ContextChoice, checkStoredContext, documentContext } from './creation-context'
import {
  createArtefact,
  type NewDocument,
  prepareCreation,
  type UploadPreparation,
} from './delegated-creation'
import type { DelegatedOperation } from './operation'
import { createUploads } from './uploads'

// Writes that name their target by slug in delegated mode, where the slug may name a document or
// be free. A document the actor can read is revised, under the ordinary rules and in the context it
// already has. Anything else goes to creation, which answers alike for a free slug the actor may not use
// and for a document they may not see.

type Publication = NewDocument & { mode?: 'merge' | 'replace'; delete?: string[]; expectedRevision?: number }

const arrivedHeld = (expectedId: string | undefined) => expectedId !== undefined && expectedId !== noDocument

// The document to revise and its stored context, `null` without one, or `undefined` when the slug names
// nothing this actor can read. `expectedId` is the document the slug named on arrival (`arrivalId`).
async function revised(
  runtime: Runtime,
  operation: DelegatedOperation,
  slug: string,
  named: ContextChoice | undefined,
  expectedId: string | undefined,
): Promise<{ id: string; context: string | null; rank: number } | undefined> {
  checkSlug(slug)
  const { DB: db } = runtime.env
  const artefact = await head(db, slug, operation.actor)
  // A slug freed since the request arrived meant that document: the creation never uses it.
  if (artefact === null || artefact.deletedAt !== null || artefact.rank === 0) return undefined
  checkArtefactId(artefact, expectedId)
  // The audit entry names the context of a document the actor can read, also when they may not edit it.
  const stored = await documentContext(runtime, { id: artefact.id })
  if (stored !== null) operation.bindContext(stored)
  requireArtefactAccess(artefact.rank, 'editor')
  const context = await checkStoredContext(db, operation, artefact.id, named)
  return { id: artefact.id, context, rank: artefact.rank }
}

const revisionKeepsAudience = () =>
  new ArtefactError(
    'invalid_input',
    'A revision keeps the visibility, inherited access and groups of its artefact',
  )

export async function publishInContext(
  runtime: Runtime,
  operation: DelegatedOperation,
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
  if (audience?.internalAccess !== undefined) {
    requireArtefactAccess(target.rank, 'manager')
    refuseInternalLevel(audience)
  }
  if (
    audience?.visibility !== undefined ||
    audience?.groups !== undefined ||
    audience?.inheritsAccess !== undefined
  )
    throw revisionKeepsAudience()
  const revision = await publish(runtime, operation.actor, { ...content, mode }, ctx, expectedId)
  return { ...revision, context: target.context }
}

export async function prepareInContext(
  runtime: Runtime,
  operation: DelegatedOperation,
  input: UploadPreparation,
  expectedId?: string,
) {
  const { slug, files, context: named } = input
  const target = await revised(runtime, operation, slug, named, expectedId)
  if (target === undefined) return prepareCreation(runtime, operation, input, arrivedHeld(expectedId))
  if (input.inheritsAccess !== undefined) throw revisionKeepsAudience()
  return {
    context: target.context,
    ...(await createUploads(runtime, operation.actor, { slug, files }, target)),
  }
}
