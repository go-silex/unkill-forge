import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { artefactGroupOptions } from '../../core/artefact-group-options'
import { artefactView, listEligibleOwners, listRevisions } from '../../core/artefacts'
import { catalogueFacets } from '../../core/catalogue-facets'
import { documentPeople } from '../../core/document-people'
import { documentReaders } from '../../core/document-readers'
import { externalSharingCapability } from '../../core/external-sharing'
import { folderNames } from '../../core/folders'
import type { OperationContext } from '../../core/operation'
import { outsideHistory } from '../../core/outside-history'
import type { AdminTranslate } from '../../i18n'
import { ownerQuery } from './artefact-owners'
import type { DocumentPlace } from './document-place'
import type { UiContext } from './page'

// Everything the Share and Details panels show, on the facts of one operation. Its people keep their
// references when the operation has no query left to name them.
export async function documentView(
  c: UiContext,
  operation: OperationContext,
  t: AdminTranslate,
  runtime: Runtime,
  slug: string,
) {
  const { actor } = operation
  const { config, env } = runtime
  const delegated = isDelegated(actor)
  const cursors = {
    files: c.req.query('files'),
    revisions: c.req.query('revisions'),
    sharing: c.req.query('sharing'),
  }
  const { artefact, sharing } = await artefactView(runtime, operation, slug, { cursor: cursors.files })
  const query = ownerQuery(c.req.query('ownerQuery'))
  const manager = artefact.access === 'manager'
  const [history, readers, facets, shared, eligible, groupOptions, capable] = await Promise.all([
    listRevisions(runtime, actor, slug, cursors.revisions, artefact.id),
    documentReaders(env.DB, actor, artefact.id),
    artefact.access === 'reader' ? undefined : catalogueFacets(runtime, actor, { familiesAlone: true }),
    manager ? outsideHistory(runtime, actor, artefact.id, cursors.sharing) : null,
    !delegated && artefact.canTransfer
      ? listEligibleOwners(runtime, actor, slug, artefact.id, query)
      : undefined,
    !delegated && artefact.grantSnapshot !== null ? artefactGroupOptions(runtime, actor) : [],
    manager && !delegated ? externalSharingCapability(env.DB, config, actor) : null,
  ])
  const families = facets?.families ?? []
  const [people, names] = await Promise.all([
    documentPeople(runtime, operation, artefact.id, [
      artefact.revision,
      ...history.revisions.map(({ number }) => number),
    ]),
    folderNames(runtime, [
      ...artefact.tags,
      ...families.flatMap(({ values }) => values.map(({ tag }) => tag)),
    ]),
  ])
  return {
    config,
    t,
    artefact,
    people,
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
    // For an Editor, the values that the documents they can read already use.
    families,
    // The names of the folders among those values and the document's own tags, by tag.
    folderNames: names,
    // For a Manager.
    outsideHistory: shared,
    eligibleOwners: eligible?.owners,
    groupOptions,
    // Whether a Manager may open external access; null when nothing restricts it.
    capable,
  }
}
export type DocumentFacts = Awaited<ReturnType<typeof documentView>>
// The same facts for one panel, whose forms return to it.
export type DocumentView = DocumentFacts & { place: DocumentPlace }
