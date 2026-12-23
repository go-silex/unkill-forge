import type { Runtime } from '../config'
import { isContextual, isDelegated } from './actor-projection'
import { audiencePreset } from './artefact-grants'
import { type ArtefactDetails, getArtefactDetails } from './artefact-queries'
import { delegatedAudience } from './delegated-audience'
import type { OfferedAudience } from './delegated-audience-view'
import { type DocumentSharing, documentSharing } from './document-sharing'
import type { OperationContext } from './operation'

type ViewOptions = { cursor?: string; ctx?: ExecutionContext; ui?: boolean; choice?: string }

// The document detail of one operation. A delegated Manager also gets the audience they may edit, with
// the operation's one group description; its visibility and internal access replace the detail's, so
// everything shown about the audience was read together with its presentation. Under contract version 2 a
// read asks the directory nothing (contextual-authority-v2 §9): no grant is named, only counted in the scope.
export async function artefactView(
  runtime: Runtime,
  { actor, groups }: OperationContext,
  slug: string,
  { cursor, ctx, ui, choice }: ViewOptions = {},
): Promise<{ artefact: ArtefactDetails; audience?: OfferedAudience; sharing?: DocumentSharing }> {
  const artefact = await getArtefactDetails(runtime, actor, slug, cursor, ctx, ui)
  if (isContextual(actor)) {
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
  if (!isDelegated(actor) || artefact.access !== 'manager') return { artefact }
  const audience = await delegatedAudience(runtime, actor, groups, slug, artefact.id, choice)
  const { visibility, internalAccess, preset: scope } = audience
  return { artefact: { ...artefact, visibility, internalAccess, scope }, audience }
}

export async function getArtefact(
  runtime: Runtime,
  context: OperationContext,
  slug: string,
  cursor?: string,
  ctx?: ExecutionContext,
) {
  const {
    artefact: details,
    audience,
    sharing,
  } = await artefactView(runtime, context, slug, {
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
  const shown = sharing ? { ...artefact, sharing } : artefact
  return audience ? { ...shown, audience: publicAudience(audience) } : shown
}

// The audience as MCP returns it. `presentation` is what `set_audience` needs to change grants.
export function publicAudience({
  internalAccess,
  groups,
  hidden,
  presentation,
}: Pick<OfferedAudience, 'internalAccess' | 'groups' | 'hidden' | 'presentation'>) {
  return { internalAccess, groups, hiddenGroups: hidden, presentation }
}
