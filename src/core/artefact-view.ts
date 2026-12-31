import type { Runtime } from '../config'
import { isDelegated } from './actor-projection'
import { audiencePreset } from './artefact-grants'
import { type ArtefactDetails, getArtefactDetails } from './artefact-queries'
import { type DocumentSharing, documentSharing } from './document-sharing'
import type { OperationContext } from './operation'

type ViewOptions = { cursor?: string; ctx?: ExecutionContext; ui?: boolean }

// The document detail of one operation. Delegated, a read asks the directory nothing (contextual-authority-v2
// §9): no grant is named, only counted in the scope.
export async function artefactView(
  runtime: Runtime,
  { actor }: OperationContext,
  slug: string,
  { cursor, ctx, ui }: ViewOptions = {},
): Promise<{ artefact: ArtefactDetails; sharing?: DocumentSharing }> {
  const artefact = await getArtefactDetails(runtime, actor, slug, cursor, ctx, ui)
  if (!isDelegated(actor)) return { artefact }
  const sharing = await documentSharing(runtime, actor, artefact.id)
  // Only a Manager learns that a context they are not attached to, or none, limits the document.
  if (artefact.access !== 'manager')
    return sharing.attachment === 'attached' ? { artefact, sharing } : { artefact }
  const { visibility, internalAccess, id } = artefact
  const granted = await runtime.env.DB.prepare(
    'SELECT 1 FROM artefact_grants WHERE artefact_id = ? AND delegated_instance = ? LIMIT 1',
  )
    .bind(id, actor.delegated.instance)
    .first()
  const scope = audiencePreset({ visibility, internalAccess, hasGroups: granted !== null })
  const shown = { internalAccess, hasGroups: granted !== null }
  // Nobody can own a document without a context, so nobody can receive it.
  const canTransfer = artefact.canTransfer && sharing.attachment !== 'none'
  return { artefact: { ...artefact, scope, audience: shown, canTransfer }, sharing }
}

export async function getArtefact(
  runtime: Runtime,
  context: OperationContext,
  slug: string,
  cursor?: string,
  ctx?: ExecutionContext,
) {
  const { artefact: details, sharing } = await artefactView(runtime, context, slug, {
    cursor,
    ctx,
    ui: false,
  })
  const {
    id: _id,
    entryPath: _entryPath,
    revisionMeta: _revisionMeta,
    canTransfer: _canTransfer,
    scope: _scope,
    internalAccess: _internalAccess,
    groups: _groups,
    activeShareLinks: _activeShareLinks,
    grantSnapshot: _grantSnapshot,
    ...artefact
  } = details
  return sharing ? { ...artefact, sharing } : artefact
}
