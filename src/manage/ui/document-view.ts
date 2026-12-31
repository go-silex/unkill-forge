import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { artefactGroupOptions } from '../../core/artefact-group-options'
import { artefactView, listEligibleOwners, listRevisions } from '../../core/artefacts'
import { documentReaders } from '../../core/document-readers'
import { externalSharingCapability } from '../../core/external-sharing'
import type { OperationContext } from '../../core/operation'
import type { AdminTranslate } from '../../i18n'
import { ownerQuery } from './artefact-owners'
import type { DocumentPlace } from './document-place'
import type { UiContext } from './page'

// Everything the Share and Details panels show, on the facts of one operation.
export async function documentView(
  c: UiContext,
  operation: OperationContext,
  t: AdminTranslate,
  runtime: Runtime,
  slug: string,
  place: DocumentPlace,
) {
  const { actor } = operation
  const { config, env } = runtime
  const delegated = isDelegated(actor)
  const cursors = { files: c.req.query('files'), revisions: c.req.query('revisions') }
  const { artefact, sharing } = await artefactView(runtime, operation, slug, { cursor: cursors.files })
  const query = ownerQuery(c.req.query('ownerQuery'))
  const [history, readers, eligible, groupOptions, capable] = await Promise.all([
    listRevisions(runtime, actor, slug, cursors.revisions, artefact.id),
    documentReaders(env.DB, actor, artefact.id),
    !delegated && artefact.canTransfer
      ? listEligibleOwners(runtime, actor, slug, artefact.id, query)
      : undefined,
    !delegated && artefact.grantSnapshot !== null ? artefactGroupOptions(runtime, actor) : [],
    artefact.access === 'manager' && !delegated ? externalSharingCapability(env.DB, config, actor) : null,
  ])
  return {
    config,
    t,
    place,
    artefact,
    // Delegated: the document's context and what the actor may open in it.
    sharing,
    // Delegated, only controls backed by operations on its facts show (#353, #354, #355).
    delegated,
    internal: (delegated ? actor.delegated : actor).affiliation === 'internal',
    customKeys: delegated ? actor.delegated.admin : actor.role === 'admin',
    cursors,
    query,
    history,
    readers,
    eligibleOwners: eligible?.owners,
    groupOptions,
    // Whether a Manager may open external access; null when nothing restricts it.
    capable,
  }
}
export type DocumentView = Awaited<ReturnType<typeof documentView>>
